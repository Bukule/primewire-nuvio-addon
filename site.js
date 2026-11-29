const { load } = require('cheerio');

const site = (process.env.PRIMEWIRE_BASE || 'https://primewire.mov').replace(/\/+$/, '');
const userAgent = process.env.PRIMEWIRE_UA ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const pageSize = 30;
const genres = ['Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary', 'Drama',
  'Family', 'Fantasy', 'History', 'Horror', 'Mystery', 'Romance', 'Sci-Fi', 'Thriller', 'War', 'Western'];

const idPattern = /^pw:(\d{1,10})(?:-([a-z0-9-]{1,180}))?$/;
const imdbPattern = /^(tt\d{7,12})(?::(\d{1,4}):([1-9]\d{0,4}))?$/;

function parseId(id) {
  const match = idPattern.exec(String(id || ''));
  return match && { sId: match[1], slug: match[2] };
}

function parseImdb(id) {
  const match = imdbPattern.exec(String(id || ''));
  if (!match) return null;
  return match[3] ? { imdb: match[1], season: match[2], episode: match[3] } : { imdb: match[1] };
}

function absolute(value) {
  if (!value) return undefined;
  try {
    const url = new URL(value, site);
    return /^https:$/.test(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

async function request(path, { json = false, timeout = 9000, referer = site + '/movies' } = {}) {
  const response = await fetch(new URL(path, site), {
    headers: {
      'user-agent': userAgent,
      accept: json ? 'application/json, text/plain, */*' : 'text/html,application/xhtml+xml',
      'accept-language': 'en-US,en;q=0.9',
      referer
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeout)
  });
  if (!response.ok) {
    const error = new Error('PrimeWire ' + response.status + ' ' + path);
    error.status = response.status;
    throw error;
  }
  return json ? response.json() : response.text();
}

function yearOf(text) {
  return /\((\d{4})\)\s*$/.exec(String(text || '').trim())?.[1];
}

function catalogCard($, element) {
  const card = $(element);
  const link = card.find('a[href^="/movie/"]').first();
  const href = link.attr('href');
  if (!href) return null;
  const match = /^\/movie\/(\d{1,10})-([a-z0-9-]{1,180})\/?$/.exec(href);
  if (!match) return null;
  const heading = card.find('h2').first();
  const name = heading.find('.title-cutoff').first().text().trim() || link.attr('title')?.replace(/\s*\(\d{4}\)\s*$/, '').trim();
  if (!name) return null;
  const year = yearOf(heading.text()) || yearOf(link.attr('title'));
  const poster = absolute(card.find('img').first().attr('src'));
  const width = Number(/width:\s*([\d.]+)px/.exec(card.find('.current-rating').first().attr('style') || '')?.[1]) || 0;
  const rating = width > 0 ? (width / 20).toFixed(1) : undefined;
  return {
    id: 'pw:' + match[1] + '-' + match[2],
    type: 'movie',
    name,
    poster,
    releaseInfo: year,
    imdbRating: rating
  };
}

async function catalog({ skip = 0, genre = '', sort = '' } = {}) {
  const page = Math.floor(Math.max(0, skip) / pageSize) + 1;
  const query = new URLSearchParams({ type: 'movie', page: String(page) });
  if (genre) query.set('genre[]', genre);
  if (sort) query.set('sort', sort);
  const $ = load(await request('/filter?' + query));
  const found = new Map();
  $('.index_item').each((_, element) => {
    const meta = catalogCard($, element);
    if (meta && !found.has(meta.id)) found.set(meta.id, meta);
  });
  return [...found.values()].slice(skip % pageSize, (skip % pageSize) + pageSize);
}

const knownTitles = new Map();
const metaCache = new Map();

// A PrimeWire az IMDb mellett TMDB-azonosítóval is tud keresni; ehhez a Cinemeta
// meta végpontjából vesszük a moviedb_id mezőt (ez a TMDB numerikus azonosítója).
async function moviedbId(type, imdb) {
  const key = (type === 'series' ? 'series' : 'movie') + ':' + imdb;
  const cached = metaCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  const value = (async () => {
    try {
      const response = await fetch('https://v3-cinemeta.strem.io/meta/' + (type === 'series' ? 'series' : 'movie') +
        '/' + imdb + '.json', { signal: AbortSignal.timeout(6000) });
      if (!response.ok) return null;
      const { meta } = await response.json();
      return meta?.moviedb_id ? String(meta.moviedb_id) : null;
    } catch {
      return null;
    }
  })();
  metaCache.set(key, { value, expires: Date.now() + 60 * 60_000 });
  if (metaCache.size > 800) metaCache.delete(metaCache.keys().next().value);
  return value;
}

async function existsOnPrimewire(type, imdb) {
  const key = type + ':' + imdb;
  const cached = knownTitles.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  const value = (async () => {
    const path = type === 'series' ?
      '/api/v1/s?type=tv&imdb=' + encodeURIComponent(imdb) + '&season=1&episode=1' :
      '/api/v1/s?type=movie&imdb=' + encodeURIComponent(imdb);
    const direct = await request(path, { json: true, timeout: 6000 })
      .then(data => Boolean(data?.info?.title)).catch(() => false);
    if (direct) return true;
    const tmdb = await moviedbId(type, imdb);
    if (!tmdb) return false;
    const fallback = type === 'series' ?
      '/api/v1/s?type=tv&tmdb=' + encodeURIComponent(tmdb) + '&season=1&episode=1' :
      '/api/v1/s?type=movie&tmdb=' + encodeURIComponent(tmdb);
    return request(fallback, { json: true, timeout: 6000 })
      .then(data => Boolean(data?.info?.title)).catch(() => false);
  })();
  knownTitles.set(key, { value, expires: Date.now() + 30 * 60_000 });
  if (knownTitles.size > 500) knownTitles.delete(knownTitles.keys().next().value);
  return value;
}

async function search(query, type = 'movie') {
  const kind = type === 'series' ? 'series' : 'movie';
  const url = 'https://v3-cinemeta.strem.io/catalog/' + kind + '/top/search=' + encodeURIComponent(query) + '.json';
  const response = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!response.ok) throw new Error('Search service unavailable');
  const { metas = [] } = await response.json();
  const results = metas.filter(meta => /^tt\d+$/.test(meta.id)).slice(0, 20);
  const checks = await Promise.all(results.map(meta => existsOnPrimewire(kind, meta.id)));
  return results.filter((_, index) => checks[index]).map(meta => ({
    id: meta.id,
    type: kind,
    name: meta.name,
    poster: meta.poster,
    releaseInfo: meta.releaseInfo || meta.year,
    imdbRating: meta.imdbRating ? String(meta.imdbRating) : undefined
  }));
}

async function metadata(id) {
  const parsed = parseId(id);
  if (!parsed) return null;
  const path = parsed.slug ? '/movie/' + parsed.sId + '-' + parsed.slug : '/movie/' + parsed.sId;
  const html = await request(path);
  const $ = load(html);
  const info = (() => {
    try {
      return JSON.parse(/window\.show_info\s*=\s*(\{.*?\});?\s*<\/script>/s.exec(html)?.[1] || 'null');
    } catch {
      return null;
    }
  })();
  const title = $('h1.titles a').first().text().trim().replace(/\s*\(\d{4}\)\s*$/, '') ||
    $('meta[property="og:title"]').attr('content')?.trim();
  if (!title) return null;
  const description = $('meta[name="description"]').attr('content')?.trim() ||
    $('meta[property="og:description"]').attr('content')?.trim() || undefined;
  const poster = absolute($('meta[itemprop="image"]').first().attr('content')) ||
    absolute($('.show_thumb img').first().attr('src'));
  const background = absolute($('.show-thumb-mobile-background').first().attr('src'));
  const release = info?.release_date || undefined;
  const genresFound = [];
  $('.movie_info_genres a').each((_, element) => {
    const value = $(element).text().trim();
    if (value && !genresFound.includes(value)) genresFound.push(value);
  });
  const runtime = $('strong').filter((_, element) => /^Runtime:?$/.test($(element).text().trim()))
    .first().closest('tr').find('td').eq(1).text().trim() || undefined;
  return {
    id: 'pw:' + parsed.sId + (parsed.slug ? '-' + parsed.slug : ''),
    type: 'movie',
    name: title,
    poster,
    background,
    description,
    releaseInfo: release ? release.slice(0, 4) : undefined,
    released: release ? new Date(release).toISOString() : undefined,
    runtime,
    genres: genresFound.length ? genresFound : undefined,
    imdb_id: info?.imdb_id || undefined
  };
}

function pageUrl(id) {
  const parsed = parseId(id);
  if (!parsed) return undefined;
  return site + '/movie/' + parsed.sId + (parsed.slug ? '-' + parsed.slug : '');
}

async function servers({ imdb, tmdb, sId, season, episode }) {
  const query = new URLSearchParams();
  if (!imdb && !tmdb) {
    query.set('type', 'movie');
    query.set('s_id', sId);
  } else {
    query.set('type', season ? 'tv' : 'movie');
    if (imdb) query.set('imdb', imdb);
    else query.set('tmdb', tmdb);
    if (season) {
      query.set('season', season);
      query.set('episode', episode || '1');
    }
  }
  const data = await request('/api/v1/s?' + query, { json: true, timeout: 10_000 });
  const list = Array.isArray(data?.servers) ? data.servers : [];
  return {
    info: data?.info || null,
    servers: list.filter(server => server && typeof server.key === 'string' && server.key)
      .map(server => ({
        key: server.key,
        name: String(server.name || 'Server'),
        file: server.file_name ? String(server.file_name) : '',
        size: server.file_size ? String(server.file_size) : '',
        language: server.audio_language || ''
      }))
  };
}

const embedCache = new Map();
const embedTtl = 30 * 60_000;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// A /api/v1/l/ végpont párhuzamos kéréseknél 403-mal válaszol (a PrimeWire
// kérés-számlálója miatt), ezért rövid várakozással újrapróbáljuk. A sikeres
// válaszokat 30 percig tároljuk, hogy ismételt lejátszásnál ne kérdezzük újra.
async function embedFor(key, { attempts = 3, deadline = Infinity } = {}) {
  const cached = embedCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const left = deadline - Date.now();
    if (left < 1200) return null;
    try {
      const data = await request('/api/v1/l/?key=' + encodeURIComponent(key), {
        json: true, timeout: Math.max(1000, Math.min(7000, left)), referer: site + '/movies'
      });
      const link = typeof data?.link === 'string' && /^https:\/\//.test(data.link) ? data.link : null;
      if (!link) return null;
      embedCache.set(key, { value: link, expires: Date.now() + embedTtl });
      if (embedCache.size > 2000) embedCache.delete(embedCache.keys().next().value);
      return link;
    } catch (error) {
      const status = Number(error?.status) || 0;
      // Végleges hibáknál (nincs ilyen kulcs, tiltás) nincs értelme ismételni.
      if (status && status !== 403 && status !== 429 && status < 500) return null;
      if (attempt === attempts) return null;
      await sleep(200 * attempt + Math.floor(Math.random() * 150));
    }
  }
  return null;
}

module.exports = {
  site, userAgent, genres, parseId, parseImdb, catalog, search, metadata, pageUrl, servers,
  embedFor, moviedbId
};
