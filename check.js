// Önteszt: egy film (és opcionálisan egy sorozat-epizód) forrásainak és a relay-nek az ellenőrzése.
// Használat: node check.js [tt1375666] [tt0944947:1:1]
const path = require('path');

process.env.PORT = '7099';
process.env.WARM_BROWSER = '0';
process.env.ADDON_URL = 'http://127.0.0.1:7099';

require(path.join(__dirname, 'server.js'));
const { close } = require(path.join(__dirname, 'player.js'));

const base = 'http://127.0.0.1:7099';
const movieId = process.argv[2] || 'tt1375666';
const seriesId = process.argv[3] || '';

async function json(url, timeout = 180_000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  return { status: res.status, body: await res.json() };
}

function playlistInfo(text) {
  let duration = 0;
  let segments = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('#EXTINF:')) { segments++; duration += parseFloat(line.slice(8)) || 0; }
  }
  return { duration, segments };
}

async function probe(stream) {
  const started = Date.now();
  const head = await fetch(stream.url, { method: 'HEAD', signal: AbortSignal.timeout(30_000) });
  const type = head.headers.get('content-type') || '';
  if (/mpegurl/.test(type)) {
    const res = await fetch(stream.url, { signal: AbortSignal.timeout(60_000) });
    const text = await res.text();
    if (!text.trimStart().startsWith('#EXTM3U')) return `HLS playlist=${res.status} (nem playlist)`;
    const variant = text.split(/\r?\n/).find(line => line && !line.startsWith('#'));
    if (!variant) return 'HLS üres playlist';
    const variantUrl = new URL(variant, stream.url);
    const variantRes = await fetch(variantUrl, { signal: AbortSignal.timeout(60_000) });
    const variantText = await variantRes.text();
    if (!variantText.trimStart().startsWith('#EXTM3U')) {
      return `HLS playlist=${res.status} variant=${variantRes.status} (nem playlist)`;
    }
    const info = playlistInfo(variantText);
    const media = variantText.split(/\r?\n/).find(line => line && !line.startsWith('#'));
    const mediaRes = await fetch(new URL(media, variantUrl), { signal: AbortSignal.timeout(60_000) });
    const mediaBuffer = Buffer.from(await mediaRes.arrayBuffer());
    const ts = mediaBuffer[0] === 0x47 && mediaBuffer[188] === 0x47;
    return `HLS rendben (${res.status}, ${Math.round(info.duration / 60)} perc, ${info.segments} szegmens, ` +
      `${Date.now() - started} ms) szegmens=${mediaRes.status}/${mediaBuffer.length} B ts=${ts}`;
  }
  const rangeRes = await fetch(stream.url, { headers: { range: 'bytes=0-2047' }, signal: AbortSignal.timeout(60_000) });
  const rangeBuffer = Buffer.from(await rangeRes.arrayBuffer());
  return `MP4 rendben (${rangeRes.status}, ${type}, ${rangeBuffer.length} B, ${Date.now() - started} ms)`;
}

async function waitForServer() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(base + '/api/health', { signal: AbortSignal.timeout(1000) });
      if (res.ok) return;
    } catch { /* még nem fut */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('a szerver nem indult el');
}

(async () => {
  await waitForServer();
  const started = Date.now();
  const movie = await json(base + '/stream/movie/' + movieId + '.json');
  console.log(`film (${movieId}): ${movie.body.streams.length} forrás, ${Math.round((Date.now() - started) / 1000)} s`);
  for (const stream of movie.body.streams) {
    console.log(' -', stream.name, '|', (stream.title || '').split('\n')[0], '|', stream.url || stream.externalUrl);
  }
  for (const stream of movie.body.streams.filter(item => item.url)) {
    console.log('   próba:', stream.name, '=>', await probe(stream).catch(error => 'HIBA ' + error.message));
  }
  if (seriesId) {
    const seriesStarted = Date.now();
    const series = await json(base + '/stream/series/' + seriesId + '.json');
    console.log(`sorozat (${seriesId}): ${series.body.streams.length} forrás, ${Math.round((Date.now() - seriesStarted) / 1000)} s`);
    const playable = series.body.streams.find(item => item.url);
    if (playable) console.log('   próba:', playable.name, '=>', await probe(playable).catch(error => 'HIBA ' + error.message));
  }
  await close();
  process.exit(0);
})().catch(async error => {
  console.error('SIKERTELEN:', error.message);
  await close().catch(() => {});
  process.exit(1);
});
