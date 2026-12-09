# Presence API

A small serverless API, deployed on Vercel, that powers the live panels on my portfolio (https://nullamnesiac.github.io): what I'm listening to on Spotify, my top artists, tracks and albums, 30-second song previews, and what I'm playing on Steam.

It has four endpoints: `/api/now-playing` (live Spotify data), `/api/top` (optional top artists, tracks and albums from Spotify), `/api/preview` (30-second song clips) and `/api/steam` (optional, what I'm playing on Steam).

The API exists so the Spotify credentials stay on the server. My portfolio is a static site, so anything placed in its code would be public.

## Preview

On my portfolio the Spotify and Steam widgets start as two small tiles. Clicking a tile grows it in place into its panel.

<img src="assets/widgets_collapsed.png" alt="The Spotify and Steam tiles, collapsed, side by side" width="260">

### Spotify

Shows what I'm playing, or the last song I played, with a live progress bar, a waveform, an explicit badge and a button that plays a 30-second preview (with a warning first if the song is explicit).

The top artists, tracks and albums lists show ten rows in two columns on a desktop. On a phone they show the first five, with a "Show all 10" button to reveal the rest.

<img src="assets/spotify_widget_expanded.png" alt="The Spotify panel, expanded, showing a song that is playing" width="420">

<img src="assets/spotify_widget_preview.gif" alt="Opening the Spotify panel and playing a 30-second preview" width="420">

[Watch it with sound (mp4)](assets/spotify_widget_preview.mp4)

### Steam

Shows the game I'm playing or played last, and my most played games from the past two weeks.

<img src="assets/steam_widget_expanded.png" alt="The Steam panel, expanded, showing the last game played and recent games" width="360">

<img src="assets/steam_widget_preview.gif" alt="Opening the Steam panel" width="360">

[Watch the Steam preview (mp4)](assets/steam_widget_preview.mp4)

## How it works

1. The client calls `GET /api/now-playing`.
2. The function exchanges a long-lived Spotify **refresh token** for a short-lived access token.
3. It calls Spotify's `currently-playing` endpoint with that access token.
4. If nothing is playing (or the current item is a podcast or ad), it calls the `recently-played` endpoint and returns the most recent track instead, along with the time it was played.
5. It returns a simplified JSON response to the client.

Responses are cached at the edge for 10 seconds (`Cache-Control: s-maxage=10`), so frequent polling from the widget doesn't hit Spotify on every request.

## Response format

### `GET /api/now-playing`

While a track is playing:

```json
{
  "isPlaying": true,
  "title": "Track name",
  "artist": "Artist One, Artist Two",
  "albumImageUrl": "https://...",
  "songUrl": "https://open.spotify.com/track/...",
  "explicit": true,
  "progressMs": 83000,
  "durationMs": 225000
}
```

`explicit` is Spotify's explicit flag for the track. The portfolio shows a small "E" badge next to the title when it is `true`.

`progressMs` is how far into the song I am and `durationMs` is the song's length, both in milliseconds. The portfolio uses them to draw a live progress bar: it takes the real position from each response, then counts forward locally between polls. Because of the 10 second cache, the position can be up to about 10 seconds behind.

When nothing is playing, the same fields are returned for the most recent track, with `isPlaying` set to `false` and a `playedAt` field added:

```json
{
  "isPlaying": false,
  "title": "Track name",
  "artist": "Artist One, Artist Two",
  "albumImageUrl": "https://...",
  "songUrl": "https://open.spotify.com/track/...",
  "explicit": false,
  "playedAt": "2026-10-20T22:14:03.512Z"
}
```

`playedAt` is an ISO 8601 timestamp (UTC) from Spotify's `recently-played` endpoint, and marks when the track finished playing. The portfolio uses it to show how long ago I listened, in the style of phone notifications: "just now", "5 min ago", "3 hr ago" (minutes are dropped after the first hour), "yesterday", "4 days ago", and then a plain date after a week.

`playedAt` is only included for last-played tracks. If a track is paused, Spotify still reports it as the current item, so it comes back with `isPlaying: false` and no `playedAt`. Spotify doesn't say when it was paused, so the widget notes the moment it last saw the track playing and counts from there ("Last played just now", then "5 min ago"). If the page is opened while a track is already paused, there is nothing to count from and it shows "Paused".

If no track is available, or Spotify returns an error:

```json
{ "isPlaying": false }
```

### `GET /api/preview`

Finds a 30-second preview clip for a song, so the portfolio's play buttons have something to play: `/api/preview?title=Haunted&artist=Laufey`.

```json
{
  "available": true,
  "url": "https://audio-ssl.itunes.apple.com/...",
  "explicit": false,
  "cleanOnly": false,
  "source": "Apple Music",
  "alternatives": [{ "url": "https://cdnt-preview.dzcdn.net/...", "explicit": true, "source": "Deezer" }]
}
```

Spotify no longer gives preview clips to new apps, so this looks the song up in Apple's iTunes Search API first and Deezer's search API second (both are free and need no key). A result is only accepted if its artist and title match, with things like "- Visualizer" or "(feat. ...)" ignored. If `explicit=1` is sent (Spotify's explicit flag), the explicit version is preferred so the clip matches the song's E badge. `explicit` in the response is the clip's own flag, which the portfolio uses to show a warning before playing. Only audio addresses on Apple's and Deezer's servers are passed through. If no clip is found it returns `{ "available": false }`. Each lookup tries a few searches, from exact to broad (the broadest lists the artist's own songs and picks the title out of them). Add `&debug=1` to see what each search found, which helps work out why a particular song has no preview. `alternatives` lists other clips for the same song (up to three), so the page can try the next one if the first fails to play. Apple clips are cached for a day. Deezer's clip addresses contain a token that expires, so any response that includes one is cached for only 15 minutes. No environment variables are needed.

### `GET /api/top`

My top artists, tracks and albums straight from Spotify. Add `?range=short` (about 4 weeks, the default), `medium` (about 6 months) or `long` (about a year):

```json
{
  "available": true,
  "range": "short",
  "profileUrl": "https://open.spotify.com/user/...",
  "artists": [{ "name": "...", "url": "https://open.spotify.com/artist/...", "image": "https://i.scdn.co/..." }],
  "tracks":  [{ "name": "...", "artist": "...", "url": "...", "image": "...", "explicit": true }],
  "albums":  [{ "name": "...", "artist": "...", "url": "...", "image": "..." }]
}
```

Spotify only gives a ranking, so there are no play counts. Top albums are worked out from my top 50 tracks. It needs the `user-top-read` permission on the refresh token (see steps 2 and 5 under Setup). Responses are cached for an hour.

### `GET /api/steam`

Returns the game I'm playing on Steam right now, or the one I played last, plus my five most played games of the last two weeks:

```json
{
  "available": true,
  "isPlaying": true,
  "persona": "name",
  "profileUrl": "https://steamcommunity.com/id/...",
  "game": { "appId": 570, "name": "Dota 2", "image": "https://cdn.cloudflare.steamstatic.com/steam/apps/570/header.jpg", "url": "https://store.steampowered.com/app/570", "hoursTotal": 10, "lastPlayed": "2026-09-22T18:00:00.000Z" },
  "recent": [{ "appId": 570, "name": "Dota 2", "image": "...", "url": "...", "hours2w": 15, "hoursTotal": 10, "lastPlayed": "..." }]
}
```

`isPlaying` is `true` when Steam reports a game in progress, and `game` is then that game. Otherwise `game` is the most recently played one. A game that was added to Steam by hand has no store page, so its `appId`, `image` and `url` are `null`. On any error, or if the profile is private, it returns `{ "available": false }`. Responses are cached for 30-seconds.

It needs a Steam Web API key and my Steam ID (see step 6 under Setup), and my Steam profile's **Game details** must be set to **Public**, otherwise Steam hides the current game and the game list.

## Setup

### 1. Create a Spotify app

Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and note the **Client ID** and **Client Secret**. Add a redirect URI you control for the one-time authorization step.

### 2. Get a refresh token

Authorize your own Spotify account once using the [Authorization Code flow](https://developer.spotify.com/documentation/web-api/tutorials/code-flow) with these scopes:

- `user-read-currently-playing` for the live track
- `user-read-playback-state` for the current playback state
- `user-read-recently-played` for the last-played fallback and its `playedAt` time
- `user-top-read` for the top artists, tracks and albums (`/api/top`)

Exchange the returned code for tokens and save the **refresh token**.

### 3. Set environment variables

| Variable | Description |
| --- | --- |
| `SPOTIFY_CLIENT_ID` | Client ID from your Spotify app |
| `SPOTIFY_CLIENT_SECRET` | Client secret from your Spotify app |
| `SPOTIFY_REFRESH_TOKEN` | Refresh token from step 2 |

On Vercel, add these under **Project Settings → Environment Variables**, then redeploy so they take effect. For local development, copy `.env.example` to `.env` and fill in the values. `.env` is listed in `.gitignore` and must never be committed.

### 4. Deploy

Import the repo into Vercel, set the environment variables, and deploy. The endpoint will be available at `https://<your-project>.vercel.app/api/now-playing`.

### 5. Optional: Top lists from Spotify

If the refresh token from step 2 was made without `user-top-read` (for example, before top lists existed), Spotify answers 403 and `/api/top` returns `{ "available": false }`. If you already used all four scopes in step 2, skip this step. Otherwise make a new refresh token with the extra permission:

1. Open this address in a browser, with my client ID and the same redirect URI that is saved in the Spotify dashboard (URL-encoded):

```
https://accounts.spotify.com/authorize?response_type=code&client_id=YOUR_CLIENT_ID&scope=user-read-currently-playing%20user-read-playback-state%20user-read-recently-played%20user-top-read&redirect_uri=YOUR_REDIRECT_URI
```

2. Click Agree. The browser lands on the redirect URI with `?code=...` on the end. Copy everything after `code=`. It works once and expires within minutes.
3. Swap the code for tokens in a terminal (replace the three values, and keep the quotes):

```
curl -s -X POST https://accounts.spotify.com/api/token \
  -u "YOUR_CLIENT_ID:YOUR_CLIENT_SECRET" \
  -d grant_type=authorization_code \
  -d code="THE_CODE" \
  -d redirect_uri="YOUR_REDIRECT_URI"
```

4. Copy the `refresh_token` value from the answer into Vercel's `SPOTIFY_REFRESH_TOKEN`, replace the old one, and redeploy. The scopes listed above include the old ones, so now playing keeps working.
5. Deploy `api/top.js`, then open `/api/top`. It should show my lists.

### 6. Optional: Steam

1. Get a free API key at https://steamcommunity.com/dev/apikey.
2. Find my 64-bit Steam ID (a 17 digit number starting with `7656`), for example from my profile page with a site like steamid.io.
3. In Steam, go to Settings > Privacy and set **Game details** to **Public**.
4. Add these environment variables in Vercel:

| Variable | Description |
| --- | --- |
| `STEAM_API_KEY` | API key from step 1 |
| `STEAM_ID` | 64-bit Steam ID from step 2 |
| `STEAM_HIDE_APPIDS` | Optional. Comma-separated game IDs to leave out, such as `730,570` |

5. Keep the function at `api/steam.js` and redeploy.

## Security notes

- Credentials are read only from environment variables, never from source code.
- Spotify errors and missing configuration are logged server-side (in the Vercel logs). Callers only ever receive `{ "isPlaying": false }`, and unexpected errors return a generic 500 message, with no upstream error details.
- The preview endpoint needs no credentials, and it only returns audio addresses hosted by Apple (`audio-ssl.itunes.apple.com`, `*.mzstatic.com`) or Deezer (`*.dzcdn.net`).
- The Steam API key is read only from environment variables. The `steam` endpoint returns only `{ "available": false }` on failure, with no upstream error details, and games listed in `STEAM_HIDE_APPIDS` are never returned.
- CORS is currently open (`Access-Control-Allow-Origin: *`) because the data is public now-playing info. It can be restricted to a single origin if needed.

## Tech

JavaScript (Node.js), Spotify Web API, Steam Web API, Vercel serverless functions.