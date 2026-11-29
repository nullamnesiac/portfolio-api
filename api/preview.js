// Finds a 30 second preview clip for a song, so the portfolio can offer a play button.
// Deploy as api/preview.js next to api/now-playing.js. It needs no environment variables.
//
//   GET /api/preview?title=Haunted&artist=Laufey&explicit=0
//
// Spotify stopped giving preview clips to new apps, so this looks the song up in Apple's iTunes Search API first and
// Deezer's search API second (both free and key-less), and only accepts a result whose artist and title match.
// It always prefers the explicit version of a song when one exists (the page warns before playing it). If the song is
// explicit on Spotify ("explicit=1") but only a clean clip exists anywhere, it still returns that clip with
// cleanOnly: true so the page can say so.
//
// Returns { available: true, url, explicit, cleanOnly, source, alternatives } or { available: false }.
// alternatives are other clips for the same song, so the page can try the next one if the first fails to play.

const norm = (s) =>
  String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// "Song - Visualizer", "Song (feat. X)" and "Song - Remastered" should all match "Song"
const cleanTitle = (t) =>
  String(t || '').replace(/\s*[(\[].*?[)\]]/g, '').replace(/\s+-\s+.*$/, '').trim();

// Spotify joins artists with ", ". Any one of them appearing in the result's artist is a match.
const artistList = (a) => String(a || '').split(/,|&|\bfeat\.?\b|\bft\.?\b|\bx\b/i).map((x) => x.trim()).filter(Boolean);
const firstArtist = (a) => artistList(a)[0] || '';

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
  const gotArtist = norm(resultArtist);
  if (!wantTitle || !gotTitle || !gotArtist) return false;
  // same title, or the same title plus extra words like "radio edit" or "feat. X" that weren't in brackets
  const titleOk =
    gotTitle === wantTitle ||
    (Math.min(gotTitle.length, wantTitle.length) >= 4 &&
      (gotTitle.startsWith(`${wantTitle} `) || wantTitle.startsWith(`${gotTitle} `)));
  const artistOk = artistList(artist).some((a) => {
    const want = norm(a);
    return want && (gotArtist.includes(want) || want.includes(gotArtist));
  });
  return titleOk && artistOk;
}

// The explicit version wins whenever there is one
const best = (candidates) => candidates.find((c) => c.explicit) || candidates[0] || null;

// Each lookup tries a few searches, from exact to broad, and stops at the first one that has a matching song.
// The last, broadest search lists the artist's own songs and picks the title out of them, which finds songs that
// the fuzzy title search buries (very short or very common titles).
async function itunesSearch(term, limit) {
  const params = new URLSearchParams({ term, entity: 'song', media: 'music', limit: String(limit) });
  const r = await fetch(`https://itunes.apple.com/search?${params}`);
  if (!r.ok) return [];
  const data = await r.json();
  return data.results || [];
}

async function fromItunes(title, artist, dbg) {
  const searches = [
    [`${cleanTitle(title)} ${firstArtist(artist)}`, 15],
    [`${title} ${firstArtist(artist)}`, 15],
    [firstArtist(artist), 50],
  ];
  for (const [term, limit] of searches) {
    const found = await itunesSearch(term, limit);
    const list = found
      .filter((x) => x && x.previewUrl && matches(x.trackName, x.artistName, title, artist))
      .map((x) => ({ url: safeAudio(x.previewUrl), explicit: x.trackExplicitness === 'explicit', source: 'Apple Music' }))
      .filter((x) => x.url);
    if (dbg) dbg.push({ source: 'Apple Music', search: term, results: found.length, matched: list.length, sample: found.slice(0, 5).map((x) => `${x.trackName} | ${x.artistName}`) });
    if (list.length) return list;
  }
  return [];
}

async function deezerSearch(q, limit) {
  const r = await fetch(`https://api.deezer.com/search?${new URLSearchParams({ q, limit: String(limit) })}`);
  if (!r.ok) return [];
  const data = await r.json();
  return data.data || [];
}

async function fromDeezer(title, artist, dbg) {
  const searches = [
    [`artist:"${firstArtist(artist)}" track:"${cleanTitle(title)}"`, 15],
    [`${cleanTitle(title)} ${firstArtist(artist)}`, 15],
    [`artist:"${firstArtist(artist)}"`, 50],
  ];
  for (const [q, limit] of searches) {
    const found = await deezerSearch(q, limit);
    const list = found
      .filter((x) => x && x.preview && matches(x.title, x.artist && x.artist.name, title, artist))
      .map((x) => ({ url: safeAudio(x.preview), explicit: x.explicit_lyrics === true, source: 'Deezer' }))
      .filter((x) => x.url);
    if (dbg) dbg.push({ source: 'Deezer', search: q, results: found.length, matched: list.length, sample: found.slice(0, 5).map((x) => `${x.title} | ${x.artist && x.artist.name}`) });
    if (list.length) return list;
  }
  return [];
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

  // ?debug=1 shows what each search found (public song data only), to work out why a song has no preview
  const dbg = q.debug === '1' ? [] : null;

  // Gather clips from Apple first, and ask Deezer too unless Apple already has an explicit one, then pick the best
  let failed = false;
  let candidates = [];
  for (const lookup of [fromItunes, fromDeezer]) {
    if (candidates.some((c) => c.explicit)) break;
    try {
      candidates = candidates.concat(await lookup(title, artist, dbg));
    } catch (error) {
      failed = true;
      console.error(`Preview lookup failed (${lookup.name})`, error);
    }
  }

  const hit = best(candidates);
  const alternatives = candidates
    .filter((c) => c !== hit && c.url !== (hit && hit.url))
    .sort((a, b) => Number(b.explicit) - Number(a.explicit))
    .slice(0, 3);
  if (dbg) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ available: !!hit, picked: hit ? { source: hit.source, explicit: hit.explicit } : null, searches: dbg });
  }
  if (hit) {
    // Apple's clip addresses are stable, so they can be cached for a day. Deezer's addresses carry a token that
    // expires, so anything that includes one is only cached briefly.
    const hasDeezer = [hit, ...alternatives].some((c) => c.source === 'Deezer');
    res.setHeader('Cache-Control', hasDeezer ? 's-maxage=900' : 's-maxage=86400, stale-while-revalidate=604800');
    return res.status(200).json({ available: true, ...hit, cleanOnly: wantExplicit && !hit.explicit, alternatives });
  }

  // Nobody has a clip for it: cache that for a while, but don't cache a failure
  res.setHeader('Cache-Control', failed ? 'no-store' : 's-maxage=3600');
  return res.status(200).json({ available: false });
}