// Finds a 30 second preview clip for a song, so the portfolio can offer a play button.
// Deploy as api/preview.js next to api/now-playing.js. It needs no environment variables.
//
//   GET /api/preview?title=Haunted&artist=Laufey&explicit=1
//
// Spotify stopped giving preview clips to new apps, so this looks the song up in Apple's iTunes Search API first and
// Deezer's search API second (boo spotify), and only accepts a result whose artist and title match.
// "explicit=1" (Spotify's explicit flag) makes it prefer the explicit version of the song, so the clip matches the E badge.
//
// Returns { available: true, url, explicit, source } or { available: false }.

const norm = (s) =>
  String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// "Song - Visualizer", "Song (feat. X)" and "Song - Remastered" should all match "Song"
const cleanTitle = (t) =>
  String(t || '').replace(/\s*[(\[].*?[)\]]/g, '').replace(/\s+-\s+.*$/, '').trim();

// Spotify joins artists with ", ", so the first one is the main artist
const firstArtist = (a) => String(a || '').split(/,|&|\bfeat\.?\b|\bft\.?\b|\bx\b/i)[0].trim();

// Only pass on clip addresses that really are on Apple's or Deezer's audio servers
function safeAudio(u) {
  try {
    const url = new URL(u);
    const host = url.hostname;
    const ok =
      url.protocol === 'https:' &&
      (host === 'audio-ssl.itunes.apple.com' || host.endsWith('.mzstatic.com') || host.endsWith('.dzcdn.net'));
    return ok ? url.href : '';
  } catch (e) {
    return '';
  }
}

function matches(resultTitle, resultArtist, title, artist) {
  const wantTitle = norm(cleanTitle(title));
  const gotTitle = norm(cleanTitle(resultTitle));
  const wantArtist = norm(firstArtist(artist));
  const gotArtist = norm(resultArtist);
  if (!wantTitle || !gotTitle || !wantArtist) return false;
  const titleOk = gotTitle === wantTitle;
  const artistOk = gotArtist.includes(wantArtist) || wantArtist.includes(gotArtist);
  return titleOk && artistOk;
}

// Prefer the version whose explicit flag agrees with the one I asked for
function best(candidates, wantExplicit) {
  const same = candidates.find((c) => c.explicit === wantExplicit);
  return same || candidates[0] || null;
}

async function fromItunes(title, artist, wantExplicit) {
  const params = new URLSearchParams({
    term: `${cleanTitle(title)} ${firstArtist(artist)}`,
    entity: 'song',
    media: 'music',
    limit: '15',
  });
  const r = await fetch(`https://itunes.apple.com/search?${params}`);
  if (!r.ok) return null;
  const data = await r.json();
  const list = (data.results || [])
    .filter((x) => x && x.previewUrl && matches(x.trackName, x.artistName, title, artist))
    .map((x) => ({ url: safeAudio(x.previewUrl), explicit: x.trackExplicitness === 'explicit', source: 'Apple Music' }))
    .filter((x) => x.url);
  return best(list, wantExplicit);
}

async function fromDeezer(title, artist, wantExplicit) {
  const q = `artist:"${firstArtist(artist)}" track:"${cleanTitle(title)}"`;
  const r = await fetch(`https://api.deezer.com/search?${new URLSearchParams({ q, limit: '15' })}`);
  if (!r.ok) return null;
  const data = await r.json();
  const list = (data.data || [])
    .filter((x) => x && x.preview && matches(x.title, x.artist && x.artist.name, title, artist))
    .map((x) => ({ url: safeAudio(x.preview), explicit: x.explicit_lyrics === true, source: 'Deezer' }))
    .filter((x) => x.url);
  return best(list, wantExplicit);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');

  const q = req.query || {};
  const title = typeof q.title === 'string' ? q.title.slice(0, 200) : '';
  const artist = typeof q.artist === 'string' ? q.artist.slice(0, 200) : '';
  const wantExplicit = q.explicit === '1' || q.explicit === 'true';
  if (!title || !artist) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ available: false });
  }

  let failed = false;
  for (const lookup of [fromItunes, fromDeezer]) {
    try {
      const hit = await lookup(title, artist, wantExplicit);
      if (hit) {
        // A song's clip never changes, so it can be cached for a day
        res.setHeader('Cache-Control', 's-maxage=86400, stale-while-revalidate=604800');
        return res.status(200).json({ available: true, ...hit });
      }
    } catch (error) {
      failed = true;
      console.error(`Preview lookup failed (${lookup.name})`, error);
    }
  }

  // Nobody has a clip for it: cache that for a while, but don't cache a failure
  res.setHeader('Cache-Control', failed ? 'no-store' : 's-maxage=3600');
  return res.status(200).json({ available: false });
}