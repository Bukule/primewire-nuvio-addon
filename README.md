# PrimeWire – Nuvio / Stremio kiegészítő

Saját gépen (vagy otthoni szerveren) futtatható kiegészítő, amely a **primewire.mov** oldalon
található filmek forrásait jeleníti meg a **Nuvio** (és a Stremio) számára, majd a kiválasztott
linket lejátszható HLS-/MP4-folyammá alakítja.

**Verzió: 2.3.0** – Docker image: `primewire-nuvio-addon:2.3.0`, konténer: `primewire-2.2`.

## Mit tud

- **Katalógus**: PrimeWire filmek böngészése (műfaj- és „Új filmek” szűrővel), 30 film / oldal.
- **Keresés**: cím alapján (filmre és sorozatra külön katalógusban). A találatokat a Cinemeta
  kereső adja, és csak azok jelennek meg, amelyek valóban léteznek a PrimeWire-en (IMDb-,
  illetve ha az nincs, TMDB-azonosító alapján ellenőrizve). A PrimeWire saját keresője
  bejelentkezés nélkül `401`-et ad, ezért nem azon keresünk.
- **Adatlap**: borító, háttérkép, leírás, év, műfajok, játékidő.
- **Források**: a film PrimeWire-linkjei (Filemoon, Voe, Dood, Streamtape, Mixdrop, Vidmoly,
  Streamwish, Luluvdoo, Savefiles, …) a Nuvio forráslistájában, felbontás szerint rendezve.
  Szolgáltatónként alapból két tükör jelenik meg, hogy az egyik hibája esetén is legyen
  működő lehetőség.
- **Lejátszás**: a kiválasztott beágyazó lejátszóból kinyert közvetlen HLS/MP4 folyam a
  kiegészítő saját relay-én keresztül megy a Nuviónak, a böngésző kérésének teljes
  fejléc-együttesével (`Referer`, `Origin`, `Cookie`, `Accept-Language`, `Sec-Fetch-*`, …),
  így a Nuvio beépített lejátszója indítja.
- **Beállítások böngészőből**: a `/configure` oldalon előbeállításokkal (Gyors,
  Kiegyensúlyozott, Maximum) és egyedi értékekkel szabályozható a tükrök száma, az
  időkeret, a párhuzamosság, a szűrés és a gyorsítótár.
- **Tartalék**: ha egy forrás sem oldható fel, a lista legfeljebb három „Megnyitás
  böngészőben” bejegyzést ad – ezek külső lejátszóban nyílnak meg.
- Stremio/Nuvio `tt…` azonosítójú filmekhez és sorozatokhoz is ad forrást
  (`tt0944947:1:1` formátumban), tehát a Cinemeta-katalógusból indítva is működik.

## Indítás Dockerrel

1. Töltsd le ezt a mappát, majd a benne lévő `compose.yaml` mellett futtasd:

   ```sh
   docker compose up -d --build
   ```

2. A Nuvio kiegészítő-beállításainál add hozzá az **elsődleges, csak linkes** manifestet:

   ```
   http://127.0.0.1:17007/lite/manifest.json
   ```

   Ez jelenik meg **PrimeWire** néven, fogaskerék ikonnal. A teljes, katalógusos változat
   külön, `PrimeWire (katalógus)` néven érhető el: `http://127.0.0.1:17007/manifest.json`.

3. A Nuvio saját katalógusából indíts filmet/sorozatot; a források között a **PrimeWire**
   bejegyzéseket keresd. A csak linkes manifestnek nincs saját katalógusa.

Az image a Google Chrome-ot telepíti (a Debian-féle Chromiumból hiányzik a H.264/AAC, ami
nélkül a beágyazó lejátszók el sem indulnak), ezért ~1,3 GB. Az állapot a
`http://127.0.0.1:17007/api/health` címen ellenőrizhető, a konténer (`primewire-2.2`) naplója
a `docker compose logs -f` paranccsal.

## Beállítások böngészőből (`/configure`)

A kiegészítőnek saját beállítási oldala van, így nem kell a `compose.yaml`-t szerkeszteni:

```
http://127.0.0.1:17007/configure
```

A Nuvio addonlistájában a **PrimeWire** mellett megjelenő **fogaskerék** is ezt nyitja
(a csak linkes manifestnél a `/lite/configure` címet; ugyanaz az oldal).

Tévéről, telefonról a gép LAN-címével:

```
http://192.168.1.50:17007/configure
```

Az oldalon négy előbeállítás (**10 mp alatt**, **Gyors**, **Kiegyensúlyozott**,
**Maximum**) és négy szakasz (Források, Sebesség, Szűrés, Gyorsítótár) található. A
**Kiegyensúlyozott** alapból 4 működő forrás után visszatér (mért: ~7,5–12 másodperc,
2 tükör/hoszt), a **10 mp alatt** pedig 9,5 másodperces kerettel, 2 tükör/hoszttal és
3 forrásos céllal dolgozik (mért: 7,3–9,0 másodperc, 3 forrás). A lassabb hosztok (Filemoon,
Dood, Mixdrop, Vinovo) 17–39 másodperc alatt oldódnak fel, ezért a rövid keretből
kimaradnak. A mentett értékek a `data/config.json` fájlba kerülnek, ezért a konténer
újraindítása után is megmaradnak. A `compose.yaml`-ban megadott környezeti változók csak az
**alapértékeket** adják; a `/configure` oldalon mentett értékek felülírják őket. Mentéskor
a forrás-gyorsítótár törlődik, így a következő forráskérés már az új beállításokkal indul.

| Beállítás | Mit csinál |
| --- | --- |
| Tükrök szolgáltatónként | Egy szolgáltatótól hány forrás jelenjen meg (1–4). 2 = `Voe` és `Voe 2`. |
| Vizsgált linkek felső határa | Egy filmnél legfeljebb hány PrimeWire-linket próbál feloldani. |
| Célforrások száma | Ha ennyi működő forrás összegyűlt, azonnal visszatér, és nem várja meg a lassú hosztokat. `0` = kikapcsolva. |
| Felbontásonkénti találatok | Felbontásonként legfeljebb ennyi forrás (0 = ki, 1–3). Bekapcsolva a lista a legnagyobbtól a legkisebbig rendeződik, és a Célforrások száma helyett ez a cél érvényesül. |
| Teljes időkeret | A feloldás felső ideje; `0` = korlátlan. 30 s a kiegyensúlyozott. |
| Egy lejátszó felső ideje | Egy beágyazó megnyitására szánt idő. |
| Párhuzamos böngészők | Egyszerre futó headless Chrome példányok száma. |
| Minimális hossz | Ennél rövidebb videót (hirdetés, elõzetes) nem ad ki. |
| Szegmens-ellenőrzés | Az elsõ szegmens letölthetõségét is ellenőrzi (szigorúbb, lassabb). |
| Forráslista tárolása | A gyorsítótár ideje; `Nincs gyorsítótár` esetén minden kérés frissen old fel. |

A PrimeWire gyakran ugyanazt a filmet 1080p és 720p (néha 480p/360p) változatban is
listázza. A **Felbontásonkénti találatok** beállítással a kiegészítő tovább keres, és
minden elérhető felbontásból a legjobbakat tartja meg, a legnagyobbtól a legkisebbig.
Nagyobb értékhez érdemes a **Vizsgált linkek felső határát** és a **Teljes időkeretet** is
növelni, különben a lassabban feloldható alsóbb felbontású linkek kimaradhatnak.

A `data` mappa a `compose.yaml` mellett jön létre; a `config.json` mentése/áthelyezése
megőrzi a beállításokat. A beállítási oldalt csak a helyi hálózatról használd.

### Elsődleges manifest: PrimeWire (csak linkek)

Ez a Nuvio addonlistájában **PrimeWire** néven jelenik meg, és ez a javasolt telepítés,
ha a Nuvio saját katalógusát használod:

```
http://192.168.1.50:17007/lite/manifest.json
```

Csak a `stream` erőforrást tartalmazza, katalógus és meta nélkül. A fogaskerék a
`/lite/configure` oldalt nyitja. Fontos: a Nuvio a megadott címhez hozzáfűzi a
`/manifest.json`-t, ezért a címnek ezzel kell végződnie – a `/manifest-lite.json` forma
emiatt 404-et ad. A `/manifest.json?lite=1` is ugyanezt adja.

A teljes, katalógusos változat neve **PrimeWire (katalógus)**, és a `/manifest.json`
címen érhető el; ez nem szükséges a lejátszáshoz.

### Használat tévén vagy másik gépen

A kiegészítő a relay-linkekhez automatikusan azt a címet használja, amelyen a Nuvio a
`manifest.json`-t kérte, ezért elég a gép LAN-IP-címét megadni a Nuvióban:

```
http://192.168.1.50:17007/lite/manifest.json
```

Ha a kiegészítő fordított proxy mögött fut, vagy a cím nem abból származtatható, állítsd be
kifejezetten a `compose.yaml` melletti `.env` fájlban:

```dotenv
PRIMEWIRE_ADDON_URL=http://192.168.1.50:17007
```

Portmódosításnál a `ports` és az `ADDON_URL` értékét is írd át.

## Futtatás Docker nélkül (Windows/Linux, Chrome-mal)

```sh
npm install
set CHROME_PATH=C:\Program Files\Google\Chrome\Application\chrome.exe   # Windowson
export CHROME_PATH=/usr/bin/chromium                                      # Linuxon
set ADDON_URL=http://127.0.0.1:7001
npm start
```

A `CHROME_PATH` kötelező, ha nem a Docker-image-et használod: a `playwright-core` nem tölt le
böngészőt, a meglévő Chrome-ot vezérli. Fontos, hogy H.264/AAC-képes böngésző legyen (Google
Chrome vagy Chrome-for-Testing), mert a Debian-féle `chromium` kodekek nélkül a legtöbb
beágyazó lejátszó el sem indul – ezért épül a Docker-image is a Google Chrome-ra.

## Beállítások (környezeti változók)

A táblázat értékei csak az **alapértékek**. A `/configure` oldalon mentett beállítások
felülírják őket; a környezeti változókat akkor érdemes használni, ha a beállítási oldal
nélkül, pl. automatizált telepítésnél akarod rögzíteni az értékeket.

| Változó | Alapérték | Leírás |
| --- | --- | --- |
| `PORT` | `7001` | A szerver portja (Dockerben `7000`). |
| `ADDON_URL` | – | A kiegészítő kifelé látszó címe. Üresen hagyva a kérés `Host` fejlécéből számol, így LAN-on automatikusan jó. |
| `CONFIG_PATH` | `data/config.json` | A `/configure` oldal által mentett beállítások fájlja (Dockerben `/app/data/config.json`). |
| `CHROME_PATH` | – | A Chrome/Chromium futtatható fájlja. |
| `PRIMEWIRE_BASE` | `https://primewire.mov` | Ha a domain változik, itt írható át. |
| `RESOLVE_TIMEOUT_MS` | `18000` | Egy beágyazó lejátszó feloldásának felső korlátja. |
| `RESOLVE_CONCURRENCY` | `8` | Egyszerre vizsgált lejátszók száma. |
| `RESOLVE_LIMIT` | `30` | Egy filmnél legfeljebb ennyi egyedi linket próbál feloldani. |
| `RESOLVE_BUDGET_MS` | `30000` | A linkfeloldás teljes időkerete (embed-címek + lejátszók). `0` = korlátlan. |
| `RESOLVE_PER_HOST` | `2` | Egy szolgáltatótól legfeljebb ennyi forrás jelenjen meg (két lehetőség ugyanarra a linkre). |
| `TARGET_STREAMS` | `4` | Ennyi működő forrás után azonnal visszatér, nem várja meg a lassú hosztokat. `0` = kikapcsolva. |
| `PER_RESOLUTION` | `0` | Felbontásonként legfeljebb ennyi forrás (0 = ki, 1–3). Bekapcsolva a `TARGET_STREAMS` helyett ez a cél. |
| `MIN_MEDIA_SECONDS` | `180` | Ennél rövidebb médiát (hirdetés, elõzetes, hibavideó) nem ad ki forrásként. |
| `VERIFY_SEGMENTS` | `0` | `1` esetén az elsõ szegmens letölthetõségét is ellenõrzi (lassabb, de szigorúbb). |
| `STREAM_CACHE_MS` | `600000` | Egy film forráslistájának gyorsítótárazása. |
| `WARM_BROWSER` | `1` | `0` esetén indításkor nem indítja el a böngészőt. |
| `RELAY_LIFETIME_MS` | `2700000` | A relay-bejegyzések élettartama. |

## Több forrás megjelenítése

A kiegészítő alapból legfeljebb 30 egyedi linket vizsgál, és a keresésre 30 másodpercet
szán. Szolgáltatónként alapból **két** forrás kerül a listára (`PrimeWire · Voe` és
`PrimeWire · Voe 2`), így ha az egyik tükör halott vagy hibás videót ad, a másik még
használható. A **Célforrások száma** (alapból 4) miatt viszont már akkor visszatér, ha
összegyűlt 4 működő forrás, ezért a tipikus válaszidő 7–10 másodperc. Ha a teljes
listát szeretnéd (akár 10+ forrás), állítsd a célforrásokat `0`-ra, és növeld a
**Teljes időkeretet**; vagy használd a **Maximum** előbeállítást. Haladó esetben a
környezeti változókkal is megadható:

```dotenv
RESOLVE_LIMIT=40
RESOLVE_BUDGET_MS=40000
RESOLVE_PER_HOST=3
TARGET_STREAMS=0
```

A `RESOLVE_BUDGET_MS=0` korlátlan várakozást jelent (minden linket megpróbál, akár egy percig
is). Fontos, hogy a Nuvio is várjon ennyit: **Beállítások → Lejátszás → Stream Selection
Timeout** értékét állítsd `Unlimited`-re (vagy legalább az időkeret fölé), különben a Nuvióban
nem jelennek meg a lassabban feloldott linkek.

A PrimeWire `api/v1/l/` végpontja párhuzamos kérésekre `403`-mal válaszol, ezért a
kiegészítő az embed-címeket egyszerre csak egyesével kéri le (hiba esetén újrapróbálja),
a lejátszók feloldását viszont már közben, nyolc szálon végzi. Ezért a sok link elsősorban
időkeret kérdése, nem párhuzamosságé.

Ugyanabból a szolgáltatóból (pl. több Voe-tükörből) alapból **kettő** forrás kerül a listára,
mégpedig a legjobb felbontásúak. A kiegészítő a már feloldott szolgáltató további tükreit
addig oldja fel, amíg kettő működőt nem talál; a halott, hibás vagy túl rövid videót adó
tükröket kihagyja.

## 10 másodperces keresés

A **Kiegyensúlyozott** előbeállítás alapból 4 működő forrás után visszatér; a mért
válaszidő így ~7,5–12 másodperc (2 tükör/hoszt). A **10 mp alatt** előbeállítás
9,5 másodperces kerettel, 2 tükör/hoszttal és 3 forrásos céllal dolgozik: mért
7,3–9,0 másodperc, 3 forrás. Ennek oka, hogy egy gyors hoszt feloldása is 4–8 másodperc (az oldal
megnyitása, a lejátszás elindítása és a hossz ellenőrzése miatt), a
Filemoon/Dood/Mixdrop/Vinovo pedig 17–39 másodperc, vagy egyáltalán nem indul el.
A PrimeWire `/api/v1/l/` végpontja a párhuzamos kéréseket `403`-mal utasítja el,
ezért az embed-címeket sorban kell lekérni; ezért nem lehet a linkek számának
növelésével tetszőlegesen felgyorsítani.

Ha 10 másodperc alatt **több** forrás kell, ahhoz mélyebb változtatás szükséges:
- a gyakori hosztokhoz (Voe, Streamtape, Streamwish, Luluvdoo) közvetlen HTTP-s
  feloldó a Chrome helyett (a legtöbb nyereség, de hosztonként karbantartandó);
- előre feloldás a film adatlapjának megnyitásakor, háttérben, hogy a lejátszásnál
  már gyorsítótárból jöjjön a lista;
- tartós böngésző-profil a Cloudflare-challenge-ek elkerülésére.

A gyakorlatban a legjobb kompromisszum a **10 mp alatt** (3 forrás, 7,3–9 s) vagy a
**Kiegyensúlyozott** (4 forrás, ~7,5–12 s) és a 10 perces gyorsítótár: az első indítás
néhány másodperc, a következő azonnali. Ha teljes listát szeretnél, állítsd a
**Célforrások száma** értéket `0`-ra.

## Hogyan működik

1. **Katalógus/keresés**: a `/filter` lista, illetve a Cinemeta kereső + PrimeWire `api/v1/s`
   ellenőrzés.
2. **Források**: `GET /api/v1/s?type=movie&s_id=…` (saját katalógus), `&imdb=tt…` vagy
   `&tmdb=…` (Cinemeta-adatlap) adja a szerverlistát. Ha az IMDb-azonosítóra nincs találat
   (a PrimeWire néhány címet csak TMDB-kulccsal tárol), a kiegészítő a Cinemeta
   `moviedb_id` mezőjéből nyert TMDB-azonosítóval próbálja újra.
3. **Linkfeloldás**: `GET /api/v1/l/?key=…` adja a beágyazó URL-t (Filemoon, Voe, …).
   A záró perjel szándékos: ezen az úton nem fut bele a Cloudflare botvédelembe.
4. **Videó kinyerése**: a beágyazó oldalt headless Google Chrome nyitja meg, a „Kattints a
   lejátszás gombra…” jellegű emberi ellenőrzést néhány kattintással átlépi, majd elkapja a
   `.m3u8`/`.mp4` válaszokat a hozzájuk tartozó (teljes) fejléc-együttessel. Minden jelöltet
   ellenőriz: a HLS-playlist szegmenseinek összhossza, illetve az MP4 `mvhd`-je alapján
   kiszûri a 2–3 másodperces hirdetés- és hibavideókat, a HTML-t válaszoló linkeket pedig
   eleve nem fogadja el. Titkosított HLS-nél a kulcs elérhetőségét is ellenőrzi.
5. **Relay**: a playlistet átírja a saját `/asset/…` címeire, a szegmenseket és kulcsokat a
   felvett fejlécekkel tölti le, így a Nuvio lejátszója közvetlenül tudja lejátszani. Ha egy
   forrás HTML-t ad vissza (pl. lejárt token), a relay újra feloldja, és csak akkor ad hibát,
   ha az sem sikerül.

## Korlátok

- Sok PrimeWire-link halott („link doesnt exist”), illetve a Dood/Mixdrop/Vidmoly
  beágyazók Cloudflare-védelme miatt nem oldhatók fel – ezek kimaradnak.
- A 2–3 másodperces hirdetés- vagy hibavideók nem kerülnek a listára: a kiegészítő a
  HLS-playlist hosszát (a szegmensek összegét) és az MP4 `mvhd`-jét ellenőrzi
  (`MIN_MEDIA_SECONDS`).
- A Streamwish néha olyan fake HLS-playlistet ad, amelynek „szegmensei” TikTok-hirdetésképek
  (PNG). Ezek hossza hihető, ezért a hossz-ellenőrzés átengedné; a kiegészítő az elsõ
  szegmens content-type-ját és fájl-magicjét is megnézi, és a képi szegmenseket eldobja.
  A valódi Streamwish-forrás emiatt néha 17–20 másodperc alatt oldódik fel, ezért a
  10 mp-es módban kimaradhat; ilyenkor a Kiegyensúlyozott/Maximum használható.
- Az első forráslekérés egy filmnél a beállított időkeretig (alapból kb. 30 másodperc)
  tarthat; utána 10 percig gyorsítótárból megy. A lassabb beágyazók (pl. I Play Rocky
  CAM-forrásai) ilyenkor kimaradhatnak.
- A videó-tokenek lejárnak (jellemzően néhány óra); a relay ilyenkor automatikusan újra felold.
- A PrimeWire saját keresője bejelentkezés nélkül `401`-et ad, ezért megy a keresés a
  Cinemeta + IMDb-ellenőrzés útvonalon.
- Sorozatokhoz csak forrás tartozik (saját adatlap nélkül); a filmek teljes értékűek.

## Végpontok

- `GET /manifest.json` (**PrimeWire (katalógus)**), `GET /lite/manifest.json` (**PrimeWire**)
- `GET /lite/stream/…` – a lite manifesthez tartozó stream-útvonal
- `GET /catalog/movie/primewire-movies.json` (`skip`, `genre`)
- `GET /catalog/movie/primewire-new.json` (`skip`)
- `GET /catalog/movie/primewire-search/search=…json`
- `GET /meta/movie/pw:<id>-<slug>.json`
- `GET /stream/movie/pw:<id>-<slug>.json`, `GET /stream/movie/tt<id>.json`,
  `GET /stream/series/tt<id>:<évad>:<epizód>.json`
- `GET /media/…`, `GET /asset/…` – relay
- `GET /configure`, `GET /lite/configure`, `POST /configure`, `POST /configure/reset` – beállítási oldal (a Nuvio fogaskereke a `/lite/configure` címet nyitja)
- `GET /api/config` – a jelenlegi beállítások JSON-ban
- `GET /api/health`

## Önteszt

```sh
set CHROME_PATH=C:\Program Files\Google\Chrome\Application\chrome.exe
node check.js tt1375666
```

A szkript elindítja a szervert a 7099-es porton, lekéri egy film forráslistáját, ellenőrzi a
playlist- és szegmens-továbbítást, majd opcionálisan egy sorozat-epizódot is kipróbál.

A relay böngésző nélkül is ellenőrizhető:

```sh
node relay-test.js
```

## Jogi megjegyzés

A kiegészítő nem tárol és nem terjeszt tartalmat: a PrimeWire által közzétett linkeket jeleníti
meg és továbbítja a saját hálózatodon belül. A használatért és a letöltött tartalmakért a
felhasználó felel.

