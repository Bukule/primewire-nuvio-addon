// A kiegészítő futásidejű beállításai. A környezeti változók csak az
// alapértékeket adják; a /configure oldalon mentett értékek felülírják őket,
// és a data/config.json fájlban maradnak meg.
const fs = require('node:fs');
const path = require('node:path');

function integer(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

const file = process.env.CONFIG_PATH || path.join(__dirname, 'data', 'config.json');

const DEFAULTS = Object.freeze({
  perHost: Math.max(1, Math.min(4, integer(process.env.RESOLVE_PER_HOST, 2))),
  limit: Math.max(5, Math.min(60, integer(process.env.RESOLVE_LIMIT, 30))),
  budgetMs: Math.max(0, Math.min(120_000, integer(process.env.RESOLVE_BUDGET_MS, 30_000))),
  timeoutMs: Math.max(3000, Math.min(60_000, integer(process.env.RESOLVE_TIMEOUT_MS, 18_000))),
  concurrency: Math.max(1, Math.min(16, integer(process.env.RESOLVE_CONCURRENCY, 8))),
  minDuration: Math.max(10, Math.min(3600, integer(process.env.MIN_MEDIA_SECONDS, 180))),
  targetStreams: Math.max(0, Math.min(12, integer(process.env.TARGET_STREAMS, 4))),
  // Felbontásonként legfeljebb ennyi találat (0 = kikapcsolva). Bekapcsolva
  // a listát felbontás szerint csökkenő sorrendben rendezzük, és a
  // targetStreams helyett ez a cél érvényesül.
  perResolution: Math.max(0, Math.min(3, integer(process.env.PER_RESOLUTION, 0))),
  verifySegments: process.env.VERIFY_SEGMENTS === '1',
  streamCacheMs: Math.max(0, Math.min(3_600_000, integer(process.env.STREAM_CACHE_MS, 600_000)))
});

const PRESETS = Object.freeze({
  flash: {
    label: '10 mp alatt',
    description: 'Legfeljebb ~10 másodperc, jellemzően 3 forrás (2/hoszt).',
    values: { perHost: 2, limit: 12, budgetMs: 9_500, timeoutMs: 12_000, concurrency: 8, minDuration: 180, targetStreams: 3, perResolution: 0, verifySegments: false, streamCacheMs: 600_000 }
  },
  fast: {
    label: 'Gyors',
    description: 'Kevés várakozás, szolgáltatónként egy forrás.',
    values: { perHost: 1, limit: 20, budgetMs: 20_000, timeoutMs: 15_000, concurrency: 8, minDuration: 180, targetStreams: 3, perResolution: 0, verifySegments: false, streamCacheMs: 600_000 }
  },
  balanced: {
    label: 'Kiegyensúlyozott',
    description: 'Alapbeállítás: szolgáltatónként két forrás, 30 másodperces keret.',
    values: { perHost: 2, limit: 30, budgetMs: 30_000, timeoutMs: 18_000, concurrency: 8, minDuration: 180, targetStreams: 4, perResolution: 0, verifySegments: false, streamCacheMs: 600_000 }
  },
  max: {
    label: 'Maximum',
    description: 'Több tükör és hosszabb várakozás, a legtöbb működő forrás.',
    values: { perHost: 3, limit: 40, budgetMs: 45_000, timeoutMs: 22_000, concurrency: 10, minDuration: 120, targetStreams: 8, perResolution: 0, verifySegments: false, streamCacheMs: 900_000 }
  }
});

const RULES = {
  perHost: [1, 4],
  limit: [5, 60],
  budgetMs: [0, 120_000],
  timeoutMs: [3000, 60_000],
  concurrency: [1, 16],
  minDuration: [10, 3600],
  targetStreams: [0, 12],
  perResolution: [0, 3],
  streamCacheMs: [0, 3_600_000]
};

function sanitize(raw) {
  const result = {};
  for (const [name, [min, max]] of Object.entries(RULES)) {
    const value = integer(raw?.[name], DEFAULTS[name]);
    result[name] = Math.max(min, Math.min(max, value));
  }
  const flag = raw?.verifySegments;
  result.verifySegments = flag === undefined ? DEFAULTS.verifySegments :
    flag === true || flag === 'true' || flag === 'on' || flag === '1' || flag === 1;
  return result;
}

function clone(value) {
  return { ...value };
}

let current = clone(DEFAULTS);

function load() {
  try {
    const text = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(text);
    current = sanitize(parsed);
    console.info('Konfiguráció betöltve:', file);
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Konfiguráció olvasása sikertelen:', error.message);
    current = clone(DEFAULTS);
  }
  return clone(current);
}

function save() {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(current, null, 2) + '\n');
    fs.renameSync(temporary, file);
    return true;
  } catch (error) {
    console.warn('Konfiguráció mentése sikertelen:', error.message);
    return false;
  }
}

function get() {
  return clone(current);
}

function update(patch) {
  const merged = { ...current };
  for (const name of Object.keys(RULES)) {
    if (patch[name] !== undefined && patch[name] !== '') merged[name] = patch[name];
  }
  if (patch.verifySegments !== undefined) merged.verifySegments = patch.verifySegments;
  current = sanitize(merged);
  save();
  return clone(current);
}

function applyPreset(name) {
  const preset = PRESETS[name];
  if (!preset) return null;
  current = sanitize({ ...current, ...preset.values });
  save();
  return clone(current);
}

function reset() {
  current = clone(DEFAULTS);
  save();
  return clone(current);
}

load();

module.exports = { get, update, applyPreset, reset, defaults: () => clone(DEFAULTS), presets: PRESETS, file };

