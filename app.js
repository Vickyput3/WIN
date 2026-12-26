(() => {
  "use strict";

  const E = window.UnoEngine;
  const $ = (id) => document.getElementById(id);
  const el = {
    lobby: $("lobby"), lobbyHome: $("lobbyHome"), roomWait: $("roomWait"),
    nameInput: $("nameInput"), codeInput: $("codeInput"), createBtn: $("createBtn"),
    joinBtn: $("joinBtn"), lobbyError: $("lobbyError"),
    roomCodeDisplay: $("roomCodeDisplay"), seatList: $("seatList"),
    waitStatus: $("waitStatus"), startWrap: $("startWrap"), startBtn: $("startBtn"),
    copyLinkBtn: $("copyLinkBtn"), copyCodeBtn: $("copyCodeBtn"), leaveRoomBtn: $("leaveRoomBtn"),
    waitError: $("waitError"),
    game: $("game"), gameCodeChip: $("gameCodeChip"), connDot: $("connDot"),
    scoreboard: $("scoreboard"), soundBtn: $("soundBtn"), chatBtn: $("chatBtn"),
    exitBtn: $("exitBtn"), chatPanel: $("chatPanel"), chatCloseBtn: $("chatCloseBtn"),
    chatMessages: $("chatMessages"), chatForm: $("chatForm"), chatInput: $("chatInput"),
    emoteRow: $("emoteRow"),
    opponentArea: $("opponentArea"), selfArea: $("selfArea"),
    drawPile: $("drawPile"), deckCount: $("deckCount"), discardPile: $("discardPile"),
    colorBadge: $("colorBadge"), turnBanner: $("turnBanner"), pendingBadge: $("pendingBadge"),
    actionBar: $("actionBar"), eventLog: $("eventLog"),
    toast: $("toast"), colorPicker: $("colorPicker"), cancelColorBtn: $("cancelColorBtn"),
    winModal: $("winModal"), winTitle: $("winTitle"), winSub: $("winSub"),
    winScore: $("winScore"), rematchBtn: $("rematchBtn"), winExitBtn: $("winExitBtn"),
  };

  const EMOTES = ["❤️", "😂", "🔥", "😱", "👏", "😅", "UNO!", "gg"];
  const BROKERS = [
    "wss://broker.emqx.io:8084/mqtt",
    "wss://broker.hivemq.com:8884/mqtt",
  ];
  let brokerIndex = 0;
  let mqttClient = null;
  let mqttConnected = false;
  let reconnectTimer = null;
  let helloLoop = null;

  let store = { room: "", key: "", pid: "", token: "", name: "", role: "" };
  let room = null;       // host's authoritative UnoEngine room
  let state = null;      // sanitized view for this device
  let lastSeq = 0;
  let lastWinSeq = 0;
  let pendingWildCardId = null;
  let toastTimer = null;
  let soundOn = localStorage.getItem("uno_sound") !== "0";
  let audioCtx = null;

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const myIndex = () => state ? state.players.findIndex((p) => p.id === store.pid) : 0;
  const saveSession = () => localStorage.setItem("uno_session", JSON.stringify(store));
  const topic = (code, suffix) => `uno2p/${code}/${suffix}`;
  const inviteUrl = (code, key) => `${location.origin}${location.pathname}?room=${code}&k=${key}`;
  const saveRoom = () => {
    if (store.role === "host" && room) {
      try { localStorage.setItem("uno_room_" + store.room, JSON.stringify(room)); } catch {}
    }
  };
  const loadRoom = (code) => {
    try {
      const r = JSON.parse(localStorage.getItem("uno_room_" + code) || "null");
      return r && r.code === code && Array.isArray(r.players) && r.players.length === 2 ? r : null;
    } catch { return null; }
  };

  function toast(msg, ms = 2600) {
    el.toast.textContent = msg;
    el.toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.add("hidden"), ms);
  }

  async function copy(text, label) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = document.createElement("textarea");
      ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      document.execCommand("copy"); ta.remove();
    }
    toast(label);
  }

  function setConnected(ok) {
    el.connDot.classList.toggle("offline", !ok);
    if (!el.roomWait.classList.contains("hidden")) renderWait();
  }

  /* ---------- Sound ---------- */
  function tone(freq, duration, type = "sine", volume = 0.07, delay = 0) {
    if (!soundOn) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime + delay;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(volume, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    } catch {}
  }
  function playSound(kind) {
    if (!soundOn) return;
    if (kind === "play") tone(520, 0.09, "triangle");
    else if (kind === "draw") tone(250, 0.12, "sine");
    else if (kind === "draw_penalty" || kind === "penalty") {
      tone(320, 0.14, "sawtooth", 0.05);
      tone(210, 0.18, "sawtooth", 0.05, 0.1);
    } else if (kind === "uno") {
      tone(660, 0.1, "triangle");
      tone(990, 0.16, "triangle", 0.07, 0.08);
    } else if (kind === "skip" || kind === "draw2" || kind === "wild4") {
      tone(440, 0.08, "square", 0.04);
      tone(660, 0.12, "square", 0.04, 0.08);
    } else if (kind === "win") {
      [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.18, "triangle", 0.08, i * 0.1));
    } else if (kind === "chat") tone(740, 0.05, "sine", 0.03);
  }

  /* ---------- Screens ---------- */
  function teardownMqtt() {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    clearInterval(helloLoop);
    helloLoop = null;
    if (mqttClient) {
      try { mqttClient.end(true); } catch {}
      mqttClient = null;
    }
    mqttConnected = false;
  }

  function showLobbyHome(message) {
    teardownMqtt();
    room = null;
    state = null;
    lastSeq = 0;
    lastWinSeq = 0;
    pendingWildCardId = null;
    el.game.classList.add("hidden");
    el.roomWait.classList.add("hidden");
    el.lobby.classList.remove("hidden");
    el.lobbyHome.classList.remove("hidden");
    el.winModal.classList.add("hidden");
    el.colorPicker.classList.add("hidden");
    if (message) el.lobbyError.textContent = message;
  }

  function showWaitingRoom() {
    el.game.classList.add("hidden");
    el.lobby.classList.remove("hidden");
    el.lobbyHome.classList.add("hidden");
    el.roomWait.classList.remove("hidden");
    renderWait();
  }

  function showGame() {
    el.lobby.classList.add("hidden");
    el.roomWait.classList.add("hidden");
    el.game.classList.remove("hidden");
    renderGame();
  }

  function applyState(newState) {
    if (!newState || !Array.isArray(newState.players)) return;
    const changedEvent = newState.last_event && newState.last_event.seq !== lastSeq;
    if (newState.last_event) lastSeq = newState.last_event.seq;
    state = newState;
    if (state.status === "waiting") {
      showWaitingRoom();
    } else {
      showGame();
      if (state.status !== "finished") el.winModal.classList.add("hidden");
      if (changedEvent) handleEvent(state.last_event);
      if (state.status === "finished" && state.last_event && state.last_event.seq !== lastWinSeq) {
        lastWinSeq = state.last_event.seq;
        showWinModal();
      }
    }
  }

  function handleEvent(ev) {
    if (!ev) return;
    playSound(ev.kind);
    if (ev.kind === "chat" && ev.by !== store.pid) {
      const last = state.chat[state.chat.length - 1];
      toast(`${state.players.find((p) => p.id === ev.by)?.name || "Player"}: ${last ? last.text : ""}`, 2200);
    }
    if (ev.kind === "challenge_fail" && ev.by === store.pid) toast("Challenge failed — you draw 6!");
    if (ev.kind === "challenge_ok" && ev.by === store.pid) toast("Caught! They draw 4.");
    if (ev.kind === "penalty" && ev.by === store.pid) toast("Caught a missed UNO! +2 for them.");
    if (ev.kind === "draw_penalty" && ev.by === store.pid) toast(`You draw ${ev.count || 4} cards!`);
    if (ev.kind === "draw2" && ev.by !== store.pid) toast(`+2! Stack a Draw Two or draw ${state.pending_draw}.`);
    if (ev.kind === "uno" && ev.by !== store.pid) toast("They called UNO!");
  }

  /* ---------- MQTT transport ---------- */
  function publish(topicName, obj, opts = { qos: 1, retain: false }) {
    if (!mqttClient || !mqttConnected) return;
    try { mqttClient.publish(topicName, obj === "" ? "" : JSON.stringify(obj), opts); } catch {}
  }

  function pushState() {
    if (store.role !== "host" || !room) return;
    saveRoom();
    E.expireTimers(room);
    applyState(E.viewFor(room, store.pid));
    const guestView = E.viewFor(room, room.players[1].id || null);
    publish(topic(store.room, "state"), { key: store.key, view: guestView }, { qos: 1, retain: true });
  }

  function sendHello() {
    if (store.role !== "guest" || !mqttConnected) return;
    publish(topic(store.room, "guest"), {
      type: "hello", key: store.key, pid: store.pid, token: store.token, name: store.name,
    });
  }

  function act(type, extra = {}) {
    const action = Object.assign({ type }, extra);
    if (store.role === "host") {
      if (!room) return;
      const pidx = room.players.findIndex((p) => p.id === store.pid);
      if (pidx < 0) return;
      E.expireTimers(room);
      const res = E.handleAction(room, pidx, action);
      if (!res.ok) { toast(res.error); return; }
      pushState();
      return;
    }
    if (!mqttConnected) { toast("Reconnecting…"); return; }
    publish(topic(store.room, "guest"), {
      type: "action", key: store.key, pid: store.pid, token: store.token, action,
    });
  }

  function onHostMessage(msg) {
    if (!room || !msg) return;
    const guestTopic = topic(store.room, "guest");
    const hostTopic = topic(store.room, "host");
    if (msg.type === "hello") {
      if (msg.key && msg.key !== store.key) return;
      const res = E.joinRoom(room, String(msg.name || "Player 2").slice(0, 16),
                             String(msg.pid || ""), String(msg.token || ""));
      if (!res.ok) {
        publish(hostTopic, { key: store.key, type: "error", error: res.error });
        return;
      }
      room.players[1].connected = true;
      publish(hostTopic, { key: store.key, type: "welcome", pid: res.pid, token: res.token, name: res.name });
      if (res.changed) pushState();
      return;
    }
    if (msg.type === "bye") {
      if (msg.pid && room.players[1].id && msg.pid !== room.players[1].id) return;
      room.players[1].connected = false;
      pushState();
      return;
    }
    if (msg.type === "action") {
      const seat = room.players[1];
      if (!seat.joined || msg.key !== store.key || msg.pid !== seat.id || msg.token !== seat.token) return;
      E.expireTimers(room);
      const res = E.handleAction(room, 1, msg.action);
      if (!res.ok) publish(hostTopic, { key: store.key, type: "action_error", error: res.error });
      else pushState();
      // If the action ended the round, the guest already got the state; also emit win sound locally.
      if (res.ok && room.last_event && room.last_event.kind === "win") handleEvent(room.last_event);
    }
  }

  function onGuestMessage(topicName, msg) {
    if (!msg) return;
    if (topicName === topic(store.room, "state")) {
      if (!msg.view) return;
      if (store.key && msg.key !== store.key) return;
      if (msg.key) {
        store.key = msg.key;
        saveSession();
      }
      applyState(msg.view);
      return;
    }
    if (topicName === topic(store.room, "host")) {
      if (msg.type === "welcome" && msg.key) {
        store.key = msg.key;
        if (msg.pid && msg.token) { store.pid = msg.pid; store.token = msg.token; }
        saveSession();
        return;
      }
      if (msg.type === "owner_left") {
        if (msg.permanent) {
          toast("The host closed the room.", 3500);
          leaveRoom();
        } else {
          setConnected(mqttConnected);
          el.waitStatus.textContent = "Host disconnected — waiting for them to reconnect…";
        }
        return;
      }
      if (msg.type === "action_error") { toast(msg.error); return; }
      if (msg.type === "error") {
        el.lobbyError.textContent = msg.error;
        toast(msg.error);
        if (String(msg.error).includes("already has two players")) leaveRoom();
      }
    }
  }

  function connectMqtt() {
    teardownMqtt();
    if (!store.room) return;
    const willTopic = topic(store.room, store.role === "host" ? "host" : "guest");
    const willPayload = store.role === "host"
      ? JSON.stringify({ type: "owner_left", key: store.key })
      : JSON.stringify({ type: "bye", pid: store.pid });

    mqttClient = window.mqtt.connect(BROKERS[brokerIndex], {
      clientId: "uno_" + store.role + "_" + E.makeToken().slice(0, 12),
      clean: true,
      reconnectPeriod: 0,
      connectTimeout: 7000,
      will: { topic: willTopic, payload: willPayload, qos: 1, retain: false },
    });

    mqttClient.on("connect", () => {
      mqttConnected = true;
      setConnected(true);
      if (store.role === "host") {
        mqttClient.subscribe(topic(store.room, "guest"), { qos: 1 });
        pushState();
      } else {
        mqttClient.subscribe([topic(store.room, "state"), topic(store.room, "host")], { qos: 1 });
        sendHello();
        clearInterval(helloLoop);
        helloLoop = setInterval(sendHello, 1500);
      }
    });

    mqttClient.on("message", (t, payload) => {
      let msg;
      try { msg = JSON.parse(payload.toString()); } catch { return; }
      if (store.role === "host" && t === topic(store.room, "guest")) onHostMessage(msg);
      else if (store.role === "guest") onGuestMessage(t, msg);
    });

    mqttClient.on("error", () => {});
    mqttClient.on("close", () => {
      mqttConnected = false;
      setConnected(false);
      if (!store.room) return;
      brokerIndex = (brokerIndex + 1) % BROKERS.length;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => { if (store.room) connectMqtt(); }, 1200);
    });
  }

  /* ---------- Waiting room ---------- */
  function renderWait() {
    const code = state ? state.code : store.room;
    el.roomCodeDisplay.textContent = code || "------";
    el.gameCodeChip.textContent = code || "------";
    const p0 = state && state.players[0].name ? state.players[0] : { name: store.name, connected: store.role === "host" };
    const p1 = state ? state.players[1] : null;
    el.seatList.innerHTML = [
      `<div class="seat-row filled"><span class="seat-dot"></span><span>${esc(p0.name)}</span><span class="seat-you">${store.role === "host" ? "you · host" : "host"}</span></div>`,
      p1 && p1.id
        ? `<div class="seat-row filled"><span class="seat-dot"></span><span>${esc(p1.name)}</span><span class="seat-you">${p1.id === store.pid ? "you · player 2" : "player 2"}</span></div>`
        : `<div class="seat-row"><span class="seat-dot"></span><span>${store.role === "guest" ? "You · player 2" : "Waiting for player 2…"}</span></div>`,
    ].join("");
    const bothHere = !!(p1 && p1.id);
    el.startWrap.classList.toggle("hidden", !(bothHere && store.role === "host"));
    if (store.role === "guest") {
      el.waitStatus.textContent = mqttConnected
        ? "Connected — waiting for the host to start the game…"
        : "Connecting… make sure the host's page is open.";
    } else if (bothHere) {
      el.waitStatus.textContent = "Both players are here — start whenever you're ready!";
    } else {
      el.waitStatus.textContent = "Share the code or invite link with your partner.";
    }
  }

  /* ---------- Cards ---------- */
  const GLYPHS = { skip: "⊘", reverse: "⇄", draw2: "+2", wild: "✦", wild4: "+4" };
  const glyphFor = (value) => GLYPHS[value] || value;
  function labelFor(card) {
    if (card.value === "skip") return "Skip";
    if (card.value === "reverse") return "Reverse";
    if (card.value === "draw2") return "Draw Two";
    if (card.value === "wild") return "Wild";
    if (card.value === "wild4") return "Wild Draw Four";
    return card.value;
  }
  function cardHtml(card, playable = false) {
    const isWild = card.color === "wild";
    const cls = ["card", card.color, isWild ? "wild" : "",
      card.value === "wild4" ? "wild4" : "", playable ? "playable" : "unplayable"].filter(Boolean).join(" ");
    const g = glyphFor(card.value);
    const symCls = /^[+⊘⇄✦]/.test(g) ? "glyph symbol" : "glyph";
    const corner = isWild ? (card.value === "wild4" ? "+4" : "W") : g;
    const tag = playable ? "button" : "div";
    const attrs = playable ? `data-card-id="${esc(card.id)}"` : "";
    return `<${tag} class="${cls}" ${attrs} ${playable ? 'type="button"' : ""} aria-label="${esc(labelFor(card))}${isWild ? "" : " " + esc(card.color)}">
      <span class="corner top">${esc(corner)}</span>
      <span class="${symCls}">${esc(g)}</span>
      <span class="corner bottom">${esc(corner)}</span>
    </${tag}>`;
  }
  const backHtml = () => `<div class="card-back"><span>UNO</span></div>`;

  /* ---------- Game rendering ---------- */
  function isPlayable(card) {
    if (!state || state.status !== "playing") return false;
    const mi = myIndex();
    if (state.current !== mi || state.challenge) return false;
    const me = state.players[mi];
    const top = state.discard_top;
    if (state.pending_draw > 0) return card.color !== "wild" && card.value === "draw2";
    if (card.color === "wild") return true;
    return card.color === state.current_color || card.value === top.value;
  }

  function renderGame() {
    if (!state) return;
    const mi = myIndex();
    const oi = 1 - mi;
    const me = state.players[mi];
    const opp = state.players[oi];
    const myTurn = state.status === "playing" && state.current === mi && !state.challenge;

    el.gameCodeChip.textContent = state.code;
    el.scoreboard.innerHTML = state.players.map((p, i) =>
      `<div class="score-pill ${state.status === "playing" && state.current === i ? "active" : ""}">
        <span class="cut">${esc(p.name)}</span><b>${state.scores[i]}</b>
      </div>`).join("");

    const backs = Array.from({ length: Math.min(opp.count, 12) }, backHtml).join("");
    el.opponentArea.className = `seat opponent-seat ${state.status === "playing" && state.current === oi ? "turn-active" : ""}`;
    el.opponentArea.innerHTML = `
      <div class="seat-label">
        <span class="dot ${opp.connected ? "" : "off"}"></span>
        <span>${esc(opp.name)}</span>
        <span class="count">${opp.count} card${opp.count === 1 ? "" : "s"}</span>
      </div>
      ${opp.catchable ? `<div class="seat-tag">Forgot UNO! Catch them →</div>` : (opp.uno_called ? `<div class="seat-tag">UNO!</div>` : "")}
      <div class="opponent-hand">${backs}</div>`;

    el.deckCount.textContent = state.deck_count;
    el.drawPile.disabled = !myTurn;
    el.discardPile.innerHTML = state.discard_top ? cardHtml(state.discard_top, false) : "";
    el.colorBadge.className = `color-badge ${state.current_color || ""}`;

    el.turnBanner.className = `turn-banner ${myTurn ? "mine" : ""}`;
    if (state.status === "finished") el.turnBanner.textContent = `${state.players[state.winner].name} won the round!`;
    else if (state.challenge) el.turnBanner.textContent = `Wild +4 — ${state.players[state.challenge.by].name}, challenge or accept?`;
    else if (myTurn) el.turnBanner.textContent = "Your turn — play a card or draw";
    else el.turnBanner.textContent = `${opp.name}'s turn…`;

    el.pendingBadge.classList.toggle("hidden", state.pending_draw === 0);
    if (state.pending_draw > 0) el.pendingBadge.textContent = `+${state.pending_draw} pending — stack a +2 or draw`;

    const handHtml = (me.hand || []).map((c) => cardHtml(c, isPlayable(c))).join("");
    el.selfArea.className = `seat self-seat ${myTurn ? "turn-active" : ""}`;
    el.selfArea.innerHTML = `
      <div class="seat-label">
        <span class="dot"></span><span>You · ${esc(me.name)}</span>
        <span class="count">${me.count} card${me.count === 1 ? "" : "s"}</span>
      </div>
      ${me.uno_called && me.count === 1 ? `<div class="seat-tag">UNO! ♡</div>` : ""}
      <div class="hand" id="selfHand">${handHtml}</div>`;

    const actions = [];
    if (me.pending_uno) actions.push(`<button class="btn btn-uno" id="unoBtn" type="button">UNO! <span id="unoCountdown">${Math.ceil(me.uno_seconds || 0)}</span></button>`);
    if (state.status === "playing" && state.challenge && state.challenge.by === mi) {
      actions.push(`<button class="btn btn-catch" id="challengeBtn" type="button">Challenge +4</button>`);
      actions.push(`<button class="btn btn-secondary" id="acceptBtn" type="button">Accept +4</button>`);
    }
    if (state.status === "playing" && opp.catchable) actions.push(`<button class="btn btn-catch" id="catchBtn" type="button">Catch UNO! +2</button>`);
    if (myTurn) {
      actions.push(`<button class="btn btn-secondary" id="drawBtn" type="button">${state.pending_draw > 0 ? `Draw ${state.pending_draw}` : "Draw card"}</button>`);
      if (state.drew_card) actions.push(`<button class="btn btn-ghost" id="passBtn" type="button">Pass</button>`);
    }
    el.actionBar.innerHTML = actions.join("");
    el.eventLog.textContent = state.log.length ? state.log[0].text : "";
    renderChat();
  }

  function renderChat() {
    if (!state) return;
    const box = el.chatMessages;
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    box.innerHTML = state.chat.map((m) => `
      <div class="chat-msg ${m.by === store.pid ? "me" : "them"}">
        <span class="who">${esc(m.name)}</span>${esc(m.text)}
      </div>`).join("");
    if (nearBottom) box.scrollTop = box.scrollHeight;
  }

  function showWinModal() {
    if (!state) return;
    const won = state.winner === myIndex();
    el.winTitle.textContent = won ? "You win! 🎉" : `${state.players[state.winner].name} wins!`;
    el.winSub.textContent = won ? "Nice game, love ♡" : "Rematch? First to 500 points if you're keeping score ♡";
    el.winScore.innerHTML = state.players.map((p, i) =>
      `<div class="score-box">${esc(p.name)}<b>${state.scores[i]}</b></div>`).join("");
    el.winModal.classList.remove("hidden");
  }

  /* ---------- Lobby actions ---------- */
  function createNewRoom() {
    const name = el.nameInput.value.trim() || "Player 1";
    const key = E.makeToken().slice(0, 12);
    store = { room: E.makeCode(), key, pid: "h_" + E.makeToken().slice(0, 10),
              token: E.makeToken(), name, role: "host" };
    localStorage.setItem("uno_name", name);
    room = E.createRoom(store.room, store.name, store.pid, store.token);
    saveSession();
    saveRoom();
    lastSeq = 0;
    lastWinSeq = 0;
    state = null;
    history.replaceState(null, "", `?room=${store.room}&k=${key}`);
    showWaitingRoom();
    applyState(E.viewFor(room, store.pid));
    connectMqtt();
  }

  function joinExistingRoom() {
    el.lobbyError.textContent = "";
    const code = el.codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
    if (code.length < 4) { el.lobbyError.textContent = "Enter the 6-letter room code."; return; }
    const name = el.nameInput.value.trim() || "Player 2";
    const params = new URLSearchParams(location.search);
    const key = (params.get("k") || "").slice(0, 24);
    store = { room: code, key, pid: "g_" + E.makeToken().slice(0, 10),
              token: E.makeToken(), name, role: "guest" };
    localStorage.setItem("uno_name", name);
    saveSession();
    state = null;
    lastSeq = 0;
    lastWinSeq = 0;
    history.replaceState(null, "", `?room=${code}${key ? "&k=" + key : ""}`);
    showWaitingRoom();
    el.waitStatus.textContent = "Connecting…";
    connectMqtt();
  }

  el.createBtn.addEventListener("click", createNewRoom);
  el.joinBtn.addEventListener("click", joinExistingRoom);
  el.codeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") joinExistingRoom(); });
  el.codeInput.addEventListener("input", () => {
    el.codeInput.value = el.codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  });
  el.nameInput.addEventListener("keydown", (e) => { if (e.key === "Enter") createNewRoom(); });

  el.roomCodeDisplay.addEventListener("click", () => copy(store.room, "Room code copied!"));
  el.copyCodeBtn.addEventListener("click", () => copy(store.room, "Room code copied!"));
  el.copyLinkBtn.addEventListener("click", () => copy(inviteUrl(store.room, store.key), "Invite link copied — send it to player 2 ♡"));
  el.gameCodeChip.addEventListener("click", () => copy(inviteUrl(store.room, store.key), "Invite link copied!"));
  el.startBtn.addEventListener("click", () => act("start"));

  function leaveRoom() {
    if (store.role === "host") {
      publish(topic(store.room, "host"), { key: store.key, type: "owner_left", permanent: true });
      publish(topic(store.room, "state"), "", { qos: 1, retain: true }); // clear retained room state
      if (store.room) localStorage.removeItem("uno_room_" + store.room);
    } else if (store.room) {
      publish(topic(store.room, "guest"), { type: "bye", pid: store.pid });
    }
    const name = localStorage.getItem("uno_name") || "";
    store = { room: "", key: "", pid: "", token: "", name, role: "" };
    localStorage.removeItem("uno_session");
    history.replaceState(null, "", location.pathname);
    showLobbyHome();
  }
  el.leaveRoomBtn.addEventListener("click", leaveRoom);
  el.exitBtn.addEventListener("click", leaveRoom);

  el.soundBtn.addEventListener("click", () => {
    soundOn = !soundOn;
    localStorage.setItem("uno_sound", soundOn ? "1" : "0");
    el.soundBtn.textContent = soundOn ? "🔊" : "🔇";
    if (soundOn) playSound("play");
  });

  el.chatBtn.addEventListener("click", () => el.chatPanel.classList.toggle("hidden"));
  el.chatCloseBtn.addEventListener("click", () => el.chatPanel.classList.add("hidden"));
  el.chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = el.chatInput.value.trim();
    if (!text) return;
    el.chatInput.value = "";
    act("chat", { text });
  });
  el.emoteRow.innerHTML = EMOTES.map((e) => `<button type="button" data-emote="${esc(e)}">${esc(e)}</button>`).join("");
  el.emoteRow.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-emote]");
    if (b) act("chat", { text: b.dataset.emote });
  });

  document.addEventListener("click", (e) => {
    const card = e.target.closest("button.card.playable[data-card-id]");
    if (card && el.selfArea.contains(card)) {
      const id = card.dataset.cardId;
      const c = (state.players[myIndex()].hand || []).find((x) => x.id === id);
      if (c && c.color === "wild") {
        pendingWildCardId = id;
        el.colorPicker.classList.remove("hidden");
      } else act("play", { card_id: id });
      return;
    }
    const map = {
      drawBtn: () => act("draw"), passBtn: () => act("pass"),
      unoBtn: () => act("uno"), catchBtn: () => act("catch_uno"),
      challengeBtn: () => act("challenge"), acceptBtn: () => act("accept"),
    };
    for (const [id, fn] of Object.entries(map)) {
      if (e.target.closest("#" + id)) { fn(); return; }
    }
  });

  el.drawPile.addEventListener("click", () => act("draw"));

  el.colorPicker.addEventListener("click", (e) => {
    const opt = e.target.closest(".color-opt[data-color]");
    if (opt && pendingWildCardId) {
      const id = pendingWildCardId;
      pendingWildCardId = null;
      el.colorPicker.classList.add("hidden");
      act("play", { card_id: id, color: opt.dataset.color });
    }
  });
  el.cancelColorBtn.addEventListener("click", () => {
    pendingWildCardId = null;
    el.colorPicker.classList.add("hidden");
  });

  el.rematchBtn.addEventListener("click", () => {
    el.winModal.classList.add("hidden");
    act("rematch");
  });
  el.winExitBtn.addEventListener("click", leaveRoom);

  setInterval(() => {
    if (store.role === "host" && room && E.expireTimers(room)) pushState();
    if (!state || state.status !== "playing") return;
    const me = state.players[myIndex()];
    const cd = $("unoCountdown");
    if (cd && me.pending_uno && me.uno_seconds != null) {
      cd.textContent = Math.max(0, Math.ceil(me.uno_seconds - (Date.now() / 1000 - state.server_time)));
    }
  }, 250);

  /* ---------- Boot / session restore ---------- */
  function boot() {
    el.soundBtn.textContent = soundOn ? "🔊" : "🔇";
    el.nameInput.value = localStorage.getItem("uno_name") || "";
    const params = new URLSearchParams(location.search);
    const urlRoom = (params.get("room") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
    const urlKey = (params.get("k") || "").slice(0, 24);
    if (urlRoom) {
      el.codeInput.value = urlRoom;
      el.lobbyError.textContent = "Enter your name and press Join to enter this room.";
    }

    let saved = null;
    try { saved = JSON.parse(localStorage.getItem("uno_session") || "null"); } catch {}
    if (saved && saved.room && saved.pid && saved.token && (!urlRoom || saved.room === urlRoom)) {
      if (saved.role === "host") {
        const restored = loadRoom(saved.room);
        if (restored && restored.players[0].id === saved.pid) {
          store = Object.assign({}, saved, { key: urlKey || saved.key || "" });
          room = restored;
          room.players[0].connected = true;
          room.players[1].connected = false;
          E.expireTimers(room);
          lastSeq = room.last_event ? room.last_event.seq : 0;
          lastWinSeq = lastSeq;
          saveSession();
          history.replaceState(null, "", `?room=${store.room}&k=${store.key}`);
          applyState(E.viewFor(room, store.pid));
          connectMqtt();
          return;
        }
      } else if (saved.role === "guest") {
        store = Object.assign({}, saved, { key: urlKey || saved.key || "" });
        saveSession();
        history.replaceState(null, "", `?room=${store.room}${store.key ? "&k=" + store.key : ""}`);
        showWaitingRoom();
        el.waitStatus.textContent = "Connecting…";
        connectMqtt();
        return;
      }
      localStorage.removeItem("uno_session");
    }
    showLobbyHome();
    if (urlRoom) el.nameInput.focus();
  }
  boot();
})();
