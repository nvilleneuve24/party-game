# Pocket Tee — project context for Claude Code

Pocket Tee is a Jackbox-style party game: one big screen (laptop/TV) shows the game, and every player's phone is the controller, joined in a mobile browser with a 4-letter room code. No app install for players. Golf is game 1; the plan is a collection of mini-games (tanks is game 2).

Owner: Nolan — self-taught developer (mainly SwiftUI), minimal web experience. Explain changes in plain language, keep him testing on real devices, and prefer small, playable steps.

## Current state

- No build step; plain files loaded by `index.html` (layout only) + `style.css`:
  - `js/net.js` — connection layer (Supabase). Exposes `Net.init()`, `Net.openRoom(code)`.
  - `js/party.js` — party shell: start screen, rooms/codes, lobby, players & colours, turns, HUD/banner/toast/scoreboard, phone controller and control layouts (swipe pad).
  - `js/sfx.js` — sound effects synthesized with Web Audio (no audio files); host only; mute saved in localStorage.
  - `js/games/golf.js` — golf module: course, drawing, physics, turn order, all golf wording. The header comment lists the module interface a new game must provide.
- Phones are generic: host sends each phone its status text, whether its controls are on, and the layout name (`st.pv`, `st.dv`, `st.lay`); phones send gestures as presence `input` (+ `aim`).
- Realtime channel is `party-<code>`.
- Host mode: "Host on the big screen" → generates a room code, draws a random top-down golf hole on a canvas (fairway polyline, round green, blob-shaped water and bunkers), runs ball physics, turn order (farthest from the pin plays next; ties → fewer strokes, then honours), scoreboard.
- Golf rounds: 9 holes, card of two par 3s / five par 4s / two par 5s shuffled (par 36). Par 3 = tee moved up the map; par 5 = same map but full shots carry ×0.72 (`hole.k`), yardage divided by k. Pick up at 10 strokes (penalties count). Final scoreboard after hole 9, then "Play another round".
- Wind per hole (0–15 mph, acceleration ≈7 units/s² per mph while airborne), shown as a badge on the course and in banner/phone text.
- Replays: shots are recorded; holed from off the green or putts > 95 units replay at 0.55× speed.
- Host menu (HUD "Menu" button): Reset hole, Skip hole, Add player here, Sound on/off, and tuning sliders defined by the game (`tunables`), saved per computer in localStorage `party-tune-golf`. Swing power sensitivity is sent to phones as `st.lo.full`.
- Phone mode: "Join with my phone" → code + name → status line, aim ◀ ▶ buttons, swipe pad. Swipe = pull down then flick up. Flick speed → power, swipe angle → direction offset, swipe bend → curve/spin.
- Local test player: "Add a player on this screen" lets the host swing with mouse/trackpad.
- Physics constants are near the top of `js/games/golf.js` (`SURF`, `G`, `clubFor()`); clubs auto-pick by distance (driver / iron / wedge / putter on the green).

## Realtime connection (important)

- Uses Supabase Realtime, project **"Pocket Tee"** (ref `pgtethtszasghevmaboh`, free tier, us-east-1). URL and publishable key are in `js/net.js` (`SB_URL`, `SB_KEY`); the publishable key is safe to ship client-side.
- `openRoom(code)` is the only place that touches Supabase. The game code calls a small interface: `presence(patch)`, `peers()`, `onPeers(fn)`, `onConnection(fn)`, `connected()`. Keep it that way so the transport stays swappable.
- **Free-tier limit lesson:** presence `track()` is heavily rate-limited (the host got kicked with `ClientPresenceRateLimitReached`). So `track()` is called only when role/code/name change; all frequent state (host game state, swings, aim) goes over **broadcast** event `p`, throttled to ≥150 ms, plus a 4 s heartbeat. Don't move frequent updates back to presence.
- Free Supabase projects pause after ~1 week idle; restore from the dashboard if connections fail.
- Host is authoritative: it runs the physics and publishes state; phones only send gestures.

## Hosting

- GitHub repo `nvilleneuve24/party-game` (public), served by GitHub Pages from `main` (root): https://nvilleneuve24.github.io/party-game/ — pushing to `main` redeploys (takes ~1 min).
- Folder was renamed from `pocket-tee` to `party-game`. Custom domain later. (Older Netlify Drop deploy is no longer the main link.)

## Roadmap (from the shared build guide)

1. **Project setup (done 2026-12-02):** repo + GitHub Pages; split `index.html` into a party shell (rooms, lobby, players, turns, scores, game picker, reconnect), a golf module, and the connection layer. Golf must play exactly as before.
2. **Refine golf (built 2026-12-02, awaiting real-device testing):** fixed pick-up/penalty loop, tie order, repeated phone buzz; added host menu + tuning sliders, wind, 9-hole rounds with par, sounds, short replays; hide test buttons behind a host menu.
3. **Tanks (game 2):** side-view artillery, destructible terrain, health bars, wind per turn, turn timer. Phone uses a "slingshot" control (drag back: direction = angle, length = power). Lobby game picker.
4. **Private beta:** real name/branding, game nights, fix reconnects/late joiners/phones sleeping.
5. **Ship:** pricing model, package host as desktop app, scale realtime as needed.

## Architecture rules

- Phones stay generic: the host tells each phone which control layout to show (swipe pad, slingshot, buttons, text). New games should reuse layouts, not require phone-side game logic.
- Each game module provides: its big-screen view, rules/physics, and which control layout it needs.
- Values from other players (names, presence) are untrusted: render with `textContent` or escape before using in HTML.

## Testing

- Before handing off a change: syntax-check, then simulate host + phone (two browser pages; a BroadcastChannel mock of `window.supabase` works well) and play through join → tee off → swing → turn change.
- Golf rules can be unit-tested in Node without a browser: load `js/games/golf.js` with `window=global` and a fake shell object (players Map, phase, turn, toast/nextTurn/push/banner/sfx stubs).
- Then Nolan tests on real devices: reload host and every phone after each deploy.
