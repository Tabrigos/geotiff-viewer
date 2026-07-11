# Architettura

Come funziona il viewer, livello per livello: componenti, ciclo di vita dei
dati, meccanismi di velocità e fluidità, cache. Per i comandi vedi la
[guida di build e avvio](guida-avvio.md).

## Vista d'insieme

```
                          ┌────────────────────────── container web ───┐
 browser ──── :8081 ────► │ nginx: build React statica + proxy /api/ ──┼──┐
                          └─────────────────────────────────────────────┘  │
                          ┌────────────────────────── container api ───┐   │
 ./data (bind, ro) ─────► │ FastAPI + TiTiler (libreria)               │ ◄─┘
   watcher (polling)      │  ├─ catalogo in memoria                    │
                          │  ├─ ingest → COG nel volume cog-cache      │
                          │  └─ tile/point/info/statistics dinamici    │
                          └─────────────────────────────────────────────┘
```

Due container (`compose.yaml`):

- **`api`** — FastAPI (Python 3.12) con TiTiler integrato come libreria
  (`titiler.core` 0.18.6, pinnata): non un servizio TiTiler separato, ma una
  `TilerFactory` montata sotto `/api/cog` dentro l'app. Un solo worker uvicorn.
- **`web`** — build React (Vite) servita da nginx, che fa anche da reverse
  proxy `/api/` → `api:8000`. Unica porta esposta dello stack: 8081.

La basemap (OSM) è esterna; lo stack non la serve. Nessun database: tutto lo
stato è ricostruibile dal filesystem.

## Ciclo di vita dei dati

1. **Sorgente**: `./data` montata read-only nel container. Convenzioni:
   `.tif`/`.tiff` alla radice = raster singoli; ogni sottocartella = una serie
   temporale, timestamp dal nome file (regex configurabile `TIMESTAMP_REGEX`,
   gruppi `Y m d H M S`; fallback: mtime del file).
2. **Scoperta**: scan completo all'avvio, poi un watcher (`watchfiles`) in
   **polling a 1 s** — gli eventi inotify non attraversano i bind mount
   Windows/WSL e di rete, quindi il polling è il default (`WATCH_FORCE_POLLING`).
3. **Ingest** (`ingest.py`): per ogni file nuovo o modificato,
   - se è già un COG valido (`cog_validate`) viene servito **direttamente
     dall'originale**, nessuna copia;
   - altrimenti viene convertito con rio-cogeo (profilo `deflate`) in
     `/cache` (volume `cog-cache`), con scrittura atomica (`.part` + rename);
   - la conversione si rifà solo se l'originale è più recente della copia
     (confronto mtime). Gli originali non vengono mai toccati.
   L'ingest gira in thread (`asyncio.to_thread`): l'event loop resta libero di
   servire tile mentre converte. Se l'ingest fallisce su un file scritto da
   meno di 60 s si ritenta al refresh successivo (tipico: il watcher ha visto
   il file a metà scrittura).
4. **Catalogo** (`catalog.py`): dict in memoria, id = percorso relativo posix
   dentro `./data` (stabile, usabile negli URL). Ogni frame ha uno stato:
   *pending* (COG non ancora pronto), *ready*, *error*. `/api/catalog` lo
   espone; il FE fa polling ogni 4 s finché ci sono conversioni in corso.

## Backend

- **Sicurezza dei percorsi**: gli endpoint TiTiler non accettano path liberi
  ma solo `?id=` di catalogo (`cog_path_dependency` in `main.py`); un id
  sconosciuto è 404, un frame non pronto è 409.
- **Endpoint** (tutti sotto `/api`): `catalog`, `health`,
  `items/{id}/cog` (COG grezzo con supporto Range),
  `contours` (isolinee vettoriali GeoJSON: `interval`, `smooth`, `bidx`),
  e la famiglia TiTiler sotto `/cog`: `WebMercatorQuad/tilejson.json`,
  `tiles/WebMercatorQuad/{z}/{x}/{y}`, `point/{lon},{lat}`, `info`,
  `statistics`. Parametri di resa: `bidx`, `rescale`, `colormap_name`,
  `algorithm` (es. `hillshade`).
- **Un solo worker**: watcher, ingest e catalogo vivono nel processo. Prima di
  scalare i worker, l'ingest va spostato in un processo dedicato (altrimenti
  ogni worker convertirebbe per conto suo).

## Frontend

- **Selezione di un elemento**: il FE legge `info` e `statistics` (per le
  serie: statistiche del **frame centrale**, così lo stretch resta fisso su
  tutta la serie e i frame non "pompano"), imposta rescale ai percentili 2–98,
  poi chiede un tilejson **per ogni frame** e monta un source+layer raster
  MapLibre per ciascuno.
- **Normalizzazione host**: TiTiler genera gli URL delle tile con l'host che
  vede lui; il FE li riporta a `location.origin` (e nginx passa `$http_host`).
- **Serie temporali**: tutti i frame restano montati con `raster-opacity: 0`;
  MapLibre scarica comunque le tile dei layer trasparenti, quindi lo
  scorrimento della timeline (slider o play, default 2 fps) cambia **solo una
  paint property** — nessuna richiesta di rete, nessun flicker
  (`raster-fade-duration: 0`).
- **Hover**: i valori del tooltip non passano dal BE. `geotiff.js` apre il COG
  via `/api/items/{id}/cog` con HTTP range request, sceglie l'**overview** più
  grossolana che resti più fine della risoluzione mappa corrente (così legge
  pochi byte e il valore è coerente con ciò che TiTiler renderizza) e campiona
  il pixel. La proiezione si ricostruisce dai geokey del file
  (geotiff-geokeys-to-proj4 + proj4): funziona anche con CRS custom senza
  codice EPSG, con valori identici al bit a quelli del BE. Gli eventi
  mousemove sono serializzati "ultimo vince": mai backlog di richieste.
- **Click**: popup con i valori di **tutte le bande** via `/api/cog/point`
  (più le coordinate nel CRS nativo calcolate client-side).
- **Isolinee**: overlay **vettoriale**. Il BE le calcola dal COG con contourpy
  (`/api/contours`: lettura decimata a max 2048 px, smoothing gaussiano
  opzionale per i dati rumorosi, riproiezione in WGS84) e restituisce GeoJSON
  con una MultiLineString per livello; il FE le monta come layer MapLibre
  `line` + `symbol` (etichette lungo la linea, glyph **vendorizzati** nella
  build — nessun font server esterno). Linee GPU anti-aliasate, ogni 5 livelli
  una linea maestra più spessa ed etichettata. Nelle serie l'overlay segue il
  trucco dell'opacità come i raster; solo le etichette usano `visibility`,
  perché i simboli entrano nella collision detection globale anche a opacità
  zero e i frame nascosti sopprimerebbero quelle del frame visibile.
- **Stato nell'URL**: elemento, banda/RGB, colormap, rescale, hillshade,
  opacità in query string; posizione mappa nell'hash (gestita da MapLibre).
  I permalink si possono condividere.

## Perché è veloce

Numeri misurati sui test di carico del 2026-07-10 (dettagli nel log di
progetto), su dataset da 512×512 fino a 5372×5284 px e ~110 MB/file:

| Operazione | Latenza misurata |
|---|---|
| tile (qualunque zoom, qualunque dimensione file) | 23–48 ms |
| 12 frame di una serie richiesti in parallelo | < 1 s |
| point query | ~16 ms |
| range request per l'hover | ~9 ms |

I meccanismi che li producono:

1. **COG + tile dinamiche.** Il layout interno del COG (blocchi tiled +
   overview piramidali precalcolate) fa sì che una tile a qualunque zoom
   richieda la lettura di pochi blocchi: la latenza è **indipendente dalla
   dimensione e dall'estensione del raster**. Per questo non serve alcuna
   pre-generazione di tile né hardware dedicato.
2. **Niente rendering sul mousemove.** L'hover è tutto client-side (range
   request sulle overview): il BE viene toccato solo da tile, point e
   metadata.
3. **Prefetch delle serie a opacità zero.** Il costo di rete si paga una volta
   al caricamento; il play è puro repaint GPU.
4. **Stretch fisso per serie.** Un solo tilejson per frame per tutta la
   sessione di visualizzazione: cambiare frame non invalida nulla.
5. **Cache GDAL nel processo api** (vedi sotto).

## Cache, livello per livello

| Cache | Dove sta | Cosa contiene | Invalidazione |
|---|---|---|---|
| COG convertiti | volume `cog-cache` (`/cache` nel container api) | la copia COG di ogni file che non era già COG, stessa alberatura di `./data` | rigenerata se l'originale ha mtime più recente; sopravvive al riavvio dei container; si svuota con `podman volume rm` |
| blocchi raster GDAL | RAM del processo api | blocchi decompressi dei COG letti di recente | LRU, tetto `GDAL_CACHEMAX=128` MB |
| VSI cache GDAL | RAM del processo api | pagine di I/O su file | LRU, tetto `VSI_CACHE_SIZE=64` MB (`GDAL_DISABLE_READDIR_ON_OPEN=EMPTY_DIR` evita anche gli scan di directory all'apertura) |
| catalogo | RAM del processo api | elenco raster/serie, stato ingest, bounds, band count | ricostruito da scan a ogni avvio e a ogni evento del watcher; nessuna persistenza |
| isolinee | RAM del processo api (LRU, 256 voci) | il GeoJSON **già serializzato** per (file, banda, intervallo, smooth) — la risposta in cache non paga la ri-serializzazione (~15–20 ms; a freddo 1–2 s a frame) | il mtime del file fa parte della chiave; si svuota al riavvio |
| tile MapLibre | RAM del browser | tile PNG di **tutti** i frame montati (è il prefetch delle serie) | gestita da MapLibre per source; si svuota cambiando elemento o parametri di resa |
| PixelReader geotiff.js | RAM del browser (una `Map` per frame) | header/IFD del COG parsati una volta; i pixel si leggono a range request di pochi KB | eliminato quando il frame esce dalla selezione |
| HTTP | — | le **tile non hanno `Cache-Control`/`ETag`** (il browser applica euristiche; una cache HTTP esplicita è un miglioramento possibile); il **COG grezzo** ha `ETag`, `Last-Modified` e `Accept-Ranges` (206 Partial Content); gzip nginx solo su json/js/css (le PNG sono già compresse) | — |

Non c'è una cache di tile server-side: ogni GET di tile viene renderizzata al
volo. Con le latenze misurate (23–48 ms) non è il collo di bottiglia.

## Limiti noti e direzioni di scala

- **Un solo worker uvicorn**; ingest in-process → prima di scalare, ingest in
  un processo dedicato e poi `--workers N`.
- **Catalogo in memoria**: dimensionato per cartelle di centinaia di file, non
  per archivi enormi; oltre, serve un DB/indice.
- **Nessuna autenticazione**: pensato per rete locale/demo.
- **Basemap esterna** (OSM): serve connettività; lo slot per una basemap
  self-hosted è previsto nel compose.
- **Quick win possibili**: `Cache-Control` sulle tile; cache tile server-side
  se mai si andasse su Internet con molti utenti.

## Insidie note (imparate sul campo)

- Il tilejson di TiTiler genera URL con l'host della richiesta: il FE li
  normalizza a `location.origin`, nginx deve passare `$http_host`.
- **Non passare `minzoom` ai source raster MapLibre**: sotto quel livello
  MapLibre non chiede tile e il raster sparisce agli zoom bassi (oltre
  `maxzoom` invece fa overzoom client-side, va tenuto).
- nginx risolve il DNS di `api` **una sola volta all'avvio**: se ricrei il
  container api, riavvia anche web (`podman compose restart web`) o avrai 502.
- Gli eventi inotify non attraversano i bind mount Windows→WSL: watcher in
  polling (default).
- Le wheel manylinux di rasterio su `python:slim` richiedono `libexpat1` (già
  nel Dockerfile).
