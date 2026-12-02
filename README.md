# Pocket Tee

Arcade golf for the whole room. One screen shows the course; everyone swings by swiping on their phone.

## Play

1. Open the game on a laptop or TV and tap **Host on the big screen**.
2. On each phone, open the same link, tap **Join with my phone**, and enter the 4-letter code and a name.
3. Tap **Tee off** on the big screen.
4. To swing, pull down on the phone's swipe pad, then flick up. Faster means harder; bend the swipe to curve the ball. Use ◀ ▶ to aim.

## Run locally

Static files, no build step. Open `index.html` in a browser, or serve the folder:

```
python3 -m http.server 8000
```

Phones on the same Wi-Fi can't reach `localhost`, so test multiplayer from the deployed link.

## Tech

- HTML canvas + plain JavaScript, no build step.
- `js/party.js` is the party shell (rooms, lobby, turns, phone controller); `js/games/` holds each game; `js/net.js` is the connection layer.
- Supabase Realtime for the phone-to-screen connection.
