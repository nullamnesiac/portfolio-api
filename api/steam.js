// Returns what I'm playing on Steam right now, or the game I played last, plus my most played games of the last two weeks.
// Deploy as api/steam.js next to api/now-playing.js. Credentials stay on the server, like the Spotify ones.
//
// Environment variables (set in Vercel):
//   STEAM_API_KEY      free key from https://steamcommunity.com/dev/apikey
//   STEAM_ID           my 64-bit Steam ID (a long number that starts with 7656)
//   STEAM_HIDE_APPIDS  optional, comma-separated game IDs to leave out (for example "730,570")
//
// My Steam profile has to have "Game details" set to Public (Steam > Privacy Settings), otherwise Steam
// hides the current game and the game list from the API and this has nothing to show.
//
//   GET /api/steam
//
// Returns { available: false } on any error, or:
//   {
//     available: true,
//     isPlaying: true,
//     persona: "name",
//     profileUrl: "https://steamcommunity.com/id/...",
//     game: { appId, name, image, url, hoursTotal, lastPlayed },   // the game now, or the one played last (or null)
//     recent: [{ appId, name, image, url, hours2w, hoursTotal, lastPlayed }]   // up to 5, most played in the last two weeks
//   }

const API = 'https://api.steampowered.com';
const IMAGE_HOST = 'https://cdn.cloudflare.steamstatic.com';

// Steam games have a normal number as their ID. Games added to Steam by hand get a huge one and have no store page or art.
const isSteamApp = (id) => /^\d{1,9}$/.test(String(id));

const image = (appId) => `${IMAGE_HOST}/steam/apps/${appId}/header.jpg`;
const storeUrl = (appId) => `https://store.steampowered.com/app/${appId}`;
const hours = (minutes) => Math.round(((Number(minutes) || 0) / 60) * 10) / 10;
const iso = (unixSeconds) => (unixSeconds > 0 ? new Date(unixSeconds * 1000).toISOString() : null);

async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`Steam returned ${r.status}`);
  return r.json();
}

function shapeGame(g) {
  return {
    appId: g.appid,
    name: g.name,
    image: image(g.appid),
    url: storeUrl(g.appid),
    hoursTotal: hours(g.playtime_forever),
    lastPlayed: iso(g.rtime_last_played),
  };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');

  const key = process.env.STEAM_API_KEY;
  const steamId = process.env.STEAM_ID;
  if (!key || !/^\d{17}$/.test(steamId || '')) {
    console.error('Missing or invalid Steam environment variables', { hasKey: !!key, steamIdOk: /^\d{17}$/.test(steamId || '') });
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ available: false });
  }
  const hidden = new Set(String(process.env.STEAM_HIDE_APPIDS || '').split(',').map((s) => s.trim()).filter(Boolean));

  try {
    const q = new URLSearchParams({ key, steamids: steamId });
    const owned = new URLSearchParams({
      key,
      steamid: steamId,
      include_appinfo: '1',
      include_played_free_games: '1',
      format: 'json',
    });
    const [summaryData, ownedData] = await Promise.all([
      getJson(`${API}/ISteamUser/GetPlayerSummaries/v2/?${q}`),
      getJson(`${API}/IPlayerService/GetOwnedGames/v1/?${owned}`),
    ]);

    const player = ((summaryData.response || {}).players || [])[0];
    if (!player || player.communityvisibilitystate !== 3) {
      // a private profile shows nothing, so don't pretend there is something to show
      res.setHeader('Cache-Control', 's-maxage=300');
      return res.status(200).json({ available: false });
    }

    const games = ((ownedData.response || {}).games || []).filter((g) => g && !hidden.has(String(g.appid)));
    const byId = new Map(games.map((g) => [String(g.appid), g]));

    // The game I'm in right now (if it isn't one I've hidden)
    let game = null;
    let isPlaying = false;
    if (player.gameextrainfo && !hidden.has(String(player.gameid))) {
      isPlaying = true;
      const known = byId.get(String(player.gameid));
      game = known
        ? shapeGame(known)
        : isSteamApp(player.gameid)
          ? { appId: Number(player.gameid), name: player.gameextrainfo, image: image(player.gameid), url: storeUrl(player.gameid), hoursTotal: 0, lastPlayed: null }
          : { appId: null, name: player.gameextrainfo, image: null, url: null, hoursTotal: 0, lastPlayed: null };
    } else {
      // Not playing: the game I played most recently
      const last = games.filter((g) => g.rtime_last_played > 0).sort((a, b) => b.rtime_last_played - a.rtime_last_played)[0];
      game = last ? shapeGame(last) : null;
    }

    const recent = games
      .filter((g) => g.playtime_2weeks > 0)
      .sort((a, b) => b.playtime_2weeks - a.playtime_2weeks)
      .slice(0, 5)
      .map((g) => ({ ...shapeGame(g), hours2w: hours(g.playtime_2weeks) }));

    res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');
    return res.status(200).json({
      available: true,
      isPlaying,
      persona: player.personaname || '',
      profileUrl: typeof player.profileurl === 'string' && player.profileurl.startsWith('https://steamcommunity.com/') ? player.profileurl : '',
      game,
      recent,
    });
  } catch (error) {
    // Details go to the Vercel logs, callers only learn that it isn't available
    console.error('Steam lookup failed', error);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ available: false });
  }
}
