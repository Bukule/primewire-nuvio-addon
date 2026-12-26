// A /configure oldal HTML-je. Külső CSS/JS nélkül, hogy a kiegészítő
// önállóan, internet nélkül is használható legyen.
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function numberOptions(values, current) {
  const list = [...new Set([...values.map(Number), Number(current)])].sort((a, b) => a - b);
  return list;
}

function select(name, values, current, format) {
  return '<select name="' + name + '" id="' + name + '">' + values.map(value =>
    '<option value="' + value + '"' + (String(value) === String(current) ? ' selected' : '') + '>' +
    escapeHtml(format ? format(value) : value) + '</option>').join('') + '</select>';
}

function cacheOptions(current) {
  const values = numberOptions([0, 5, 10, 20, 30, 60], Math.round(current / 60_000));
  return select('cacheMinutes', values, Math.round(current / 60_000), value =>
    value === 0 ? 'Nincs gyorsítótár' : value + ' perc');
}

function budgetOptions(current) {
  const values = numberOptions([0, 10, 15, 20, 25, 30, 40, 45, 60], Math.round(current / 1000));
  return select('budgetSeconds', values, Math.round(current / 1000), value =>
    value === 0 ? 'Korlátlan' : value + ' másodperc');
}

function timeoutOptions(current) {
  const values = numberOptions([10, 15, 18, 20, 25, 30], Math.round(current / 1000));
  return select('timeoutSeconds', values, Math.round(current / 1000), value => value + ' másodperc');
}

function concurrencyOptions(current) {
  const values = numberOptions([2, 4, 6, 8, 10, 12, 16], current);
  return select('concurrency', values, current, value => value + ' böngésző');
}

function perResolutionOptions(current) {
  return select('perResolution', [0, 1, 2, 3], current, value =>
    value === 0 ? 'Ki (nincs felbontás szerinti limit)' : value + ' találat / felbontás');
}

function renderPage({ settings, version, manifestUrl, liteManifestUrl, saved, reset, presets }) {
  const presetButtons = Object.entries(presets).map(([key, preset]) =>
    '<button class="preset" type="submit" name="preset" value="' + key + '" formnovalidate>' +
    '<strong>' + escapeHtml(preset.label) + '</strong>' +
    '<span>' + escapeHtml(preset.description) + '</span></button>').join('');

  const notice = saved
    ? '<div class="notice">Beállítások mentve. A következő forráskérés már ezeket használja.' +
      (reset ? ' Az alapértelmezett értékek visszaálltak.' : '') + '</div>'
    : '';

  return `<!doctype html>
<html lang="hu">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PrimeWire – beállítások</title>
<style>
:root{--bg:#f5f5f7;--card:#fff;--text:#1c1c1e;--muted:#6e6e73;--line:#d9d9de;--accent:#0a84ff;--accent-soft:#e8f2ff;--ok:#1a7f37;--ok-soft:#e8f5ec}
@media (prefers-color-scheme: dark){:root{--bg:#111214;--card:#1c1d20;--text:#f2f2f4;--muted:#a1a1a8;--line:#34353a;--accent:#4da3ff;--accent-soft:#16283d;--ok:#71d58a;--ok-soft:#17301f}}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:var(--accent)}
header.top{max-width:920px;margin:0 auto;padding:34px 20px 10px;display:flex;gap:16px;align-items:flex-start;justify-content:space-between}
h1{font-size:clamp(24px,4vw,34px);line-height:1.15;margin:0 0 8px}
.sub{margin:0;color:var(--muted);max-width:620px}
.badge{border:1px solid var(--line);border-radius:999px;padding:5px 12px;color:var(--muted);font-size:13px;white-space:nowrap}
main{max-width:920px;margin:0 auto;padding:0 20px 60px}
.install{display:flex;gap:10px;align-items:center;flex-wrap:wrap;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px 16px;margin:18px 0}
.install span{color:var(--muted);font-size:14px}
.install code{background:var(--accent-soft);color:var(--text);border-radius:8px;padding:5px 9px;font-size:14px;overflow-wrap:anywhere}
.notice{background:var(--ok-soft);color:var(--ok);border:1px solid color-mix(in srgb,var(--ok) 35%,transparent);border-radius:12px;padding:11px 14px;margin:14px 0;font-size:15px}
.presets{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin:18px 0}
.preset{display:flex;flex-direction:column;gap:3px;text-align:left;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:13px 15px;color:var(--text);font:inherit;cursor:pointer}
.preset:hover{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
.preset strong{font-size:15px}
.preset span{color:var(--muted);font-size:13px;line-height:1.35}
nav.tabs{position:sticky;top:0;z-index:2;display:flex;gap:4px;overflow:auto;background:var(--bg);padding:8px 0 10px;margin-bottom:4px}
nav.tabs a{display:block;white-space:nowrap;text-decoration:none;color:var(--muted);border:1px solid transparent;border-radius:999px;padding:6px 12px;font-size:14px}
nav.tabs a:hover{color:var(--text);border-color:var(--line);background:var(--card)}
section.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:20px 22px;margin:0 0 14px;scroll-margin-top:64px}
section.card h2{font-size:19px;margin:0 0 4px}
section.card .lead{color:var(--muted);font-size:14px;margin:0 0 16px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px 20px}
.field label{display:block;font-weight:600;font-size:14px;margin-bottom:5px}
.field .hint{color:var(--muted);font-size:12.5px;margin-top:4px;line-height:1.4}
input[type=number],select{width:100%;background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:10px;padding:9px 11px;font:inherit}
input[type=number]:focus,select:focus{outline:2px solid var(--accent);outline-offset:1px;border-color:transparent}
.check{display:flex;gap:10px;align-items:flex-start;font-size:14px}
.check input{margin-top:3px;width:18px;height:18px;accent-color:var(--accent)}
.actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:18px 0 0}
button.primary,button.ghost{font:inherit;font-weight:650;border-radius:11px;padding:10px 18px;cursor:pointer}
button.primary{background:var(--accent);border:1px solid var(--accent);color:#fff}
button.primary:hover{filter:brightness(1.06)}
button.ghost{background:transparent;border:1px solid var(--line);color:var(--text)}
button.ghost:hover{border-color:var(--accent)}
.actions a{margin-left:auto;font-size:14px;text-decoration:none}
.footer{color:var(--muted);font-size:13px;margin-top:18px}
.footer code{background:var(--card);border:1px solid var(--line);border-radius:6px;padding:2px 5px}
@media(max-width:560px){header.top{flex-direction:column}.badge{align-self:flex-start}.actions a{margin-left:0}}
</style>
</head>
<body>
<header class="top">
  <div>
    <h1>PrimeWire · beállítások</h1>
    <p class="sub">Itt állíthatod be, hogyan keressen forrásokat a kiegészítő. A mentés után a következő
    forráskérés már az új értékekkel indul, a Nuviónál nem kell újratelepíteni.</p>
  </div>
  <div class="badge">v${escapeHtml(version)}</div>
</header>
<main>
  <div class="install"><span>Nuvio kiegészítő címe:</span><code>${escapeHtml(manifestUrl)}</code></div>
  <div class="install"><span>Csak linkek (katalógus nélkül):</span><code>${escapeHtml(liteManifestUrl)}</code></div>
  ${notice}
  <div class="presets">${presetButtons}</div>
  <nav class="tabs">
    <a href="#ch01">Források</a>
    <a href="#ch02">Sebesség</a>
    <a href="#ch03">Szűrés</a>
    <a href="#ch04">Gyorsítótár</a>
  </nav>
  <form id="settings" method="post" action="/configure">
    <section class="card" id="ch01">
      <h2>Források</h2>
      <p class="lead">Mennyi tükröt kérjen a kiegészítő szolgáltatónként, és összesen hány PrimeWire-linket vizsgáljon.</p>
      <div class="grid">
        <div class="field">
          <label for="perHost">Tükrök szolgáltatónként</label>
          ${select('perHost', numberOptions([1, 2, 3, 4], settings.perHost), settings.perHost)}
          <div class="hint">2 = két külön lehetőség ugyanattól a szolgáltatótól (pl. Voe és Voe 2).</div>
        </div>
        <div class="field">
          <label for="limit">Vizsgált linkek felső határa</label>
          <input type="number" id="limit" name="limit" min="5" max="60" step="1" value="${escapeHtml(settings.limit)}">
          <div class="hint">Több link = több esély, de hosszabb várakozás. 25–40 a jó tartomány.</div>
        </div>
        <div class="field">
          <label for="targetStreams">Célforrások száma</label>
          <input type="number" id="targetStreams" name="targetStreams" min="0" max="12" step="1" value="${escapeHtml(settings.targetStreams)}">
          <div class="hint">Ha ennyi működő forrás összegyűlt, azonnal visszatér, és nem várja meg a lassú hosztokat. 0 = kikapcsolva.</div>
        </div>
        <div class="field">
          <label for="perResolution">Felbontásonkénti találatok</label>
          ${perResolutionOptions(settings.perResolution)}
          <div class="hint">Bekapcsolva felbontásonként ennyi forrás kerül a listára, a legnagobbtól a legkisebbig. Ilyenkor a Célforrások száma helyett ez a cél érvényesül; a Vizsgált linkek és az időkeret továbbra is korlátoz. Alapból ki van kapcsolva.</div>
        </div>
      </div>
    </section>

    <section class="card" id="ch02">
      <h2>Sebesség</h2>
      <p class="lead">A feloldás időkerete és a párhuzamosan nyitott böngészők száma.</p>
      <div class="grid">
        <div class="field">
          <label for="budgetSeconds">Teljes időkeret</label>
          ${budgetOptions(settings.budgetMs)}
          <div class="hint">Ennyi ideig próbálkozik egy címnél. 30 s a kiegyensúlyozott érték; 0 = korlátlan.</div>
        </div>
        <div class="field">
          <label for="timeoutSeconds">Egy lejátszó felső ideje</label>
          ${timeoutOptions(settings.timeoutMs)}
          <div class="hint">Egy beágyazó megnyitására szánt idő. Lassú hosztoknál növelhető.</div>
        </div>
        <div class="field">
          <label for="concurrency">Párhuzamos böngészők</label>
          ${concurrencyOptions(settings.concurrency)}
          <div class="hint">Több szál gyorsabb, de több memóriát és CPU-t használ.</div>
        </div>
      </div>
    </section>

    <section class="card" id="ch03">
      <h2>Szűrés</h2>
      <p class="lead">A hirdetés- és hibavideók kiszűrése, valamint a szigorúbb ellenőrzés.</p>
      <div class="grid">
        <div class="field">
          <label for="minDuration">Minimális hossz (másodperc)</label>
          <input type="number" id="minDuration" name="minDuration" min="10" max="3600" step="10" value="${escapeHtml(settings.minDuration)}">
          <div class="hint">Ennél rövidebb médiát nem ad ki. 180 s kiszűri a 2–3 másodperces hirdetéseket.</div>
        </div>
        <div class="field">
          <label>Szegmens-ellenőrzés</label>
          <label class="check"><input type="checkbox" name="verifySegments"${settings.verifySegments ? ' checked' : ''}>
            <span>Az első szegmens letölthetőségét is ellenőrizze.</span></label>
          <div class="hint">Szigorúbb, de lassabb, és néha jó forrásokat is kiszűrhet. Alapból kikapcsolva.</div>
        </div>
      </div>
    </section>

    <section class="card" id="ch04">
      <h2>Gyorsítótár</h2>
      <p class="lead">Ugyanannak a filmnek a forráslistáját ennyi ideig tárolja, így ismételt indításnál azonnal jön.</p>
      <div class="grid">
        <div class="field">
          <label for="cacheMinutes">Forráslista tárolása</label>
          ${cacheOptions(settings.streamCacheMs)}
          <div class="hint">Mentéskor a régi gyorsítótár törlődik, hogy az új beállítás azonnal érvényesüljön.</div>
        </div>
      </div>
    </section>

    <div class="actions">
      <button class="primary" type="submit">Mentés</button>
      <button class="ghost" type="submit" formaction="/configure/reset" formnovalidate>Alapértelmezések</button>
      <a href="/">Vissza a főoldalra</a>
    </div>
  </form>
  <p class="footer">A beállítások a <code>data/config.json</code> fájlban tárolódnak, és a konténer újraindítása
  után is megmaradnak. A környezeti változók csak az alapértékeket adják. A beállítási oldalt csak a helyi
  hálózatról használd, és ne tedd ki nyilvános internetre.</p>
</main>
</body>
</html>`;
}

module.exports = { renderPage };
