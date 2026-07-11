# GeoTIFF Viewer

Visualizzatore web di GeoTIFF su mappa, containerizzato (docker/podman).
Metti i file in `./data` e li vedi in mappa; le sottocartelle diventano serie
temporali navigabili con una timeline (es. radar meteo, prodotti space weather).

Documentazione:

- **[Guida: build, avvio e dati di prova](docs/guida-avvio.md)** — comandi per
  costruire e lanciare il progetto, generare i dati sintetici (incluse le serie
  space weather), usare dati propri, troubleshooting
- **[Architettura](docs/architettura.md)** — come funziona: ciclo di vita dei
  dati, meccanismi di velocità e fluidità, cache livello per livello, limiti e
  insidie note

## Avvio rapido

```sh
podman compose run --rm sample-data   # (opzionale) genera dati di prova in ./data
podman compose up -d --build
# apri http://localhost:8081
```

I dati di prova includono un DEM, una serie radar meteo e due serie **space
weather** globali a 24 frame orari (irradianza solare TOA in W/m² con il
terminatore giorno/notte che ruota, e TEC ionosferico in TECU con anomalia
equatoriale e una tempesta che cresce e decade). Vengono generati solo se
mancanti.

Con `--region` il generatore produce anche un dataset regionale parametrico
(regione e risoluzione; la generazione lavora a strisce, quindi la RAM non
dipende dalla risoluzione):

```sh
podman compose run --rm sample-data python scripts/make_sample_data.py /data --region europa --res-km 1
podman compose run --rm sample-data python scripts/make_sample_data.py /data --region italia --res-km 0.25
```

Su host Linux con SELinux aggiungi `:z` ai bind mount in `compose.yaml`.

## Come funziona

```
./data (read-only) ──watcher──> api (FastAPI + TiTiler)  ──tile/point──> web (nginx + React/MapLibre)
                                 └─ conversione COG in cache (volume cog-cache)
```

- **`api`** — FastAPI con TiTiler integrato come libreria. Un watcher (polling,
  affidabile anche su bind mount Windows/WSL) osserva `./data`: i GeoTIFF nuovi
  vengono validati e, se non sono già COG, convertiti nel volume `cog-cache`
  (gli originali non vengono mai toccati). Catalogo in memoria, nessun database.
- **`web`** — build React servita da nginx, che fa anche da reverse proxy verso
  l'API. Unica porta esposta: `8080`.

### Convenzioni sui dati

- file `.tif`/`.tiff` alla radice di `./data` → raster singoli
- ogni **sottocartella** → una **serie temporale**; il timestamp si legge dal
  nome file (default `*YYYYMMDD[T_-]HHMM[SS]*`, regex configurabile con
  `TIMESTAMP_REGEX`), altrimenti dalla data di modifica

### Interattività

- **hover**: tooltip con coordinate e valore del pixel, letto client-side da
  geotiff.js via HTTP range request sul COG (nessuna chiamata di rendering al BE)
- **click**: popup con i valori di tutte le bande (endpoint TiTiler `/point`)
- **serie**: timeline con play/pausa/velocità; tutti i frame sono prefetchati
  come layer MapLibre a opacità zero, quindi lo scorrimento è istantaneo
- **isolinee**: overlay vettoriale con etichette sulle linee (intervallo,
  smoothing per dati rumorosi e colore regolabili); nelle serie seguono il
  frame corrente
- stato della vista nell'URL (elemento, banda, colormap, stretch + posizione
  mappa nell'hash): i permalink si possono condividere

## Endpoint principali

| Endpoint | Descrizione |
|---|---|
| `GET /api/catalog` | raster e serie trovati in `./data`, con stato di conversione |
| `GET /api/cog/WebMercatorQuad/tilejson.json?id=…` | tilejson (accetta `bidx`, `rescale`, `colormap_name`, `algorithm=hillshade`) |
| `GET /api/cog/point/{lon},{lat}?id=…` | valori di tutte le bande in un punto |
| `GET /api/cog/info?id=…` · `/api/cog/statistics?id=…` | metadati e statistiche |
| `GET /api/contours?id=…&interval=…` | isolinee vettoriali GeoJSON (opzionali `smooth`, `bidx`) |
| `GET /api/items/{id}/cog` | il COG grezzo (range request, per geotiff.js) |

## Sviluppo con hot reload

```sh
podman compose -f compose.yaml -f compose.dev.yaml up api web-dev
# FE: http://localhost:5173 (vite), API: http://localhost:8000
```

## Variabili d'ambiente (servizio api)

| Variabile | Default | Note |
|---|---|---|
| `DATA_DIR` / `CACHE_DIR` | `/data` / `/cache` | percorsi nel container |
| `TIMESTAMP_REGEX` | vedi `api/app/config.py` | gruppi nominati `Y m d H M S` |
| `WATCH_FORCE_POLLING` | `1` | `0` per usare inotify (solo filesystem nativi) |
