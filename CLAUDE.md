# Pocket Tee — project context for Claude Code

Pocket Tee is a Jackbox-style party game: one big screen (laptop/TV) shows the game, and every player's phone is the controller, joined in a mobile browser with a 4-letter room code. No app install for players. Golf is game 1; the plan is a collection of mini-games (tanks is game 2).

Owner: Nolan — self-taught developer (mainly SwiftUI), minimal web experience. Explain changes in plain language, keep him testing on real devices, and prefer small, playable steps.

## Current state

- No build step; plain files loaded by `index.html` (layout only) + `style.css`:
  - `js/net.js` — connection layer (Supabase). Exposes `Net.init()`, `Net.openRoom(code)`.
  - `js/party.js` — party shell: start screen, rooms/codes, lobby, players & colours, turns, HUD/banner/toast/scoreboard, phone controller and control layouts (swipe pad).
  - `js/sfx.js` — sound effects synthesized with Web Audio (no audio files); host only; mute saved in localStorage.
  - `js/games/golf.js` — golf module: course, drawing, physics, turn order, all golf wording. The header comment lists the module interface a new game must provide.
- Phones are generic: host sends each phone its status text, whether its controls are on, and the layout name (`st.pv`, `st.dv`, `st.lay`); phones send gestures as presence `input` `{id,kind:'choose'|'swing',…}` (+ `aim`) and ★ Host commands as `cmd` `{id,c:'start'|'next'|'reset'|'skip'|'sound'|'tune'}`.
- **Player identity:** each phone has a permanent `pid` in localStorage (`party-pid`); players are keyed by pid, so sleep/reload/reconnect = same player. Last game saved in `party-last` → start screen shows "Rejoin ABCD as Name" (4 h). Phone watchdog reconnects by itself if the big screen goes quiet for 7 s (or on wake).
- **Who's here** is decided by when we last heard from a peer (`seen`, from broadcasts/heartbeat), not the presence list (a dead phone lingers there ~30 s+). Silent 9 s → "away" (chip dashed); away on their turn 8 s more → turn passes; away players are never removed mid-game (lobby: dropped after 20 s).
- **★ Host phone:** earliest-joined player who's here. Gets Start game (lobby), Next hole (scoreboard) and a ☰ Menu button in the phone's top bar (reset/skip/sound/tuning sliders). Passes to the next player while they're away. Big-screen buttons still work too.
- **Controller** (`Controller()` in party.js, used by phones and the on-screen "Couch" player): stat tiles (To pin / Lie / Wind, sent as `stats`) → "Pick a club" buttons with flight pictures (`sk` numbers → SVG built on the phone, no distances shown) and a green-outlined "Recommended" club (`rec`) → compact selected-club row + Change → distance meter (pin marker = pin distance as % of full power) → hold-to-repeat aim → swipe pad. **Swing = pull down for power, flick up for accuracy** (`analyze()` in party.js): power = how far you pull below where your finger went down (100% = `pull` × pad height, default 55%, tunable); the meter fills live while pulling and the pad shows a red Pin line (how far to pull for the pin) and a dashed 100% line. The upward stroke sets accuracy only (angle off straight-up → off-line, bend → curve); speed doesn't matter; releasing without flicking up cancels. Trace stays until your next turn: pull coloured by power, flick white, dashed straight-up line to judge accuracy. Pad hidden when there's nothing to show. Animated swipe demo for a device's first 3 swings (`party-swings`).
- Realtime channel is `party-<code>`.
- Host mode: "Host on the big screen" → generates a room code, draws a random top-down golf hole on a canvas (fairway polyline, round green, blob-shaped water and bunkers), runs ball physics, turn order (farthest from the pin plays next; ties → fewer strokes, then honours), scoreboard.
- Golf rounds: 9 holes, card of two par 3s / five par 4s / two par 5s shuffled (par 36). Par 3 = tee moved up the map; par 5 = same map but full shots carry ×0.72 (`hole.k`), yardage divided by k. Pick up at 10 strokes (penalties count). Final scoreboard after hole 9, then "Play another round".
- Wind per hole (0–15 mph, acceleration ≈7 units/s² per mph while airborne), shown as a badge on the course and in banner/phone text.
- Replays: shots are recorded; holed from off the green or putts > 95 units replay at 0.55× speed.
- Host menu (HUD "Menu" button): Reset hole, Skip hole, Add player here, Sound on/off, and tuning sliders defined by the game (`tunables`), saved per computer in localStorage `party-tune-golf`. Swing power sensitivity is sent to phones as `st.lo.full`.
- Phone mode: "Join with my phone" → code + name → status line, aim ◀ ▶ buttons, swipe pad. Swipe = pull down then flick up. Flick speed → power, swipe angle → direction offset, swipe bend → curve/spin.
- Local test player: "Add a player on this screen" lets the host swing with mouse/trackpad.
- Physics constants are near the top of `js/games/golf.js` (`SURF`, `G`, `CLUBS`, `LIE`).
- **Clubs (player picks each shot):** Driver carries 220 yds, Wedge 120 yds at 100% (no wind, no roll); Putter rolls 60 yds at 100% on the green (less on slower grass). Power is linear: X% power ≈ X% of full distance (air clubs: speed × power, constant launch height; putter: speed × √power).
- **Lies:** rough keeps 60% (driver) / 80% (wedge); sand 35% / 80% / putter 40%. Max distances shown on the phone already include the lie.
- **Players build each hole** (default on; pre-match setting in the lobby on the big screen and the ★ Host phone — tunables with `lobby:true` render there — and still in the ☰ Menu; tunable `build`). Shell phase `'setup'` (shell routes picks to `game.onSetupInput`; `teeOff/newRound/resetRound` return true while the game runs setup, then the game calls `S.nextTurn()`). Two stages:
  1. **Shape** (20 s): Length / Theme / Wind handed out by shuffled rotation (1 player gets all three; 2 split them; 3+ one each, others wait). Then the hole's shape is built and shown (1.8 s).
  2. **Hazards** (35 s): EVERY player picks Tree / Bunker / Pond / Stream and taps where it goes on a map of the hole on their phone (re-tap to move, "Lock it in"). The host validates (on the course, ≥90 from the tee, clear of the green) and the big screen shows live previews. Each hazard's exact shape is made at tap time (`hazShape`) and used for phone map, big-screen preview and the real hole. **No overlaps** (decided with Nolan 2026-12-02: block with a warning rather than auto-move): a placement can't touch water or another player's hazard ("Too close to Ava's pond. Move it over a bit."); close by is fine; plain bunkers it covers are cleared; course trees it covers are moved nearby. Unpicked = random type + random legal non-overlapping spot. 5+ players → hazards 80% size. Then a 3.5 s reveal and play.
  - The map is generic: game's `sharedMap()` → `st.map` = `{w,h,ops:[fill|line|poly|circle|ring|mark]}` drawn by the phone controller; taps come back as input `{kind:'tap',x,y}` in world units. Phone views with `map:true` show it.
- Greens are irregular blobs (`h.green`, centre `h.gc`, max radius `h.gR`); the cup sits off-centre on them. Use `gc/gR` for anything about the green area, `cup` only for the hole itself.
- Phone shows no distance/lie/wind any more: those are big tiles on the big screen. **Bottom bar** (decided with Nolan 2026-12-02, replaced the floating corner card that covered the course): fixed strip under the course — hole (`game.barInfo()` {t,s}) | whose turn + club/stroke (`banner()` title/sub) | tiles (`banner().stats`); swing power is a thin strip along its top edge. Always shown on the big screen so the course doesn't jump; `resize()` sizes the course between the top HUD and the bar. The old hole label in the top HUD is gone (`focus()` is now unused).
- **Screens stay awake:** `keepAwake()` in party.js asks for a Screen Wake Lock on join/host and again whenever the tab comes back (browsers drop it when hidden). Needs iOS 16.4+ / recent Chrome; silently skipped otherwise.
- **Rejoining mid-build:** a player who was away when building started is added to the hazard stage when they come back (`onSetupInput` adds them; `phoneView` shows them the picker). They don't get a shape pick (that stage is short). Reveal title is just "Hole N". Club picks switch instantly on the phone (`inst` views; host confirms). Flick accuracy factor is tunable (`acc`, default 0.6).
- **Themes:** Classic, Forest (2× in-play trees), Narrow (fairway ×0.66, rough ×0.6), Island green (water ring round the green, no greenside bunkers), Links (golden colours, no trees, pot bunkers), **Islands** (`isles`, added 2026-12-02 at Nolan's request: open water everywhere — off-screen counts as water too — with a tee island, landing islands spaced ~one shot apart (`round(L/(320k))-1`, at least 1 on par 4/5, none on par 3) and a green island; each island = rough blob `o` with a fairway blob `f` (66%); no base bunkers/trees). Robot ≈ par on it.
- **Greens always fit on screen:** after the green blob is made it's shifted so it plus a margin sits inside the world (the edge is out of bounds; a clipped green once cost Nolan a stroke). 5400-hole check passes.
- **Deploy versioning:** `index.html` has `<meta name="app-v">` and `?v=` on every css/js file — **bump both on every deploy**. Host sends `st.v`; a phone with a different version reloads itself (max 2× per 2 min). Added because a cached old copy on a phone missed the between-hole scores.
- **Call the shot + heckle cards** (designed with Nolan 2026-12-02): while someone lines up a non-putt, every other player's phone shows Green / Fairway / Rough / Sand / Splash-OB (`v.side` choices, input kinds `call`/`card`, routed by the shell to `game.onSideInput` for players who aren't up). Calls lock at the swing; the result toast gets a second line "🎯 Called it: …" (`S.toast(m,sub)`). Every 3 right calls → a random heckle card (hold ≤2): Shaky hands (aim ±3.5–7.5°, power ±12%), Gust (+8 mph for that shot, restored next turn), Mole (nudges their ball 25–45 units now, never into water/OOB), Extra hazard (used automatically at the next build: a bonus placement keyed `<id>+`; only dealt when building is on). One card per shot, played before the swing. Scoreboard has a 🎯 column; chips show 🃏 per card. Notes to a phone expire after 9 s (`setNote/noteOf`).
- **Driver bump:** a soft driver flies lower and flatter (`lo=pow^0.65`: launch height × lo, speed × pow/lo, so carry still ∝ power) and runs. Wind push on any air shot is × √power, so soft shots aren't blown backwards (a 5% wedge into 15 mph used to go 36 yds backwards).
- Phone power meter ticks: 0 / 25 / 50 / 75 / 100%.
- **Phone scoreboard:** host sends `st.sc` (from `game.scores()`: cols + rows {n,c,v}); phones show it inline between holes (`#pScoreInline`, phase done; the swing pad is hidden then) and behind a Scores button in the top bar any time (`#pscores` sheet). Built with textContent.
- Hazard placement never covers the tee or green, keeps clear of other hazards, widens its search / clears a plain bunker / moves zone rather than dropping a player's pick (3000-hole check: 1500/1500 ponds, 1499/1500 streams).
- **Course layout (console-golf style):** fairway → rough band (`ROUGH`=70 units each side, and around the green) → dark out-of-bounds everywhere else, full of dark "forest" trees. Cutting a dogleg = flying over OOB. Water is placed on/beside the fairway. Ground is painted once per hole into an off-screen picture (`hole.art`). 3–8 trees in play in the rough. **Trees have height** (decided with Nolan 2026-12-02: stay top-down 2D, fake the height): course trees `TREE_H`=45, player "big tree" `BIG_TREE_H`=58, OOB forest 55; a full driver peaks ≈70, so it sails over a course tree from ~60 to ~160 yds out (big tree ~100–150). A ball under the treetop either clips it (path passes the outer branches or near the top → keeps going, slowed 30–55%, nudged off line: "Through the branches") or hits the thick middle (drops almost straight down under it: "Into the tree"). Never bounces back toward the tee. Ball drawn under the leaves while inside a canopy, over them when above. Rolling balls bounce off trunks; trees you start under are ignored. Theme trees are real hazards; ones a placed hazard lands on are moved to the nearest clear rough spot, not deleted.
- **Big-screen camera (2026-12-03, Nolan: "always show the entire hole and fill every screen"):** the canvas fills the whole area between the HUD and the bottom bar. `game.view()` returns the world rect that must be visible (`holeBox(hole)`: fairway+rough band, green surround or islands, +30 margin, min 700×360 so par 3s don't over-zoom; the whole world while building, since build panels are laid out on it) plus `lim` (the painted area). Shell `camera()` fits it (contain), centres it, keeps the screen inside `lim`, and glides between views. The ground is painted and playable past the world edges (`PX`=260, `PY`=200 → `AX/AY/AW/AH`); `surf()` only goes OOB/water beyond that, and the dark forest fills the whole painted area. Phone hazard map is cropped to the same hole box (`sharedMap` has `x,y`; phone offsets draw + taps).
- **World size (2026-12-03):** `W`=1200 × `H`=560 (was 1000) so the course fills wide screens; par 3/4 layouts are the old ones shifted right by `OX`=100 (centred), par 5s stretch across the full width with `K5`=0.78 (avg ≈ 650 yds; robot ≈ 5.6). Avg par 3 ≈ 230 yds, par 4 ≈ 410.
- **Par scale (older note, par 5 k now `K5`):** par 5s use `hole.k`=0.66 (drawn "zoomed out": shots, green, putter and wind scaled so a yard means the same everywhere; fairway kept at 82% and rough full width so they stay fair). Par 3 tee at x 400–480.
- Recommended club: putter on the green or a short (≤60% of putter range) putt from the fairway; wedge if pin ≤ wedge range ×1.05; else driver.
- Robot-golfer sim (sloppy: ±20% power, ±4° aim, perfect putting) averaged ≈ 2.9 / 5.2 / 5.5 on par 3/4/5 with wind (after the OOB-band change).
- CSS gotcha: `[hidden]{display:none!important}` is global — without it, classes that set `display` (e.g. `.row`) silently un-hide elements (this caused the non-host "Host menu" flash).

## To revisit with Nolan

- **Heckle cards:** he hasn't playtested them yet (asked 2026-12-03 to revisit later): balance of Mole/Gust/Shaky, 3 calls per card, max 2 held.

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
2. **Refine golf (built 2026-12-02; first real-device playtest done → feedback round 1 built same day: ★ Host phone, controller feedback, rejoin, club choice, rough/OOB, trees):** fixed pick-up/penalty loop, tie order, repeated phone buzz; added host menu + tuning sliders, wind, 9-hole rounds with par, sounds, short replays; hide test buttons behind a host menu.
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
- Browser tests: phones in one test browser share localStorage, so give each its own `party-pid` (and `party-last`) with an init script.
- Curve mapping confirmed by Nolan (2026-12-02): a flick that bows right curves the ball LEFT. Keep it.
- Then Nolan tests on real devices: reload host and every phone after each deploy.
