# Guida: build, avvio e dati di prova

Comandi operativi per costruire il progetto, avviarlo e generare i dati
sintetici. Per il "come funziona" vedi l'[architettura](architettura.md).

## Prerequisiti

- **podman** con provider compose (testato con `podman compose` su Windows +
  WSL) oppure docker/docker-compose: i file compose sono standard.
- Nient'altro: Python, Node e tutte le dipendenze vivono nei container.
- Su host Linux con SELinux: aggiungi `:z` ai bind mount in `compose.yaml`.

## Build e avvio (produzione)

```sh
podman compose up -d --build
# apri http://localhost:8081
```

`--build` ricostruisce le immagini se i sorgenti sono cambiati (le build sono
cachate per layer: se non è cambiato nulla è quasi istantaneo). La porta host
è **8081** (la 8080 è occupata da orbitview su questa macchina; si cambia in
`compose.yaml`).

Comandi utili:

```sh
podman compose ps                  # stato dei container
podman compose logs -f api         # log di watcher/ingest/tiler
podman compose restart web         # necessario dopo aver ricreato api (vedi sotto)
podman compose down                # ferma tutto (i volumi restano)
```

⚠ **Se ricrei il container `api`** (per una modifica al codice BE), **riavvia
anche `web`**: nginx risolve il DNS di `api` solo all'avvio e risponderebbe
502 finché non riparte.

### Smoke test

```sh
curl http://localhost:8081/api/health     # {"status":"ok"}
curl http://localhost:8081/api/catalog    # elenco raster/serie con stato ingest
```

## Dati sintetici

Il generatore (`api/scripts/make_sample_data.py`) gira come servizio one-shot
del compose (profilo `tools`):

```sh
podman compose run --rm sample-data
```

Genera in `./data`, **solo se mancanti** (non tocca mai file esistenti):

| Dataset | Contenuto |
|---|---|
| `dem.tif` | DEM 512×512 @30 m, UTM 32N (area Milano) |
| `radar/` | serie radar meteo, 12 frame ogni 10 min, 256×256 (Nord Italia) |
| `irradianza/` | **space weather**: irradianza solare TOA globale (W/m²), 24 frame orari, 1440×720 @0.25° — S₀·cos(SZA) con la declinazione vera della data; il terminatore giorno/notte fa il giro completo nelle 24 h |
| `tec/` | **space weather**: TEC ionosferico globale (TECU), 24 frame orari, 1440×720 @0.25° — lato giorno con picco alle 14 locali, anomalia di ionizzazione equatoriale a ±13° di latitudine magnetica, tempesta sul Nord America che cresce e decade intorno alle 15 UTC (picco ~86 TECU) |

Resa consigliata per le serie space weather: `inferno` con stretch 0–1361 per
l'irradianza, `viridis` 0–90 per il TEC.

Con `--region` genera **anche** un dataset regionale parametrico (questo sì
sovrascrive l'omonimo esistente):

```sh
podman compose run --rm sample-data python scripts/make_sample_data.py /data --region italia --res-km 0.25
podman compose run --rm sample-data python scripts/make_sample_data.py /data --region europa --res-km 1
```

produce `dem_<regione>.tif` e `radar_<regione>/` (12 frame). La generazione
lavora a strisce di righe, quindi la RAM non dipende dalla risoluzione scelta.

Note operative:

- **Rigenerare un dataset base**: cancella il file/cartella da `./data` e
  rilancia `podman compose run --rm sample-data`.
- **Dopo una modifica allo script**: l'immagine va ricostruita —
  `podman compose build sample-data`.
- Se lo stack è su, il watcher vede i file nuovi entro ~1 s e li converte in
  COG da solo; il FE aggiorna il catalogo ogni 4 s finché ci sono conversioni
  in corso. Non serve riavviare niente.

## Usare dati propri

Copia i GeoTIFF in `./data` (qualunque cosa rasterio sappia leggere, CRS
custom inclusi):

- file alla radice → raster singoli;
- una **sottocartella** → una **serie temporale**; il timestamp si legge dal
  nome file (default `*YYYYMMDD[T_-]HHMM[SS]*`, regex configurabile con
  `TIMESTAMP_REGEX`), altrimenti dalla data di modifica;
- i file già in formato COG vengono serviti direttamente, gli altri convertiti
  in una cache dedicata (volume `cog-cache`): gli originali non vengono mai
  modificati;
- se un file compare nel catalogo con `error`, guarda `podman compose logs api`;
  un errore su un file appena copiato si ritenta da solo (tipico: ingest
  partito a metà scrittura).

## Sviluppo con hot reload

```sh
podman compose -f compose.yaml -f compose.dev.yaml up api web-dev
# FE: http://localhost:5173 (vite dev server), API diretta: http://localhost:8000
```

- il codice di `api/app` è montato nel container e uvicorn gira con
  `--reload`: le modifiche Python si applicano al salvataggio;
- `web/` è montato nel container node (vite dev server con HMR);
  `node_modules` sta in un volume dedicato, non sul filesystem host;
- in dev non c'è nginx: il proxy `/api` lo fa vite (`VITE_API_PROXY`).

## Risoluzione problemi

| Sintomo | Causa e rimedio |
|---|---|
| 502 su `/api` dopo un rebuild | nginx ha in cache il vecchio IP di api → `podman compose restart web` |
| un file copiato in `./data` non compare | guarda `podman compose logs -f api`; il watcher è in polling a 1 s, l'ingest parte da solo; se lo stato è `error` il messaggio è nel catalogo e nei log |
| il raster sparisce agli zoom bassi | non passare `minzoom` al source MapLibre (già gestito nel FE) |
| errore rasterio/GDAL su import nel container | serve `libexpat1` su `python:slim` (già nel Dockerfile) |
| permessi sui bind mount (Linux) | SELinux: aggiungi `:z` ai volumi in `compose.yaml` |

## Variabili d'ambiente (servizio api)

| Variabile | Default | Note |
|---|---|---|
| `DATA_DIR` / `CACHE_DIR` | `/data` / `/cache` | percorsi nel container |
| `TIMESTAMP_REGEX` | vedi `api/app/config.py` | gruppi nominati `Y m d H M S` |
| `WATCH_FORCE_POLLING` | `1` | `0` per usare inotify (solo filesystem nativi) |
