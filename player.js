const https = require('https');
const { chromium } = require('playwright-core');
const { resolveDirect } = require('./hosters/direct');

const executablePath = process.env.CHROME_PATH || undefined;
let timeoutMs = Number(process.env.RESOLVE_TIMEOUT_MS || 18_000);
let concurrency = Math.max(1, Number(process.env.RESOLVE_CONCURRENCY || 8));
// A hirdetés- és elõzetes-videók kiszûrése: ennél rövidebb médiát nem adunk ki
// forrásként (a PrimeWire-linkeknél a filmek/sorozatrészek ennél jóval hosszabbak).
let minDuration = Math.max(10, Number(process.env.MIN_MEDIA_SECONDS || 180));
const probeBytes = 3 * 1024 * 1024;
const debug = process.env.PLAYER_DEBUG === '1';
// A szegmens-próba alapból ki van kapcsolva: egyes CDN-ek a szegmenseket
// Range/fejléc nélkül is kiszolgálják, és a próba idõnként jó forrásokat is
// kiszûr. A kulcsot viszont mindig ellenõrizzük (az olcsó és fontos).
let verifySegments = process.env.VERIFY_SEGMENTS === '1';
const userAgent = process.env.PRIMEWIRE_UA ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// A Streamwish (és társai) néha olyan fake HLS-playlistet adnak, amelynek a
// „szegmensei” TikTok-hirdetésképek. Ezek hossza hihető (10 s/db), ezért a
// duration-ellenőrzés átengedi őket; a lejátszó viszont a végére ugrik. Az
// ilyen szegmenseket a hoszt/URL és a tényleges tartalom alapján szûrjük.
const adSegmentPattern = /(?:tiktokcdn\.com|ad-site|\/ads?[-_]?site|\.image(?:[?#]|$))/i;
const imageMagic = ['89504e47', 'ffd8ff', '474946', '52494646'];

async function segmentLooksPlayable(url, headers, budgetMs) {
  if (adSegmentPattern.test(url)) return false;
  try {
    const response = await fetch(url, {
      headers: { ...headers, range: 'bytes=0-1023' },
      redirect: 'follow',
      signal: AbortSignal.timeout(Math.max(1000, Math.min(5000, budgetMs)))
    });
    if (!response.ok) return true;
    const type = (response.headers.get('content-type') || '').toLowerCase();
    if (/^image\//.test(type) || /text\/html/.test(type)) return false;
    const reader = response.body?.getReader();
    if (!reader) return true;
    const { value } = await reader.read().catch(() => ({}));
    await reader.cancel().catch(() => {});
    if (value && value.length >= 4) {
      const magic = Buffer.from(value.subarray(0, 4)).toString('hex');
      if (imageMagic.includes(magic)) return false;
    }
    return true;
  } catch {
    return true;
  }
}

function configure(options = {}) {
  const clamp = (value, min, max, fallback) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(min, Math.min(max, Math.trunc(number)));
  };
  concurrency = clamp(options.concurrency, 1, 16, concurrency);
  timeoutMs = clamp(options.timeoutMs, 3000, 60_000, timeoutMs);
  minDuration = clamp(options.minDuration, 10, 3600, minDuration);
  if (typeof options.verifySegments === 'boolean') verifySegments = options.verifySegments;
}

let browser;
let starting;
let active = 0;
const waiting = [];

async function getBrowser() {
  if (browser?.isConnected()) return browser;
  if (!starting) {
    starting = chromium.launch({
      executablePath,
      // A Cloudflare-védett hosztok (Dood, Filemoon, Mixdrop) headless Chrome-ot
      // blokkolnak, ezért alapból „headful” módban indulunk – a konténerben az
      // Xvfb ad neki virtuális kijelzőt. CHROME_HEADLESS=1 esetén headless.
      headless: process.env.CHROME_HEADLESS === '1',
      timeout: 20_000,
      args: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--mute-audio',
        '--hide-scrollbars',
        '--window-size=1280,800',
        '--autoplay-policy=no-user-gesture-required',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding'
      ]
    }).then(instance => {
      instance.on('disconnected', () => { if (browser === instance) browser = null; });
      browser = instance;
      return instance;
    }).finally(() => { starting = null; });
  }
  return starting;
}

async function withSlot(task) {
  if (active >= concurrency) await new Promise(resolve => waiting.push(resolve));
  active++;
  try {
    return await task();
  } finally {
    active--;
    const next = waiting.shift();
    if (next) next();
  }
}

function score(hit) {
  if (/master\.m3u8/i.test(hit.url)) return 5;
  if (hit.hls) return 4;
  if (/\.mp4(?:[?#&]|$)/i.test(hit.url)) return hit.status === 206 ? 3 : 2;
  return 1;
}

// A lejátszó kéréseinek lehetõ legtöbb fejlécét átvesszük: a CDN-ek egy része
// (pl. a Luluvdoo mögötti tnmr.org) a Referer mellett az Accept-Language,
// Sec-Fetch-* és Sec-CH-UA fejléceket is ellenõrzi, és ezek nélkül 403-at ad.
const skippedRequestHeaders = new Set([
  'host', 'connection', 'content-length', 'transfer-encoding', 'range',
  'accept-encoding', 'if-range', 'if-none-match', 'if-modified-since'
]);

function requestHeaders(raw, embed) {
  const headers = {};
  for (const [name, value] of Object.entries(raw || {})) {
    if (!value || typeof value !== 'string') continue;
    if (skippedRequestHeaders.has(name.toLowerCase())) continue;
    headers[name] = value;
  }
  if (!headers.referer && !headers.Referer) headers.Referer = embed;
  if (!headers['user-agent'] && !headers['User-Agent']) headers['user-agent'] = userAgent;
  return headers;
}

function collect(page, hits, onHit) {
  const onResponse = async response => {
    try {
      if (!response.ok()) return;
      const url = response.url();
      if (!/^https?:/.test(url)) return;
      const type = (response.headers()['content-type'] || '').toLowerCase();
      // A beágyazó oldal HTML-je néha .mp4 végzõdésû URL-en jön vissza
      // (Streamtape); ez soha nem videó, akkor sem, ha a path .mp4.
      if (/text\/html/.test(type)) return;
      let path = '';
      try { path = new URL(url).pathname.toLowerCase(); } catch { return; }
      if (/ping\.gif|jwpltx|\/ping\b|gemius|adverticum|doubleclick|googlesyndication|analytics/i.test(url)) return;
      const hls = /mpegurl/.test(type) || /\.m3u8$/.test(path);
      const mp4 = /^video\/mp4/.test(type) || /\.mp4$/.test(path);
      if (!hls && !mp4) return;
      const hit = { response, url, hls, mp4, status: response.status(),
        score: score({ url, hls, status: response.status() }) };
      hits.push(hit);
      if (debug) console.info('player hit', hls ? 'HLS' : 'MP4', hit.status, url.slice(0, 120));
      if (onHit) onHit(hit);
    } catch {
      /* response already gone */
    }
  };
  page.on('response', onResponse);
  return () => page.off('response', onResponse);
}

async function press(context, page, state) {
  const play = page.locator(
    'button[aria-label*="play" i], [title*="play" i], .jw-icon-playback, .vjs-big-play-button, ' +
    '.plyr__control--overlaid, [class*="play-button"], [class*="playButton"], video'
  ).first();
  if (await play.count().catch(() => 0)) {
    await play.click({ timeout: 1500, force: true }).catch(() => {});
  }
  await page.evaluate(() => {
    const video = document.querySelector('video');
    if (video) {
      video.muted = true;
      video.play().catch(() => {});
    }
  }).catch(() => {});
  // A középre kattintás több beágyazónál popup-hirdetést indít, ezért csak
  // akkor kattintunk oda, ha a lejátszás még nem indult el (max. kétszer).
  const playing = await page.evaluate(() => {
    const video = document.querySelector('video');
    return Boolean(video && video.readyState > 0);
  }).catch(() => false);
  if (!playing && state.centerClicks < 2) {
    state.centerClicks++;
    await page.mouse.click(640, 360).catch(() => {});
  }
  await context.pages().filter(item => item !== page).forEach(item => item.close().catch(() => {}));
}

function analyzePlaylist(text) {
  const lines = String(text).split(/\r?\n/);
  const info = { duration: 0, segments: 0, variants: [] };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const bandwidth = Number(/(?:^|,)\s*BANDWIDTH=(\d+)/i.exec(line)?.[1]) || 0;
      const uri = lines.slice(i + 1).find(item => item.trim() && !item.trim().startsWith('#'));
      if (uri) info.variants.push({ uri: uri.trim(), bandwidth });
    } else if (line.startsWith('#EXTINF:')) {
      info.segments++;
      info.duration += parseFloat(line.slice(8)) || 0;
    }
  }
  return info;
}

async function fetchText(url, headers, budgetMs) {
  try {
    const response = await fetch(url, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(Math.max(1000, Math.min(8000, budgetMs)))
    });
    if (!response.ok) return null;
    const text = await response.text();
    return text.slice(0, 2_000_000);
  } catch {
    return null;
  }
}

// Egy szegmens/kulcs tényleges elérését ellenőrzi a felvett fejlécekkel. Erre
// azért van szükség, mert a playlist még letölthetõ lehet úgy is, hogy a
// szegmenseket a CDN hibával utasítja el (ilyenkor a lejátszó nem indul el).
async function probeResource(url, headers, budgetMs) {
  try {
    const response = await fetch(url, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(Math.max(1000, Math.min(6000, budgetMs)))
    });
    if (!response.ok) return false;
    // Csak az elsõ csomagot olvassuk el, majd megszakítjuk: a szegmens/kulcs
    // elérhetõsége a lényeg, a teljes tartalom letöltése nem.
    const reader = response.body?.getReader();
    if (reader) {
      await reader.read().catch(() => {});
      await reader.cancel().catch(() => {});
    }
    return true;
  } catch {
    return false;
  }
}

// A HLS-t addig bontjuk, amíg média-playlisthez nem jutunk, és a benne lévõ
// szegmensek összhossza alapján döntünk: a 2-3 másodperces hirdetés-videókat
// így kiszûrjük, a valódi filmet viszont megtartjuk. A végsõ ellenõrzés a
// szegmens (és kulcs) letöltése, hogy ne kerüljön a listára olyan forrás,
// amelynek a playlistje ugyan jó, de a szegmensei nem tölthetõk le.
async function verifyHls(hit, headers, budgetMs) {
  let text = hit.playlist;
  if (!text) text = await fetchText(hit.url, headers, budgetMs);
  if (!text || !text.trimStart().startsWith('#EXTM3U')) return null;
  let info = analyzePlaylist(text);
  let mediaText = text;
  let target = hit.url;
  let depth = 0;
  while (info.variants.length && depth < 3) {
    const variant = [...info.variants].sort((a, b) => b.bandwidth - a.bandwidth)[0];
    target = new URL(variant.uri, target).href;
    const variantText = await fetchText(target, headers, budgetMs);
    if (!variantText || !variantText.trimStart().startsWith('#EXTM3U')) return null;
    mediaText = variantText;
    info = analyzePlaylist(variantText);
    depth++;
  }
  if (!info.segments || info.duration < minDuration) return null;

  const firstSegment = mediaText.split(/\r?\n/).map(line => line.trim())
    .find(line => line && !line.startsWith('#'));
  if (!firstSegment) return null;
  if (!(await segmentLooksPlayable(new URL(firstSegment, target).href, headers, budgetMs))) {
    return null;
  }
  if (verifySegments && !(await probeResource(new URL(firstSegment, target).href, headers, budgetMs))) {
    return null;
  }
  const key = /^#EXT-X-KEY:.*URI="([^"]+)"/m.exec(mediaText);
  if (key && !(await probeResource(new URL(key[1], target).href, headers, budgetMs))) {
    return null;
  }
  return { duration: info.duration, segments: info.segments, playlist: text };
}

function totalBytes(response) {
  const range = /bytes\s+\d+-\d+\/(\d+)/i.exec(response.headers.get('content-range') || '');
  if (range) return Number(range[1]);
  if (response.status === 200) return Number(response.headers.get('content-length')) || 0;
  return 0;
}

async function readSome(response, limit) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      total += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}

function mp4Duration(buffer) {
  let offset = 0;
  while (offset + 8 <= buffer.length) {
    const size = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    if (size < 8) return null;
    if (type === 'moov') {
      let position = offset + 8;
      while (position + 8 <= Math.min(offset + size, buffer.length)) {
        const boxSize = buffer.readUInt32BE(position);
        const boxType = buffer.toString('latin1', position + 4, position + 8);
        if (boxType === 'mvhd' && boxSize >= 28) {
          const version = buffer[position + 8];
          const timescale = version === 0 ? buffer.readUInt32BE(position + 20) : buffer.readUInt32BE(position + 28);
          const duration = version === 0 ? buffer.readUInt32BE(position + 24) : Number(buffer.readBigUInt64BE(position + 32));
          return timescale ? duration / timescale : null;
        }
        if (boxSize < 8) return null;
        position += boxSize;
      }
    }
    offset += size;
  }
  return null;
}

// MP4-nél a fájl elejébõl olvasott mvhd-ból számoljuk a hosszt; ha az nincs az
// elsõ pár MB-ban, a teljes méretbõl következtetünk (a rövid hirdetések kicsik).
async function verifyMp4(hit, headers, budgetMs) {
  let response;
  try {
    response = await fetch(hit.url, {
      headers: { ...headers, range: 'bytes=0-' + (probeBytes - 1) },
      redirect: 'follow',
      signal: AbortSignal.timeout(Math.max(1500, Math.min(10_000, budgetMs)))
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  const type = (response.headers.get('content-type') || '').toLowerCase();
  if (/text\/html/.test(type)) return null;
  const buffer = await readSome(response, probeBytes).catch(() => Buffer.alloc(0));
  if (buffer.length < 16) return null;
  const head = buffer.toString('latin1', 4, 8);
  if (!['ftyp', 'styp', 'moov', 'moof', 'free', 'wide'].includes(head)) {
    // Nem MP4-nek tûnõ tartalom (pl. HTML hibaoldal).
    return null;
  }
  const duration = mp4Duration(buffer);
  const size = totalBytes(response);
  if (duration !== null) {
    if (duration < minDuration) return null;
    return { duration, size };
  }
  if (size >= 12 * 1024 * 1024) return { duration: null, size };
  return null;
}

// deadline: abszolút időpont (Date.now() érték), ameddig a próbálkozás tarthat.
// Így a böngésző indítása és a sorban várakozás is beleszámít az időkeretbe.
async function attempt(embed, deadline) {
  const remaining = () => deadline - Date.now();
  const instance = await getBrowser();
  const context = await instance.newContext({
    userAgent,
    locale: 'en-US',
    viewport: { width: 1280, height: 720 }
  });
  try {
    const page = await context.newPage();
    context.on('page', extra => {
      if (extra !== page) extra.close().catch(() => {});
    });
    page.on('dialog', dialog => dialog.dismiss().catch(() => {}));
    await context.route('**/*', route => {
      const type = route.request().resourceType();
      if (type === 'image' || type === 'font') {
        if (/\.(m3u8|mp4|ts|m4s)(?:[?#&]|$)/i.test(route.request().url())) return route.continue();
        return route.abort();
      }
      return route.continue();
    }).catch(() => {});

    const hits = [];
    const verified = [];
    const tasks = [];
    const seen = new Set();

    // Minden találatot ellenõrzünk (nem csak az elsõ HLS-t): így ha az elsõ
    // válasz egy hirdetés 2-3 másodperces videója, a valódi forrás is bekerül.
    const consider = hit => {
      if (seen.has(hit)) return;
      seen.add(hit);
      const task = (async () => {
        try {
          const request = hit.response.request();
          const raw = await request.allHeaders().catch(() => ({}));
          const headers = requestHeaders(raw, embed);
          const left = remaining();
          if (left < 1000) return;
          let info = null;
          if (hit.hls) {
            hit.playlist = (await hit.response.text().catch(() => null))?.trimStart() || null;
            info = await verifyHls(hit, headers, left);
          } else if (hit.mp4) {
            info = await verifyMp4(hit, headers, left);
          }
          if (info) verified.push({ hit, headers, info });
          if (debug) console.info('player verify', info ? 'OK' : '-', hit.url.slice(0, 100),
            info ? Math.round(info.duration) + 's' : '');
        } catch {
          /* nem használható találat */
        }
      })();
      tasks.push(task);
    };

    collect(page, hits, consider);
    const gotoTimeout = Math.min(15_000, remaining());
    if (gotoTimeout < 1000) return null;
    await page.goto(embed, { waitUntil: 'domcontentloaded', timeout: gotoTimeout });
    if (/just a moment|attention required|access denied|security check/i.test(await page.title().catch(() => ''))) {
      return null;
    }
    const started = Date.now();
    const state = { centerClicks: 0 };
    let presses = 0;
    let nextPress = started + 1500;
    while (Date.now() < deadline) {
      if (verified.length) {
        await page.waitForTimeout(700).catch(() => {});
        break;
      }
      if (presses < 6 && Date.now() >= nextPress) {
        presses++;
        nextPress += 2500;
        await press(context, page, state).catch(() => {});
      }
      await page.waitForTimeout(200);
    }

    if (tasks.length) {
      const left = Math.max(0, Math.min(3000, remaining()));
      await Promise.race([
        Promise.allSettled(tasks),
        new Promise(resolve => setTimeout(resolve, left))
      ]);
    }
    const best = verified.sort((a, b) =>
      b.hit.score - a.hit.score ||
      (b.info.duration || 0) - (a.info.duration || 0) ||
      b.hit.url.length - a.hit.url.length)[0];
    if (!best) return null;
    return {
      url: best.hit.url,
      format: best.hit.hls ? 'hls' : 'mp4',
      headers: best.headers,
      playlist: best.hit.hls ? best.info.playlist : null,
      duration: best.info.duration ?? null,
      embed
    };
  } finally {
    await Promise.race([
      context.close().catch(() => {}),
      new Promise(resolve => setTimeout(resolve, 3000))
    ]);
  }
}

// Egy adott URL első pár MB-jának lekérése a https modullal. Az undici-fetch
// a Dood CDN-jénél (cloudatacdn) ECONNREFUSED-ot ad, a https.get viszont
// ugyanarra a címre 206-ot – ezért itt szándékosan a https modult használjuk.
function httpsRangeGet(url, { rangeBytes = probeBytes, timeoutMs = 8000, referer = 'https://playmogo.com/', redirects = 2 } = {}) {
  return new Promise(resolve => {
    let finished = false;
    const done = value => {
      if (finished) return;
      finished = true;
      resolve(value);
    };
    const request = https.get(url, {
      timeout: timeoutMs,
      headers: {
        'user-agent': userAgent,
        referer,
        range: 'bytes=0-' + (rangeBytes - 1)
      }
    }, response => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location && redirects > 0) {
        response.resume();
        const next = new URL(response.headers.location, url).href;
        return done(httpsRangeGet(next, { rangeBytes, timeoutMs, referer, redirects: redirects - 1 }));
      }
      const chunks = [];
      let total = 0;
      response.on('data', chunk => {
        if (total < rangeBytes) {
          chunks.push(chunk);
          total += chunk.length;
        }
      });
      response.on('end', () => {
        const range = /bytes \d+-\d+\/(\d+)/.exec(response.headers['content-range'] || '');
        done({
          status: response.statusCode,
          type: (response.headers['content-type'] || '').toLowerCase(),
          size: Number(response.headers['content-length']) || null,
          totalSize: range ? Number(range[1]) : null,
          buffer: Buffer.concat(chunks)
        });
      });
      response.on('error', () => done(null));
    });
    request.on('error', () => done(null));
    request.on('timeout', () => { request.destroy(); done(null); });
  });
}

// DoodStream/Playmogo: a beágyazó a /pass_md5 végpontról kapja a közvetlen MP4
// alap-URL-jét, majd ehhez 10 véletlen karaktert, a tokent (a pass_md5 URL
// utolsó szegmense) és a lejáratot fűzi. A lejátszó maga is ezt teszi; mi a
// saját hálózati kérését kapjuk el, és a linket magunk rakjuk össze. Így nem
// kell megvárni a Cloudflare-Turnstile-t és az üres oldalra váltó lejátszót.
async function resolveDood(embed, deadline) {
  const budget = Math.max(4000, Math.min(15000, deadline - Date.now()));
  if (budget < 2500) return null;
  const instance = await getBrowser();
  const context = await instance.newContext({
    viewport: { width: 1280, height: 800 },
    locale: 'hu-HU'
    // A userAgent-et szándékosan nem írjuk felül: a Cloudflare észleli, ha a
    // beállított UA nem egyezik a böngésző valódi verziójával.
  });
  try {
    const page = await context.newPage();
    let passUrl = '';
    let passBody = '';
    page.on('response', async response => {
      const url = response.url();
      if (!/pass_md5/i.test(url)) return;
      passUrl = url;
      try { passBody = (await response.text()).trim(); } catch (error) { /* ignore */ }
    });

    await page.goto(embed, { waitUntil: 'commit', timeout: Math.min(15000, budget) }).catch(() => {});
    const end = Date.now() + budget;
    while (!passBody && Date.now() < end) {
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    if (debug) console.info('Dood pass_md5:', Boolean(passBody), passUrl.slice(0, 90));
    if (!passBody || !/^https?:\/\//.test(passBody)) return null;

    const token = passUrl.split('/').pop();
    if (!token) return null;
    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let suffix = '';
    for (let i = 0; i < 10; i++) suffix += chars.charAt(Math.floor(Math.random() * chars.length));
    const url = passBody + suffix + '?token=' + token + '&expiry=' + Date.now();

    const left = Math.max(2500, Math.min(8000, deadline - Date.now()));
    const probe = await httpsRangeGet(url, { timeoutMs: left });
    if (debug) console.info('Dood probe:', probe ? probe.status + ' ' + probe.type + ' ' + probe.buffer.length + 'B' : 'null');
    if (!probe || ![200, 206].includes(probe.status)) return null;
    if (!/video\//.test(probe.type)) return null;
    const magic = probe.buffer.toString('latin1', 4, 8);
    if (!['ftyp', 'styp', 'moov', 'moof', 'free', 'wide'].includes(magic)) return null;

    const duration = mp4Duration(probe.buffer);
    if (duration !== null && duration < minDuration) return null;
    const size = probe.totalSize || probe.size || 0;
    if (duration === null && size && size < 12 * 1024 * 1024) return null;

    if (debug) console.info('Dood közvetlen link', Math.round(duration || 0) + 's', size);
    return {
      url,
      format: 'mp4',
      headers: {
        'user-agent': userAgent,
        referer: 'https://playmogo.com/',
        origin: 'https://playmogo.com'
      },
      playlist: null,
      duration: duration ?? null,
      embed
    };
  } finally {
    await Promise.race([
      context.close().catch(() => {}),
      new Promise(resolve => setTimeout(resolve, 3000))
    ]);
  }
}

// budgetMs: ha meg van adva, ennyi idő alatt befejeződik a próbálkozás
// (a hívó így összesített időkeretet tud betartani), különben a szokásos.
async function resolve(embed, { budgetMs } = {}) {
  if (!/^https:\/\//.test(embed)) return null;
  const requested = Number(budgetMs);
  const total = Number.isFinite(requested) && requested > 0 ? requested : timeoutMs;
  // A várakozás a böngésző-sorra is beleszámít az időkeretbe, különben egy
  // később indult feloldás túllépheti a hívó teljes határidejét.
  const deadline = Date.now() + total;

  // 1) Közvetlen HTTP-s feloldás (böngésző nélkül): Voe, Filemoon/Byse,
  //    Vidmoly, Vidara, StreamRuby, Mixdrop, ... — ha sikerül, sokkal gyorsabb.
  try {
    const directBudget = Math.max(1500, Math.min(6000, total));
    const direct = await Promise.race([
      resolveDirect(embed).catch(() => null),
      new Promise(resolve => setTimeout(() => resolve(null), directBudget))
    ]);
    if (direct) return direct;
  } catch (e) {
    /* marad a böngésző */
  }

  // 2) Dood/Playmogo: a pass_md5 végpont válaszából magunk rakjuk össze a
  //    közvetlen MP4 linket (a lejátszó Turnstile-védett és üres oldalra vált).
  if (/dood|playmogo|ds2play/i.test(embed)) {
    const dood = await withSlot(() => resolveDood(embed, deadline)).catch(() => null);
    if (dood) return dood;
  }

  // 3) Chromium fallback (JS-only / Cloudflare-es hosterek).
  return withSlot(async () => {
    if (deadline - Date.now() < 1500) return null;
    const first = await attempt(embed, deadline).catch(() => null);
    if (first) return first;
    if (deadline - Date.now() < 3000) return null;
    return attempt(embed, deadline).catch(() => null);
  });
}

async function close() {
  const instance = browser;
  browser = null;
  await instance?.close().catch(() => {});
}

module.exports = { resolve, getBrowser, close, configure };
