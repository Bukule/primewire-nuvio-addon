'use strict';

/**
 * Közvetlen (böngésző nélküli) hoster-feloldás.
 * A primewire Chromium-fallbackje előtt fut: ha a hoster statikusan kinyerhető
 * (Voe, Filemoon/Byse, Vidmoly, Vidara, StreamRuby, Mixdrop, ...), akkor itt
 * oldjuk fel — jóval gyorsabban, mint egy headless böngészővel.
 */

const { resolveAnyEmbed } = require('./hosters');
const { resolveExtraNetMoziHoster } = require('./netmozi_hosters');

function toMedia(streams, embed) {
  if (!Array.isArray(streams) || streams.length === 0) return null;
  const best = [...streams]
    .filter(s => s && s.url)
    .sort((a, b) => (Number(b.height || b.quality) || 0) - (Number(a.height || a.quality) || 0))[0];
  if (!best) return null;
  const isHls = best.isHls === true || /\.m3u8(?:[?#&]|$)/i.test(best.url);
  return {
    url: best.url,
    format: isHls ? 'hls' : 'mp4',
    headers: best.headers || {},
    playlist: null,
    duration: null,
    embed,
    direct: true
  };
}

async function resolveDirect(embed) {
  if (!embed || !/^https:\/\//i.test(embed)) return null;

  let list = [];
  try {
    list = (await resolveExtraNetMoziHoster(embed, 'PrimeWire', '')) || [];
  } catch (e) {
    list = [];
  }
  if (list.length === 0) {
    try {
      list = (await resolveAnyEmbed(embed, 'PrimeWire', '', null)) || [];
    } catch (e) {
      list = [];
    }
  }
  return toMedia(list, embed);
}

module.exports = { resolveDirect };
