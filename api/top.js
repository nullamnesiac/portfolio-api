// Returns my top artists, tracks and albums straight from Spotify (no Last.fm, so no Pro subscription needed).
// Deploy as api/top.js next to api/now-playing.js. It uses the same three Spotify environment variables.
//
// The refresh token needs the "user-top-read" permission (see README, "Top lists from Spotify"), otherwise Spotify
// refuses and this returns { available: false }.
//
//   GET /api/top               (add ?range=short | medium | long, default short)
//
// short = about the last 4 weeks, medium = about 6 months, long = about the last year.
// Spotify only gives a ranking, not play counts. Top albums are worked out from my top 50 tracks.
//
// Returns { available: true, range, profileUrl, artists, tracks, albums } where each item is
// { name, artist?, url, image, explicit? }, or { available: false }.

const RANGES = { short: 'short_term', medium: 'medium_term', long: 'long_term' };
const SHOW = 10;

const safeUrl = (u) => (typeof u === 'string' && u.startsWith('https://open.spotify.com/') ? u : null);
const safeImage = (u) => (typeof u === 'string' && u.startsWith('https://i.scdn.co/') ? u : null);

// a mid-size picture is plenty for a 44px thumbnail
function pickImage(images) {
  const list = (Array.isArray(images) ? images : []).filter((i) => i && i.url);
  const small = list.find((i) => i.width && i.width <= 320) || list[list.length - 1] || list[0];
  return safeImage(small && small.url);
}

async function spotifyToken() {
  const id = process.env.SPOTIFY_CLIENT_ID;
  const secret = process.env.SPOTIFY_CLIENT_SECRET;
  const refresh = process.env.SPOTIFY_REFRESH_TOKEN;
  if (!id || !secret || !refresh) throw new Error('Missing Spotify environment variables');
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await r.json();
  if (!r.ok || !data.access_token) throw new Error(`Spotify token request failed (${r.status})`);
  return data.access_token;
}

async function top(token, type, range, limit) {
  const r = await fetch(`https://api.spotify.com/v1/me/top/${type}?time_range=${range}&limit=${limit}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8000),
  });
  // 403 usually means the refresh token was made without the user-top-read permission
  if (!r.ok) throw new Error(`Spotify top ${type} returned ${r.status}`);
  const data = await r.json();
  return Array.isArray(data.items) ? data.items.filter(Boolean) : [];
}

// An album's score is how high its songs rank in my top 50, so one favourite song or several lesser ones both count
function albumsFrom(tracks) {
  const byAlbum = new Map();
  tracks.forEach((t, i) => {
    const a = t.album;
    if (!a || !a.id) return;
    const entry = byAlbum.get(a.id) || { album: a, score: 0 };
    entry.score += tracks.length - i;
    byAlbum.set(a.id, entry);
  });
  return [...byAlbum.values()]
    .sort((x, y) => y.score - x.score)
    .slice(0, SHOW)
    .map(({ album }) => ({
      name: album.name,
      artist: (album.artists || []).map((x) => x.name).join(', '),
      url: safeUrl(album.external_urls && album.external_urls.spotify),
      image: pickImage(album.images),
    }));
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const key = Object.prototype.hasOwnProperty.call(RANGES, req.query && req.query.range) ? req.query.range : 'short';

  try {
    const token = await spotifyToken();
    const [artists, tracks] = await Promise.all([
      top(token, 'artists', RANGES[key], SHOW),
      top(token, 'tracks', RANGES[key], 50),
    ]);

    // rankings move slowly, so a long cache is fine
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=86400');
    return res.status(200).json({
      available: true,
      range: key,
      profileUrl: 'https://open.spotify.com/user/31ooq3ku2rpoedoa6sqhs7fu4wi4',
      artists: artists.slice(0, SHOW).map((a) => ({
        name: a.name,
        url: safeUrl(a.external_urls && a.external_urls.spotify),
        image: pickImage(a.images),
      })),
      tracks: tracks.slice(0, SHOW).map((t) => ({
        name: t.name,
        artist: (t.artists || []).map((x) => x.name).join(', '),
        url: safeUrl(t.external_urls && t.external_urls.spotify),
        image: pickImage(t.album && t.album.images),
        ...(t.explicit === true ? { explicit: true } : {}),
      })),
      albums: albumsFrom(tracks),
    });
  } catch (error) {
    // Details go to the Vercel logs, callers only learn that it isn't available
    console.error('Top lists failed', error);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ available: false });
  }
}
