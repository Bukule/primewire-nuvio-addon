const express = require('express');
const cors = require('cors');
const { version } = require('./package.json');
const site = require('./site');
const config = require('./config');
const { renderPage: renderConfigure } = require('./configure');
const { resolve: resolveMedia, configure: configurePlayer } = require('./player');
const { register, mount, originOf } = require('./relay');

const app = express();
const port = Number(process.env.PORT || 7001);
const types = ['movie', 'series'];
const catalogIds = {
  'primewire-movies': 'PrimeWire · Filmek',
  'primewire-new': 'PrimeWire · Új filmek',
  'primewire-search': 'PrimeWire · Keresés',
  'primewire-series-search': 'PrimeWire · Sorozatok keresése'
};
const catalogTypes = {
  'primewire-movies': 'movie',
  'primewire-new': 'movie',
  'primewire-search': 'movie',
  'primewire-series-search': 'series'
};
const cache = new Map();
const pending = new Map();

configurePlayer(config.get());

app.disable('x-powered-by');
app.use(cors());
app.use(express.urlencoded({ extended: false }));

const manifest = {
  id: 'hu.primewire.nuvio.full',
  version,
  name: 'PrimeWire (katalógus)',
  description: 'PrimeWire filmforrások: a PrimeWire-en talált filmek lejátszható linkjei a Nuvio/Stremio számára.',
  logo: 'https://primewire.mov/images/circle_logo.jpg',
  behaviorHints: { configurable: true },
  resources: [
    'catalog',
    { name: 'meta', types: ['movie'], idPrefixes: ['pw:'] },
    { name: 'stream', types, idPrefixes: ['pw:', 'tt'] }
  ],
  types,
  catalogs: [
    {
      type: 'movie',
      id: 'primewire-movies',
      name: catalogIds['primewire-movies'],
      extra: [{ name: 'skip', isRequired: false }, { name: 'genre', isRequired: false, options: site.genres }]
    },
    {
      type: 'movie',
      id: 'primewire-new',
      name: catalogIds['primewire-new'],
      extra: [{ name: 'skip', isRequired: false }]
    },
    {
      type: 'movie',
      id: 'primewire-search',
      name: catalogIds['primewire-search'],
      extra: [{ name: 'search', isRequired: true }]
    },
    {
      type: 'series',
      id: 'primewire-series-search',
      name: catalogIds['primewire-series-search'],
      extra: [{ name: 'search', isRequired: true }]
    }
  ],
  idPrefixes: ['pw:', 'tt']
};

// Csak forrásokat (film/sorozat linkeket) kiszolgáló változat: nincs katalógus
// és nincs meta. A Nuvio a megadott címhez hozzáfűzi a /manifest.json-t, ezért
// a /lite/manifest.json útvonalat használjuk hozzá.
const manifestLite = {
  id: 'hu.primewire.nuvio',
  version,
  name: 'PrimeWire',
  description: 'PrimeWire film- és sorozatlinkek a Nuvio/Stremio számára.',
  logo: manifest.logo,
  behaviorHints: { configurable: true },
  resources: [
    { name: 'stream', types, idPrefixes: ['pw:', 'tt'] }
  ],
  types,
  catalogs: [],
  idPrefixes: ['pw:', 'tt']
};

app.get('/manifest.json', (req, res) => {
  res.json(req.query.lite === '1' ? manifestLite : manifest);
});
app.get('/lite/manifest.json', (_req, res) => res.json(manifestLite));

// Közvetlen linkként is elérhető marad.
app.get('/manifest-lite.json', (_req, res) => res.json(manifestLite));
app.get('/api/health', (_req, res) => res.json({ ok: true, version }));

function manifestUrl(req) {
  return originOf(req).replace(/\/+$/, '') + '/manifest.json';
}

function applySettings() {
  configurePlayer(config.get());
  cache.clear();
}

function configurePage(req, res) {
  const lite = String(req.path || '').startsWith('/lite');
  const fullUrl = manifestUrl(req);
  const liteUrl = fullUrl.replace(/\/manifest\.json$/, '/lite/manifest.json');
  res.type('html').send(renderConfigure({
    settings: config.get(),
    version,
    manifestUrl: lite ? liteUrl : fullUrl,
    liteManifestUrl: liteUrl,
    presets: config.presets,
    saved: req.query.saved === '1',
    reset: req.query.reset === '1'
  }));
}

app.get('/configure', configurePage);
// A Nuvio a /lite/manifest.json alapján a /lite/configure címet nyitja a
// fogaskerékre; ugyanazt az oldalt szolgáljuk ki.
app.get('/lite/configure', configurePage);

app.post('/configure', (req, res) => {
  const preset = String(req.body.preset || '');
  if (preset && config.applyPreset(preset)) {
    applySettings();
    return res.redirect('/configure?saved=1');
  }
  const budgetSeconds = Number(req.body.budgetSeconds);
  const timeoutSeconds = Number(req.body.timeoutSeconds);
  const cacheMinutes = Number(req.body.cacheMinutes);
  config.update({
    perHost: req.body.perHost,
    limit: req.body.limit,
    budgetMs: Number.isFinite(budgetSeconds) ? Math.round(budgetSeconds * 1000) : undefined,
    timeoutMs: Number.isFinite(timeoutSeconds) ? Math.round(timeoutSeconds * 1000) : undefined,
    concurrency: req.body.concurrency,
    minDuration: req.body.minDuration,
    targetStreams: req.body.targetStreams,
    perResolution: req.body.perResolution,
    verifySegments: Boolean(req.body.verifySegments),
    streamCacheMs: Number.isFinite(cacheMinutes) ? Math.round(cacheMinutes * 60_000) : undefined
  });
  applySettings();
  res.redirect('/configure?saved=1');
});

app.post('/configure/reset', (_req, res) => {
  config.reset();
  applySettings();
  res.redirect('/configure?saved=1&reset=1');
});

app.get('/api/config', (_req, res) => res.json(config.get()));

function extraParams(raw) {
  const params = new URLSearchParams();
  if (raw) for (const part of raw.split('&')) {
    const index = part.indexOf('=');
    if (index > 0) params.set(part.slice(0, index), part.slice(index + 1));
  }
  return params;
}

app.get(['/catalog/:type/:id.json', '/catalog/:type/:id/:extra.json'], async (req, res) => {
  const { type, id } = req.params;
  res.set('cache-control', 'max-age=120');
  if (!catalogIds[id] || catalogTypes[id] !== type) return res.json({ metas: [] });
  const params = extraParams(req.params.extra);
  const search = String(params.get('search') || req.query.search || '').trim().slice(0, 120);
  const skip = Math.max(0, Number(params.get('skip') || req.query.skip) || 0);
  const genre = String(params.get('genre') || req.query.genre || '').trim();
  try {
    if (id === 'primewire-search' || id === 'primewire-series-search') {
      if (!search) return res.json({ metas: [] });
      return res.json({ metas: await site.search(search, type) });
    }
    const metas = await site.catalog({
      skip: Math.trunc(skip),
      genre: site.genres.includes(genre) ? genre : '',
      sort: id === 'primewire-new' ? 'Just Added' : ''
    });
    res.json({ metas });
  } catch {
    res.json({ metas: [] });
  }
});

app.get('/meta/:type/:id.json', async (req, res) => {
  const { type, id } = req.params;
  res.set('cache-control', 'max-age=600');
  if (type !== 'movie' || !site.parseId(id)) return res.json({ meta: null });
  try {
    res.json({ meta: await site.metadata(id) });
  } catch {
    res.json({ meta: null });
  }
});

const qualityRank = { '2160P': 4, '4K': 4, '1080P': 3, '720P': 2, '480P': 1, '360P': 0 };

function qualityOf(name) {
  const match = /(?:^|[^0-9])(2160p|1080p|720p|480p|360p|4k)/i.exec(name || '');
  return match ? match[1].toUpperCase() : '';
}

function rankOf(link) {
  return qualityRank[qualityOf(link.file)] ?? -1;
}

// A felbontás-csoportosításhoz a link nevében lévő minőségjelzést használjuk
// (pl. 1080p / 720p / 480p / 360p). A 4K-t 2160-ként kezeljük.
function bucketFromQuality(quality) {
  const value = String(quality || '').toUpperCase();
  if (!value) return 'unknown';
  if (value === '4K' || value === '2160P') return '2160';
  return value.replace(/P$/, '');
}

function bucketFromHeight(height) {
  const value = Number(height) || 0;
  if (value <= 0) return '';
  if (value >= 2160) return '2160';
  if (value >= 1440) return '1440';
  if (value >= 1080) return '1080';
  if (value >= 720) return '720';
  if (value >= 480) return '480';
  if (value >= 360) return '360';
  return String(Math.round(value));
}

function predictedBucket(link) {
  return bucketFromQuality(qualityOf(link?.file) || qualityOf(link?.embed));
}

function resolutionBucket(link, media) {
  return bucketFromHeight(media?.height) || predictedBucket(link);
}

function rankFromHeight(height) {
  const value = Number(height) || 0;
  if (value <= 0) return null;
  if (value >= 2160) return 4;
  if (value >= 1080) return 3;
  if (value >= 720) return 2;
  if (value >= 480) return 1;
  return 0;
}

function rankOfMedia(link, media) {
  return rankFromHeight(media?.height) ?? rankOf(link);
}

function durationText(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.round((total % 3600) / 60);
  return hours ? hours + 'h ' + minutes + 'm' : minutes + 'm';
}

function describe(link, media) {
  const quality = qualityOf(link.file) || qualityOf(link.embed) ||
    (Number(media.height) > 0 ? media.height + 'P' : '');
  const lines = [quality || (media.format === 'hls' ? 'HLS' : 'MP4')];
  if (link.file) lines.push(link.file);
  if (link.size) lines.push(link.size);
  const duration = durationText(media.duration);
  if (duration) lines.push(duration);
  return lines.join('\n');
}

function score(link, media) {
  return (rankOfMedia(link, media) + 1) * 10 + (media.format === 'mp4' ? 1 : 0);
}

// A PrimeWire a szerverlistát szolgáltatók szerint adja, de a lassan vagy
// egyáltalán nem feloldható beágyazók (Dood, Mixdrop, Vidmoly, …) gyakran az
// élen vannak. A gyorsan feloldhatókat előre vesszük, azon belül a jobb
// felbontásút, hogy a korlátozott időkeretből a legtöbb működő link kerüljön ki.
// A Filemoon 2026 végétől a „Byse Frontend” miatt 17–28 s is lehet, ezért már
// nem az első helyen szerepel.
const fastHosts = ['luluvdoo', 'streamwish', 'voe', 'streamtape', 'vidara',
  'savefiles', 'filemoon', 'vinovo', 'streamplay', 'vidmoly'];

function hostRank(name) {
  const index = fastHosts.indexOf(String(name || '').trim().toLowerCase());
  return index === -1 ? fastHosts.length : index;
}

function orderLinks(links) {
  return links
    .map((link, index) => ({ link, index }))
    .sort((a, b) =>
      hostRank(a.link.name) - hostRank(b.link.name) ||
      rankOf(b.link) - rankOf(a.link) ||
      a.index - b.index)
    .map(entry => entry.link);
}

// Egyszerű gyártó–fogyasztó sor: a termelő sorban kéri le az embed-címeket, a
// feldolgozók azonnal fel is oldják őket, így a két szakasz ideje átfed.
function createQueue() {
  const items = [];
  const waiters = [];
  let closed = false;
  return {
    sent: 0,
    push(item) {
      items.push(item);
      this.sent++;
      const waiter = waiters.shift();
      if (waiter) waiter();
    },
    close() {
      closed = true;
      while (waiters.length) waiters.shift()();
    },
    async shift() {
      while (!items.length) {
        if (closed) return null;
        await new Promise(resolve => waiters.push(resolve));
      }
      return items.shift();
    }
  };
}

// A szerverlistát sorban kérdezi le (a PrimeWire a párhuzamos kéréseket 403-mal
// utasítja el), a linkeket viszont már közben, párhuzamosan oldja fel. A
// határidő után nem kezd új linkbe, így a válaszidő korlátozott marad.
// target > 0 esetén ennyi egyedi, működő forrás után azonnal visszatér, nem
// várja meg a lassú hosztokat. perResolution > 0 esetén a cél nem a teljes
// darabszám, hanem hogy minden előforduló felbontásból ennyi forrás legyen.
async function resolveStreams(servers, { deadline, limit, concurrency, perHost, target, perResolution = 0 }) {
  const perRes = Math.max(0, Number(perResolution) || 0);
  const quotaEnabled = perRes > 0;
  const queue = createQueue();
  const results = [];
  const links = [];
  const seenEmbed = new Set();
  const seenFile = new Set();
  const seenMedia = new Set();
  const keptByHost = new Map();
  const bucketCounts = new Map();
  const expectedBuckets = new Set();
  if (quotaEnabled) {
    for (const server of servers) {
      const bucket = predictedBucket(server);
      if (bucket !== 'unknown') expectedBuckets.add(bucket);
    }
  }
  let finished = false;
  let signal;
  const finishedPromise = new Promise(resolve => { signal = resolve; });
  const stop = () => {
    if (finished) return;
    finished = true;
    try { queue.close(); } catch { /* ignore */ }
    signal();
  };
  const quotaDone = () => {
    if (!quotaEnabled || expectedBuckets.size === 0) return false;
    for (const bucket of expectedBuckets) {
      if ((bucketCounts.get(bucket) || 0) < perRes) return false;
    }
    return true;
  };

  const producer = (async () => {
    for (const server of orderLinks(servers)) {
      if (finished) break;
      if (queue.sent >= limit) break;
      if (Date.now() >= deadline - 1500) break;
      const host = server.name.toLowerCase();
      if ((keptByHost.get(host) || 0) >= perHost) continue;
      const predicted = predictedBucket(server);
      if (quotaEnabled && predicted !== 'unknown' &&
          (bucketCounts.get(predicted) || 0) >= perRes) continue;
      const embed = await site.embedFor(server.key, { deadline }).catch(() => null);
      if (!embed || finished) continue;
      const embedKey = embed.replace(/\/+$/, '').toLowerCase();
      if (seenEmbed.has(embedKey)) continue;
      const link = { ...server, embed };
      const linkBucket = predictedBucket(link);
      if (quotaEnabled && linkBucket !== 'unknown' &&
          (bucketCounts.get(linkBucket) || 0) >= perRes) continue;
      const fileKey = link.file ? link.name.toLowerCase() + '|' + link.file.toLowerCase() : '';
      if (fileKey && seenFile.has(fileKey)) continue;
      seenEmbed.add(embedKey);
      if (fileKey) seenFile.add(fileKey);
      links.push(link);
      queue.push(link);
    }
    queue.close();
  })();

  const worker = async () => {
    while (!finished) {
      const link = await queue.shift();
      if (!link || finished) return;
      // Ha ebből a szolgáltatóból már van elég feloldott forrás (a lista
      // felbontás szerint rendezett, tehát a legjobbat próbáltuk előbb),
      // a további tükröket már nem érdemes feloldani.
      const host = link.name.toLowerCase();
      if ((keptByHost.get(host) || 0) >= perHost) continue;
      const left = deadline - Date.now();
      if (left < 2500) return;
      const started = Date.now();
      const budgetMs = Number.isFinite(left) ? Math.min(left, 30_000) : undefined;
      const media = await resolveMedia(link.embed, budgetMs ? { budgetMs } : undefined)
        .catch(() => null);
      console.info('PrimeWire link', link.name, media ? 'OK' : '-', Date.now() - started + 'ms');
      if (media && !finished && !seenMedia.has(media.url)) {
        seenMedia.add(media.url);
        results.push({ link, media });
        keptByHost.set(host, (keptByHost.get(host) || 0) + 1);
        if (quotaEnabled) {
          const bucket = resolutionBucket(link, media);
          bucketCounts.set(bucket, (bucketCounts.get(bucket) || 0) + 1);
          if (quotaDone()) stop();
        } else if (target > 0 && results.length >= target) {
          stop();
        }
      }
    }
  };

  await Promise.race([
    Promise.all([producer, ...Array.from({ length: concurrency }, worker)]),
    finishedPromise
  ]);
  return { resolved: results.slice(), links: links.slice() };
}

// A PrimeWire IMDb-azonosítóra nem minden címet talál meg (a saját adatbázisában
// néha csak TMDB-kulcs szerepel), ezért ha nincs találat, TMDB-azonosítóval is próbáljuk.
async function withTmdb(params, kind) {
  const tmdb = await site.moviedbId(kind, params.imdb).catch(() => null);
  if (!tmdb) return null;
  console.info('PrimeWire TMDB próba', kind, params.imdb, '->', tmdb);
  const alt = await site.servers({ ...params, imdb: undefined, tmdb }).catch(() => null);
  return alt && alt.servers.length ? alt : null;
}

async function lookupServers(params) {
  if (params.sId) return site.servers(params);
  const kind = params.season ? 'series' : 'movie';
  try {
    const first = await site.servers(params);
    if (first.servers.length) return first;
    return (await withTmdb(params, kind)) || first;
  } catch (error) {
    const fallback = await withTmdb(params, kind);
    if (!fallback) throw error;
    return fallback;
  }
}

async function findStreams(req, type, id) {
  let params;
  let pageUrl;
  if (id.startsWith('pw:')) {
    const parsed = site.parseId(id);
    if (!parsed) return [];
    params = { sId: parsed.sId };
    pageUrl = site.pageUrl(id) || site.site;
  } else {
    const parsed = site.parseImdb(id);
    if (!parsed) return [];
    if (type === 'series' && !parsed.season) return [];
    params = { imdb: parsed.imdb, season: parsed.season, episode: parsed.episode };
    pageUrl = site.site;
  }
  const started = Date.now();
  const settings = config.get();
  const deadline = settings.budgetMs > 0 ? started + settings.budgetMs : Infinity;
  const { servers } = await lookupServers(params);
  if (!servers.length) {
    console.info('PrimeWire', type, id, 'nincs forrás a PrimeWire-en');
    return [{
      name: 'PrimeWire',
      title: type === 'series' ?
        'Ebben az epizódban nincs forrás a PrimeWire-en – próbálj másik epizódot' :
        'A PrimeWire-en nincs elérhető forrás ehhez a filmhez',
      externalUrl: pageUrl
    }];
  }

  const perResolution = Math.max(0, Number(settings.perResolution) || 0);
  const { resolved, links } = await resolveStreams(servers, {
    deadline, limit: settings.limit, concurrency: settings.concurrency,
    perHost: settings.perHost,
    target: perResolution > 0 ? 0 : settings.targetStreams,
    perResolution
  });
  resolved.sort((a, b) => score(b.link, b.media) - score(a.link, a.media));
  // Versenyhelyzet miatt előfordulhat, hogy egy hosztról több link is
  // feloldódik egyszerre; a listára szolgáltatónként csak a legjobbak kerülnek,
  // de ugyanaz a média csak egyszer jelenik meg. Felbontásonkénti limit esetén
  // felbontásonként is legfeljebb ennyi marad.
  const hostCount = new Map();
  const resolutionCount = new Map();
  const seenMedia = new Set();
  const picked = resolved.filter(({ link, media }) => {
    if (seenMedia.has(media.url)) return false;
    const bucket = resolutionBucket(link, media);
    if (perResolution > 0 && (resolutionCount.get(bucket) || 0) >= perResolution) return false;
    const host = link.name.toLowerCase();
    const count = hostCount.get(host) || 0;
    if (count >= settings.perHost) return false;
    seenMedia.add(media.url);
    hostCount.set(host, count + 1);
    if (perResolution > 0) resolutionCount.set(bucket, (resolutionCount.get(bucket) || 0) + 1);
    return true;
  });
  console.info('PrimeWire', type, id, servers.length + ' szerver →', links.length + ' link,',
    resolved.length + ' feloldva,', picked.length + ' megjelenítve,',
    Math.round((Date.now() - started) / 1000) + 's');
  const mirrorCount = new Map();
  const streams = picked.map(({ link, media }) => {
    const count = (mirrorCount.get(link.name) || 0) + 1;
    mirrorCount.set(link.name, count);
    return {
      name: 'PrimeWire · ' + link.name + (count > 1 ? ' ' + count : ''),
      title: describe(link, media),
      url: register(req, media, () => resolveMedia(link.embed))
    };
  });

  if (!streams.length) {
    for (const link of links.slice(0, 3)) {
      streams.push({
        name: 'PrimeWire · ' + link.name,
        title: 'Megnyitás böngészőben' + (link.file ? '\n' + link.file : ''),
        externalUrl: link.embed
      });
    }
  }
  return streams;
}

// A gyorsítótár a relay-utakat a kérés hosztjával együtt tárolja; a válaszban
// mindig az aktuális kérés hosztjára írjuk át őket, különben a localhoston
// generált címek kerülhetnek a LAN-on kérő Nuvio elé.
function localizeStreams(streams, req) {
  const origin = originOf(req);
  let root = origin;
  try { root = new URL(origin).origin; } catch { /* marad a nyers érték */ }
  return streams.map(stream => {
    if (!stream.url) return stream;
    try {
      const url = new URL(stream.url);
      return { ...stream, url: root + url.pathname + url.search };
    } catch {
      return stream;
    }
  });
}

async function streamEndpoint(req, res) {
  const { type, id } = req.params;
  res.set('cache-control', 'no-store');
  if (!types.includes(type)) return res.json({ streams: [] });
  const key = type + ':' + id;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) {
    return res.json({ streams: localizeStreams(cached.streams, req) });
  }
  try {
    if (!pending.has(key)) {
      pending.set(key, findStreams(req, type, id).finally(() => pending.delete(key)));
    }
    const streams = await pending.get(key);
    const settings = config.get();
    if (settings.streamCacheMs > 0 && streams.length) {
      cache.set(key, { streams, expires: Date.now() + settings.streamCacheMs });
    }
    res.json({ streams: localizeStreams(streams, req) });
  } catch {
    res.json({ streams: [] });
  }
}

app.get('/stream/:type/:id.json', streamEndpoint);
// A /lite/manifest.json-t használó Nuvio a /lite alapú forrás-URL-t épít, ezért
// ugyanezt a végpontot ott is kiszolgáljuk.
app.get('/lite/stream/:type/:id.json', streamEndpoint);

app.get('/', (req, res) => {
  const origin = process.env.ADDON_URL || (req.protocol + '://' + req.headers.host);
  const base = origin.replace(/\/+$/, '');
  const lite = base + '/lite/manifest.json';
  const url = base + '/manifest.json';
  res.type('html').send(`<!doctype html><html lang="hu"><meta charset="utf-8">
<title>PrimeWire Nuvio kiegészítő</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:720px;margin:6vh auto;padding:0 20px;color:#1c1c1e}
code{background:#f2f2f7;padding:3px 6px;border-radius:6px}a{color:#0a84ff}</style>
<h1>PrimeWire – Nuvio kiegészítő</h1>
<p>Add hozzá a Nuvio (vagy Stremio) kiegészítőihez ezt a címet:</p>
<p><code>${lite}</code></p>
<p>A fogaskerék a beállításokat nyitja. Teljes, katalógusos változat: <code>${url}</code></p>
<p><a href="/configure">Beállítások</a> · Állapot: <a href="/api/health">/api/health</a></p></html>`);
});

mount(app);

setInterval(() => {
  for (const [key, entry] of cache) if (entry.expires < Date.now()) cache.delete(key);
}, 60_000).unref();

app.listen(port, '0.0.0.0', () => {
  console.info('PrimeWire addon listening on ' + port);
  if (process.env.WARM_BROWSER !== '0') {
    require('./player').getBrowser().catch(error => {
      console.warn('Chromium indítás sikertelen:', error.message);
    });
  }
});
