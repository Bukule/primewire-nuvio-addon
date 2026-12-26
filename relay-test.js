// Relay-önellenőrzés: HLS-átírás, kulcs/szegmens továbbítás, MP4 range, ismeretlen kulcs.
// Használat: node relay-test.js
const http = require('node:http');
const express = require('express');
const { register, mount } = require('./relay');

const segment = Buffer.concat([Buffer.alloc(187, 1), Buffer.from([0x47]), Buffer.alloc(188, 2)]);

const originApp = express();
originApp.use((req, res) => {
  if (req.url === '/master.m3u8') {
    res.type('application/vnd.apple.mpegurl')
      .send('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nchunk/variant.m3u8\n');
  } else if (req.url === '/chunk/variant.m3u8') {
    res.type('application/vnd.apple.mpegurl')
      .send('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:6,\nseg1.ts\n');
  } else if (req.url === '/chunk/key.bin') {
    res.type('application/octet-stream').send(Buffer.alloc(16, 7));
  } else if (req.url === '/chunk/seg1.ts') {
    res.type('video/mp2t').send(segment);
  } else if (req.url === '/movie.mp4') {
    const body = Buffer.alloc(4000, 9);
    const range = /bytes=(\d+)-(\d+)/.exec(req.headers.range || '');
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      res.writeHead(206, {
        'content-type': 'video/mp4',
        'content-range': `bytes ${start}-${end}/${body.length}`,
        'content-length': end - start + 1,
        'accept-ranges': 'bytes'
      });
      return res.end(body.subarray(start, end + 1));
    }
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': body.length, 'accept-ranges': 'bytes' });
    return res.end(body);
  } else {
    res.writeHead(404).end();
  }
});

(async () => {
  await new Promise(resolve => originApp.listen(7999, '127.0.0.1', resolve));
  const app = express();
  mount(app);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(7100, '127.0.0.1', resolve));

  const fakeReq = { headers: { host: '127.0.0.1:7100' }, protocol: 'http' };
  const hls = register(fakeReq, {
    url: 'http://127.0.0.1:7999/master.m3u8',
    format: 'hls',
    headers: { Referer: 'https://example.com/' },
    playlist: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nchunk/variant.m3u8\n'
  });
  const mp4 = register(fakeReq, { url: 'http://127.0.0.1:7999/movie.mp4', format: 'mp4', headers: {} });

  const failures = [];
  const check = (condition, message) => {
    console.log((condition ? 'OK   ' : 'FAIL ') + message);
    if (!condition) failures.push(message);
  };

  const master = await (await fetch(hls)).text();
  check(master.includes('#EXTM3U') && master.includes('/asset/'), 'master playlist átírva: ' + master.split('\n')[2]);
  const variantPath = master.split('\n').find(line => line && !line.startsWith('#'));
  const variant = await (await fetch(new URL(variantPath, hls))).text();
  check(variant.includes('URI="/asset/'), 'EXT-X-KEY URI átírva: ' + (variant.match(/URI="[^"]+"/) || [''])[0]);
  const segmentPath = variant.split('\n').find(line => line && !line.startsWith('#'));
  const segRes = await fetch(new URL(segmentPath, hls));
  const segBody = Buffer.from(await segRes.arrayBuffer());
  check(segRes.status === 200 && segBody.length === segment.length && segBody[187] === 0x47,
    'szegmens továbbítva: ' + segBody.length + ' B');

  const rangeRes = await fetch(mp4, { headers: { range: 'bytes=100-199' } });
  const rangeBody = Buffer.from(await rangeRes.arrayBuffer());
  check(rangeRes.status === 206 && rangeBody.length === 100,
    'MP4 range: ' + rangeRes.status + ' / ' + rangeBody.length + ' B');

  const missing = await fetch(hls.replace(/\/media\/([^.]+)/, '/media/nope'));
  check(missing.status === 404, 'ismeretlen kulcs 404');

  server.close();
  originApp.close?.();
  console.log(failures.length ? 'HIBÁK: ' + failures.length : 'MINDEN RENDBEN');
  process.exit(failures.length ? 1 : 0);
})();
