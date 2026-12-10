const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const lifetime = Number(process.env.RELAY_LIFETIME_MS || 4 * 60 * 60_000);
const playlistCacheMs = 30_000;

const roots = new Map();
const assets = new Map();

function hash(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 28);
}

function originOf(req) {
  if (process.env.ADDON_URL) return process.env.ADDON_URL.replace(/\/+$/, '');
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  return proto + '://' + (req.headers['x-forwarded-host'] || req.headers.host);
}

function headersFor(source) {
  const headers = { 'accept-encoding': 'identity' };
  for (const [name, value] of Object.entries(source.headers || {})) {
    if (!value) continue;
    const lower = name.toLowerCase();
    if (['accept-encoding', 'host', 'range', 'connection', 'content-length', 'transfer-encoding'].includes(lower)) continue;
    headers[lower] = value;
  }
  if (!headers.referer && source.referer) headers.referer = source.referer;
  if (!headers['user-agent']) headers['user-agent'] = process.env.PRIMEWIRE_UA ||
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  return headers;
}

function looksLikeHtml(response) {
  return /text\/html/i.test(response.headers.get('content-type') || '');
}

function looksLikeImage(response) {
  return /^image\//i.test(response.headers.get('content-type') || '');
}

function assetUrl(rawUrl, parent, ext, source) {
  let url;
  try {
    url = new URL(rawUrl, parent);
  } catch {
    return rawUrl;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return rawUrl;
  const id = hash(url.href + JSON.stringify(source.headers || {})) + ext;
  const existing = assets.get(id);
  if (existing) existing.expires = Date.now() + lifetime;
  else assets.set(id, { source: { url: url.href, headers: source.headers || {} }, expires: Date.now() + lifetime });
  return '/asset/' + id;
}

function rewritePlaylist(text, parent, source) {
  let variant = false;
  let fragmented = false;
  let previous;
  const sequential = !/#EXT-X-(?:BYTERANGE|KEY):/.test(text);
  return text.split(/\r?\n/).map(line => {
    const value = line.trim();
    if (!value) return line;
    if (!value.startsWith('#')) {
      const ext = variant ? '.m3u8' : fragmented ? '.m4s' : '.ts';
      variant = false;
      const path = assetUrl(value, parent, ext, source);
      if (sequential && ext === '.ts') {
        const current = path.split('/').at(-1);
        const entry = assets.get(current);
        if (entry) {
          entry.bufferable = true;
          if (previous && previous !== current) {
            const prior = assets.get(previous);
            if (prior) prior.next = current;
          }
        }
        previous = current;
      }
      return path;
    }
    if (value.startsWith('#EXT-X-STREAM-INF:')) variant = true;
    if (value.startsWith('#EXT-X-MAP:')) fragmented = true;
    const ext = /^#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF):/.test(value) ? '.m3u8' :
      value.startsWith('#EXT-X-MAP:') ? '.mp4' : '.bin';
    return value.replace(/URI="([^"]+)"/g, (match, uri) => 'URI="' + assetUrl(uri, parent, ext, source) + '"');
  }).join('\n');
}

function register(req, media, refresh) {
  const id = hash([media.url, media.format, JSON.stringify(media.headers || {})].join('\n'));
  roots.set(id, {
    source: { url: media.url, headers: media.headers || {} },
    playlist: media.playlist ? { text: media.playlist, expires: Date.now() + playlistCacheMs } : null,
    format: media.format,
    refresh,
    expires: Date.now() + lifetime
  });
  return originOf(req) + '/media/' + id + (media.format === 'hls' ? '.m3u8' : '.mp4');
}

async function fetchRemote(url, headers, { range } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(process.env.RELAY_FETCH_TIMEOUT_MS || 20_000));
  try {
    return await fetch(url, {
      headers: range ? { ...headers, range } : headers,
      redirect: 'follow',
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

async function sendPlaylist(res, entry, text, parent) {
  res.set('cache-control', 'no-store');
  return res.type('application/vnd.apple.mpegurl').send(rewritePlaylist(text, parent, entry.source));
}

async function refreshEntry(entry) {
  if (!entry.refresh) return false;
  const media = await entry.refresh().catch(() => null);
  if (!media) return false;
  entry.source = { url: media.url, headers: media.headers || {} };
  entry.format = media.format;
  if (media.playlist) entry.playlist = { text: media.playlist, expires: Date.now() + playlistCacheMs };
  entry.expires = Date.now() + lifetime;
  return true;
}

async function serveMedia(req, res) {
  const id = req.params.key;
  const entry = roots.get(id);
  if (!entry) return res.status(404).json({ error: 'stream expired' });
  // Lejárt bejegyzésnél előbb frissítünk (újra feloldjuk a forrást); ha az nem megy,
  // a forrás-URL-t még megpróbáljuk, és csak a forrás hibája esetén adunk hibát.
  if (entry.expires < Date.now()) {
    await refreshEntry(entry).catch(() => false);
  }
  const playlist = req.params.ext === 'm3u8' || entry.format === 'hls';
  // MP4-nél akkor is range-kérést küldünk, ha a kliens nem tett: így a nagy
  // fájloknál a CDN azonnal streamel, nem kell a teljes fájlt megnyitni.
  const upstreamRange = playlist ? undefined : (req.headers.range || 'bytes=0-');
  try {
    if (playlist && entry.playlist?.expires > Date.now()) {
      return sendPlaylist(res, entry, entry.playlist.text, entry.source.url);
    }
    let remote = await fetchRemote(entry.source.url, headersFor(entry.source),
      { range: upstreamRange });
    const retryable = response =>
      [401, 403, 404, 410].includes(response.status) ||
      (!playlist && (looksLikeHtml(response) || looksLikeImage(response)));
    if (retryable(remote)) {
      await remote.body?.cancel();
      if (!(await refreshEntry(entry))) return res.status(502).end();
      remote = await fetchRemote(entry.source.url, headersFor(entry.source),
        { range: upstreamRange });
    }
    if (!remote.ok || (!playlist && (looksLikeHtml(remote) || looksLikeImage(remote)))) {
      console.warn('relay', remote.status, new URL(entry.source.url).hostname, entry.source.url.slice(0, 90));
      await remote.body?.cancel();
      return res.status(502).end();
    }
    entry.expires = Date.now() + lifetime;
    if (playlist) {
      const text = (await remote.text()).trimStart();
      if (!text.startsWith('#EXTM3U')) return res.status(502).end();
      entry.playlist = { text, expires: Date.now() + playlistCacheMs };
      return sendPlaylist(res, entry, text, remote.url || entry.source.url);
    }
    res.status(remote.status);
    for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const value = remote.headers.get(name);
      if (value) res.set(name, value);
    }
    res.set('cache-control', 'no-store');
    if (req.method === 'HEAD') {
      await remote.body?.cancel();
      return res.end();
    }
    await pipeline(Readable.fromWeb(remote.body), res);
  } catch (error) {
    console.warn('relay error', error.message, req.originalUrl);
    if (!res.headersSent) res.status(502).end();
  }
}

async function serveAsset(req, res) {
  const key = req.params.key;
  const entry = assets.get(key);
  if (!entry) return res.status(404).end();
  // Lejárt szegmens-bejegyzést is megpróbálunk kiszolgálni: a forrás-URL gyakran
  // még él, és a hosszú filmeknél így nem áll meg a lejátszás ~45 perc után.
  if (entry.expires < Date.now()) entry.expires = Date.now() + lifetime;
  const isPlaylist = key.endsWith('.m3u8');
  try {
    if (isPlaylist && entry.playlist?.expires > Date.now()) {
      return sendPlaylist(res, entry, entry.playlist.text, entry.source.url);
    }
    const remote = await fetchRemote(entry.source.url, headersFor(entry.source),
      { range: isPlaylist ? undefined : req.headers.range });
    if (!remote.ok) {
      console.warn('relay asset', remote.status, new URL(entry.source.url).hostname, entry.source.url.slice(0, 90));
      await remote.body?.cancel();
      return res.status(remote.status === 416 ? 416 : 502).end();
    }
    if (!isPlaylist && (looksLikeHtml(remote) || looksLikeImage(remote))) {
      console.warn('relay asset bad type', new URL(entry.source.url).hostname, entry.source.url.slice(0, 90));
      await remote.body?.cancel();
      return res.status(502).end();
    }
    entry.expires = Date.now() + lifetime;
    if (isPlaylist) {
      const text = (await remote.text()).trimStart();
      if (!text.startsWith('#EXTM3U')) return res.status(502).end();
      entry.playlist = { text, expires: Date.now() + playlistCacheMs };
      return sendPlaylist(res, entry, text, remote.url || entry.source.url);
    }
    res.status(remote.status);
    for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const value = remote.headers.get(name);
      if (value) res.set(name, value);
    }
    res.set('cache-control', 'public, max-age=3600');
    if (req.method === 'HEAD') {
      await remote.body?.cancel();
      return res.end();
    }
    await pipeline(Readable.fromWeb(remote.body), res);
  } catch (error) {
    console.warn('relay error', error.message, req.originalUrl);
    if (!res.headersSent) res.status(502).end();
  }
}

function mount(app) {
  app.get('/media/:key.:ext', serveMedia);
  app.head('/media/:key.:ext', serveMedia);
  app.get('/asset/:key', serveAsset);
  app.head('/asset/:key', serveAsset);
  setInterval(() => {
    const now = Date.now();
    for (const [id, entry] of roots) if (entry.expires < now) roots.delete(id);
    for (const [id, entry] of assets) if (entry.expires < now) assets.delete(id);
  }, 60_000).unref();
}

module.exports = { register, mount, originOf };
