/* UNO rules engine — shared by host and guest (browser-only, no server). */
window.UnoEngine = (() => {
  "use strict";

  const COLORS = ["red", "yellow", "green", "blue"];
  const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const UNO_WINDOW = 5.0;
  const CATCH_WINDOW = 15.0;

  const nowSec = () => Date.now() / 1000;
  const rand = (n) => Math.floor(Math.random() * n);
  const choice = (arr) => arr[rand(arr.length)];

  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = rand(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function makeCard(color, value, uid) {
    return { id: `${color}_${value}_${uid}`, color, value };
  }

  function buildDeck() {
    const deck = [];
    let uid = 0;
    for (const color of COLORS) {
      deck.push(makeCard(color, "0", uid++));
      for (const value of ["1","2","3","4","5","6","7","8","9","skip","reverse","draw2"]) {
        deck.push(makeCard(color, value, uid++));
        deck.push(makeCard(color, value, uid++));
      }
    }
    for (let i = 0; i < 4; i++) deck.push(makeCard("wild", "wild", uid++));
    for (let i = 0; i < 4; i++) deck.push(makeCard("wild", "wild4", uid++));
    return shuffle(deck);
  }

  function cardPoints(card) {
    if (/^\d+$/.test(card.value)) return parseInt(card.value, 10);
    return card.value.startsWith("wild") ? 50 : 20;
  }

  function makeCode() {
    let s = "";
    for (let i = 0; i < 6; i++) s += choice(CODE_ALPHABET);
    return s;
  }

  function makeToken() {
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    let s = "";
    for (let i = 0; i < 24; i++) s += choice(chars);
    return s;
  }

  function makeSeat() {
    return { id: null, token: null, name: null, hand: [], joined: false,
      pending_uno: false, uno_deadline: null, catchable: false,
      catch_deadline: null, uno_called: false, connected: false };
  }

  function createRoom(code, name, pid, token) {
    const p0 = makeSeat();
    Object.assign(p0, { id: pid, token, name, joined: true, connected: true });
    return {
      code, players: [p0, makeSeat()], deck: [], discard: [],
      current_color: null, current: 0, direction: 1, pending_draw: 0,
      challenge: null, drew_card: false, status: "waiting", winner: null,
      scores: [0, 0], round: 1, log: [], chat: [], last_event: null,
      seq: 0, last_activity: nowSec(),
    };
  }

  function joinRoom(room, name, pid, token) {
    const seat = room.players[1];
    if (seat.joined && seat.token !== token) return { ok: false, error: "This room already has two players." };
    const alreadyHere = seat.joined && seat.connected;
    if (!seat.joined) {
      Object.assign(seat, { id: pid, token, name, joined: true });
      logEvent(room, `${seat.name} joined the room.`);
    }
    seat.connected = true;
    room.last_activity = nowSec();
    return { ok: true, pid: seat.id, token: seat.token, name: seat.name, changed: !alreadyHere };
  }

  function bump(room, ev) {
    room.seq = (room.seq || 0) + 1;
    room.last_event = Object.assign({ seq: room.seq }, ev);
  }

  function logEvent(room, text) {
    room.log.unshift({ text, t: nowSec() });
    room.log.length = Math.min(room.log.length, 10);
  }

  function drawOne(room) {
    if (!room.deck.length) {
      if (room.discard.length > 1) {
        const top = room.discard.pop();
        room.deck = shuffle(room.discard);
        room.discard = [top];
      } else {
        room.deck = buildDeck();
      }
    }
    return room.deck.pop();
  }

  function drawCards(room, pidx, count) {
    const hand = room.players[pidx].hand;
    for (let i = 0; i < count; i++) hand.push(drawOne(room));
  }

  function clearUnoFlags(p) {
    p.pending_uno = false;
    p.uno_deadline = null;
    p.catchable = false;
    p.catch_deadline = null;
    p.uno_called = false;
  }

  function advance(room, steps = 1) {
    room.current = (room.current + steps) % 2;
    room.drew_card = false;
  }

  function expireTimers(room) {
    if (room.status !== "playing") return false;
    const now = nowSec();
    let changed = false;
    for (const p of room.players) {
      if (p.pending_uno && now >= p.uno_deadline) {
        p.pending_uno = false;
        p.uno_deadline = null;
        p.catchable = true;
        p.catch_deadline = now + CATCH_WINDOW;
        logEvent(room, `${p.name} forgot to call UNO!`);
        changed = true;
      } else if (p.catchable && now >= p.catch_deadline) {
        p.catchable = false;
        p.catch_deadline = null;
        changed = true;
      }
    }
    return changed;
  }

  function startRound(room, starter = null) {
    room.deck = buildDeck();
    room.discard = [];
    for (const p of room.players) {
      p.hand = [room.deck.pop(), room.deck.pop(), room.deck.pop(), room.deck.pop(),
                room.deck.pop(), room.deck.pop(), room.deck.pop()];
      clearUnoFlags(p);
    }
    while (true) {
      const card = room.deck.pop();
      if (card.color !== "wild") { room.discard.push(card); break; }
      room.deck.unshift(card);
    }
    room.current_color = room.discard[room.discard.length - 1].color;
    room.current = starter !== null ? starter : rand(2);
    room.direction = 1;
    room.pending_draw = 0;
    room.challenge = null;
    room.drew_card = false;
    room.status = "playing";
    room.winner = null;
    bump(room, { kind: "start", by: null });
    room.last_activity = nowSec();
    logEvent(room, `Round ${room.round} started — ${room.players[room.current].name} goes first.`);
    room.round += 1;
  }

  function finishRound(room, winnerIdx) {
    const loserIdx = 1 - winnerIdx;
    const points = room.players[loserIdx].hand.reduce((sum, c) => sum + cardPoints(c), 0);
    room.scores[winnerIdx] += points;
    room.status = "finished";
    room.winner = winnerIdx;
    room.challenge = null;
    room.pending_draw = 0;
    room.drew_card = false;
    for (const p of room.players) clearUnoFlags(p);
    bump(room, { kind: "win", by: winnerIdx, points });
    room.last_activity = nowSec();
    logEvent(room, `${room.players[winnerIdx].name} wins! +${points} points.`);
  }

  function canPlay(room, pidx, card) {
    const top = room.discard[room.discard.length - 1];
    if (room.pending_draw > 0) return card.color !== "wild" && card.value === "draw2";
    if (card.color === "wild") return true; // Wild +4 is playable; opponent may challenge.
    return card.color === room.current_color || card.value === top.value;
  }

  function viewFor(room, pid) {
    const now = nowSec();
    const players = room.players.map((p) => {
      const isSelf = p.id === pid;
      return {
        id: p.id, name: p.name, count: p.hand.length,
        hand: isSelf ? p.hand.map((c) => ({ ...c })) : null,
        uno_called: p.uno_called,
        pending_uno: Boolean(p.pending_uno && isSelf),
        uno_seconds: isSelf && p.pending_uno ? Math.max(0, p.uno_deadline - now) : null,
        catchable: Boolean(p.catchable && !isSelf),
        connected: p.connected,
      };
    });
    return {
      code: room.code, status: room.status, round: room.round,
      scores: room.scores.slice(), current: room.current,
      current_color: room.current_color, pending_draw: room.pending_draw,
      drew_card: room.drew_card,
      challenge: room.challenge ? { by: room.challenge.by, target: room.challenge.target } : null,
      discard_top: room.discard.length ? room.discard[room.discard.length - 1] : null,
      discard: room.discard.slice(-5).map((c) => ({ ...c })),
      deck_count: room.deck.length, players, winner: room.winner,
      log: room.log.slice(0, 6), chat: room.chat.slice(-40),
      last_event: room.last_event, server_time: now,
    };
  }

  const fail = (error) => ({ ok: false, error });

  function handleAction(room, pidx, data) {
    const action = data && data.type;
    const p = room.players[pidx];
    const oppIdx = 1 - pidx;
    const opp = room.players[oppIdx];
    const now = nowSec();
    room.last_activity = now;

    if (action === "start") {
      if (pidx !== 0) return fail("Only the room creator can start.");
      if (room.status !== "waiting") return fail("Game already started.");
      if (!opp.joined) return fail("Waiting for the other player to join.");
      startRound(room);
      return { ok: true };
    }
    if (action === "rematch") {
      if (room.status !== "finished") return fail("Round is still in progress.");
      startRound(room, oppIdx);
      return { ok: true };
    }
    if (action === "chat") {
      const text = String((data && data.text) || "").slice(0, 160).trim();
      if (!text) return fail("Empty message.");
      room.chat.push({ by: p.id, name: p.name, text, t: now });
      if (room.chat.length > 40) room.chat = room.chat.slice(-40);
      bump(room, { kind: "chat", by: p.id });
      return { ok: true };
    }
    if (room.status !== "playing") return fail("Game is not in progress.");

    if (action === "uno") {
      if (!(p.pending_uno && now <= p.uno_deadline + 3)) return fail("Nothing to call UNO for right now.");
      p.pending_uno = false; p.uno_deadline = null; p.uno_called = true;
      p.catchable = false; p.catch_deadline = null;
      logEvent(room, `${p.name} called UNO!`);
      bump(room, { kind: "uno", by: p.id });
      return { ok: true };
    }
    if (action === "catch_uno") {
      if (!(opp.catchable && now <= opp.catch_deadline)) return fail("No missed UNO to catch.");
      opp.catchable = false; opp.catch_deadline = null;
      drawCards(room, oppIdx, 2);
      logEvent(room, `${p.name} caught ${opp.name}'s missing UNO! +2 cards.`);
      bump(room, { kind: "penalty", by: p.id });
      return { ok: true };
    }

    if (room.challenge) {
      const ch = room.challenge;
      if (action === "challenge") {
        if (ch.by !== pidx) return fail("Only the challenged player can challenge.");
        room.challenge = null;
        if (ch.legal) {
          drawCards(room, pidx, 6);
          room.current = ch.target;
          logEvent(room, `Challenge failed — ${p.name} draws 6!`);
          bump(room, { kind: "challenge_fail", by: p.id });
        } else {
          drawCards(room, ch.target, 4);
          room.current = pidx;
          logEvent(room, `Challenge successful! ${opp.name} draws 4.`);
          bump(room, { kind: "challenge_ok", by: p.id });
        }
        room.drew_card = false;
        return { ok: true };
      }
      if (action === "accept") {
        if (ch.by !== pidx) return fail("Only the challenged player can respond.");
        room.challenge = null;
        drawCards(room, pidx, 4);
        room.current = ch.target;
        room.drew_card = false;
        logEvent(room, `${p.name} takes the +4.`);
        bump(room, { kind: "draw_penalty", by: p.id, count: 4 });
        return { ok: true };
      }
      return fail("Resolve the Wild +4 first (Challenge or Accept).");
    }

    if (room.current !== pidx) return fail("It's not your turn.");

    if (action === "play") {
      const cardId = String((data && data.card_id) || "");
      const idx = p.hand.findIndex((c) => c.id === cardId);
      if (idx < 0) return fail("You don't have that card.");
      const card = p.hand[idx];
      if (!canPlay(room, pidx, card)) return fail("That card can't be played right now.");
      const color = data && data.color;
      if (card.color === "wild" && !COLORS.includes(color)) return fail("Pick a color first.");

      const legalWild4 = !p.hand.some((c) => c.color === room.current_color);
      p.hand.splice(idx, 1);
      room.discard.push(card);
      room.current_color = card.color === "wild" ? color : card.color;
      clearUnoFlags(p);
      room.drew_card = false;
      const val = card.value;

      if (val === "wild4") {
        room.challenge = { by: oppIdx, target: pidx, legal: legalWild4 };
        logEvent(room, `${p.name} played Wild +4 (${room.current_color}).`);
        bump(room, { kind: "wild4", by: p.id });
      } else if (val === "draw2") {
        room.pending_draw += 2;
        advance(room, 1);
        logEvent(room, `${p.name} played +2 (${room.current_color}).`);
        bump(room, { kind: "draw2", by: p.id });
      } else if (val === "skip" || val === "reverse") {
        advance(room, 2);
        logEvent(room, `${p.name} played ${val === "skip" ? "Skip" : "Reverse"} — goes again!`);
        bump(room, { kind: "skip", by: p.id });
      } else {
        advance(room, 1);
        bump(room, { kind: "play", by: p.id });
      }

      if (p.hand.length === 0) finishRound(room, pidx);
      else if (p.hand.length === 1) {
        p.pending_uno = true;
        p.uno_deadline = now + UNO_WINDOW;
        p.uno_called = false;
      }
      return { ok: true };
    }

    if (action === "draw") {
      if (room.drew_card) return fail("Play the card you drew or pass.");
      if (room.pending_draw > 0) {
        const n = room.pending_draw;
        room.pending_draw = 0;
        drawCards(room, pidx, n);
        advance(room, 1);
        logEvent(room, `${p.name} draws ${n} and loses a turn.`);
        bump(room, { kind: "draw_penalty", by: p.id, count: n });
      } else {
        const card = drawOne(room);
        p.hand.push(card);
        room.drew_card = true;
        bump(room, { kind: "draw", by: p.id });
        if (!canPlay(room, pidx, card)) {
          advance(room, 1);
          logEvent(room, `${p.name} draws a card.`);
        }
      }
      return { ok: true };
    }

    if (action === "pass") {
      if (!room.drew_card) return fail("You can only pass right after drawing.");
      advance(room, 1);
      logEvent(room, `${p.name} passes.`);
      bump(room, { kind: "pass", by: p.id });
      return { ok: true };
    }
    return fail("Unknown action.");
  }

  return { COLORS, makeCode, makeToken, createRoom, joinRoom, handleAction,
           viewFor, expireTimers, canPlay, buildDeck, cardPoints };
})();
