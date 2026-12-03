# Who Wished That?

A holiday party game for 3 to 12 friends. Everyone secretly writes a holiday wish. Each round shows one wish and everyone guesses who wrote it. Correct guessers score; the author scores for every person they fool.

Built for Netlify Unwrapped, Track 1. The core primitive is **Netlify Server**: one long-lived process in `netlify/server/index.mjs` holds the rooms and every open WebSocket, so all players see the game update live. Rooms live in memory and expire after 3 hours idle.

Free to play, no login. Open the site, start a room, share the 4-letter code.
