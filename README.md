# UNO ♡ — two-player website (no server to run)

This is a **pure static website**. Host it anywhere that serves files (Netlify, GitHub Pages, Vercel, Cloudflare Pages) and two phones can play together using only a browser — no computer, app, or account needed.

## How it works
- One phone creates a room and gets a 6-letter code + a private invite link.
- The second phone opens the invite link (or enters the code) and enters their name.
- Both phones sync in real time over a public WebSocket MQTT relay (`wss://broker.emqx.io:8084/mqtt`, with automatic fallback to `wss://broker.hivemq.com:8884/mqtt`).
- The room creator's browser is the authoritative game engine (`engine.js`); the other device sends actions and receives its own private view of the game (opponent's hand stays hidden).
- Game progress is saved in the host browser's `localStorage`, so refreshing the page reconnects.

## Publish it (free)
1. **Netlify Drop (fastest):** open https://app.netlify.com/drop and drag this `uno-web` folder onto the page. You'll get a public `*.netlify.app` link right away — send that link + room code to your partner.
2. **GitHub Pages:** push this folder to a GitHub repo, then Settings → Pages → Deploy from a branch.
3. **Other static hosts:** upload the contents of `uno-web/` (including `mqtt.min.js`) as the site root.

## Local preview
```bash
python -m http.server 8001
```
Then open http://localhost:8001 in two tabs.

## Rules included
2-player UNO with 108 cards, Skip/Reverse go again, +2 stacking, Wild +4 Challenge/Accept, 5-second UNO! call window + Catch UNO! +2, scoring, rematch, chat/emotes, sound toggle, and responsive mobile layout.

## Files
- `index.html`, `styles.css`, `app.js` — interface and networking
- `engine.js` — UNO rules engine (shared logic)
- `mqtt.min.js` — bundled MQTT over WebSockets client ([MIT](https://github.com/mqttjs/MQTT.js))
- `render.yaml` — Render static-site blueprint
