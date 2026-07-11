"""Genera dati di esempio sintetici.

Sempre (solo se mancanti):
- dem.tif      DEM 512x512 @30 m (UTM 32N, area Milano)
- radar/       serie radar 12 frame 256x256 (Nord Italia)
- irradianza/  serie space weather: irradianza solare TOA globale (W/m²),
               24 frame orari — il terminatore giorno/notte fa il giro completo
- tec/         serie space weather: TEC ionosferico globale (TECU), 24 frame
               orari — anomalia equatoriale + tempesta che cresce e decade

Con --region (opzionale, non rigenera i dataset base):
- dem_<regione>.tif    DEM a scala regione (EPSG:4326, --res-km, default 1 km)
- radar_<regione>/     serie radar 12 frame a scala regione

La generazione lavora a strisce di righe: la RAM resta costante a qualunque
risoluzione. Uso:
    python make_sample_data.py /data --region europa --res-km 1
"""

import argparse
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import rasterio
from rasterio.transform import from_origin
from rasterio.windows import Window

REGIONS = {
    "italia": (6.5, 35.3, 18.6, 47.2),   # W, S, E, N
    "europa": (-11.0, 34.0, 32.0, 71.0),
}
T0 = datetime(2026, 7, 10, 12, 0)
STRIP = 512  # righe per blocco


def ridge(p0, p1, n, sigma, amp):
    """catena montuosa: gaussiane lungo il segmento p0->p1 (coordinate 0-1)"""
    return [
        (p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t, sigma, amp)
        for t in np.linspace(0, 1, n)
    ]


# rilievi in coordinate normalizzate della bbox regione (Y=0 è il nord)
DEM_FEATURES = {
    "italia": (
        ridge((0.06, 0.12), (0.32, 0.05), 10, 0.030, 900)     # alpi ovest
        + ridge((0.32, 0.05), (0.58, 0.09), 9, 0.028, 800)    # alpi est
        + ridge((0.24, 0.22), (0.52, 0.52), 12, 0.020, 550)   # appennino nord
        + ridge((0.52, 0.52), (0.72, 0.74), 9, 0.018, 480)    # appennino sud
        + ridge((0.15, 0.60), (0.17, 0.74), 5, 0.020, 350)    # sardegna
        + ridge((0.55, 0.90), (0.68, 0.88), 6, 0.018, 500)    # sicilia
    ),
    "europa": (
        ridge((0.40, 0.66), (0.58, 0.64), 12, 0.012, 850)     # alpi
        + ridge((0.23, 0.76), (0.33, 0.77), 7, 0.008, 600)    # pirenei
        + ridge((0.75, 0.60), (0.84, 0.70), 8, 0.010, 500)    # carpazi
        + ridge((0.40, 0.32), (0.62, 0.08), 10, 0.015, 650)   # scandinavia
        + ridge((0.63, 0.72), (0.70, 0.80), 6, 0.008, 400)    # dinaridi
        + ridge((0.55, 0.74), (0.62, 0.82), 6, 0.008, 350)    # appennini
        + [(0.15, 0.83, 0.040, 300)]                          # meseta iberica
    ),
}

# celle radar: (cx0, cy0, dx, dy, sigma, ampiezza), posizione = cx0 + dx*t
RADAR_CELLS = {
    "italia": [
        (0.10, 0.15, 0.55, 0.45, 0.10, 55),
        (0.02, 0.40, 0.75, 0.20, 0.06, 42),
        (0.35, 0.05, 0.30, 0.65, 0.05, 38),
        (0.20, 0.75, 0.50, 0.05, 0.07, 35),
    ],
    "europa": [
        (0.05, 0.30, 0.55, 0.15, 0.060, 55),  # fronte atlantico
        (0.15, 0.60, 0.45, -0.10, 0.080, 45),
        (0.40, 0.15, 0.35, 0.25, 0.050, 40),
        (0.55, 0.75, 0.30, -0.05, 0.070, 38),  # mediterraneo
        (0.30, 0.45, 0.40, 0.10, 0.040, 50),
    ],
}


def write_field(path: Path, bbox, res_km, gaussians, base=0.0, noise=0.0,
                floor=None, nodata=None, seed=0):
    """Raster = base + somma di gaussiane + rumore, scritto a strisce."""
    west, south, east, north = bbox
    res = res_km / 111.0  # gradi di latitudine per pixel
    width = round((east - west) / res)
    height = round((north - south) / res)
    transform = from_origin(west, north, res, res)
    rng = np.random.default_rng(seed)
    X = ((np.arange(width, dtype=np.float32) + 0.5) / width)[None, :]
    path.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(
        path, "w", driver="GTiff", height=height, width=width, count=1,
        dtype="float32", crs="EPSG:4326", transform=transform, nodata=nodata,
    ) as dst:
        for r0 in range(0, height, STRIP):
            r1 = min(r0 + STRIP, height)
            Y = ((np.arange(r0, r1, dtype=np.float32) + 0.5) / height)[:, None]
            z = np.full((r1 - r0, width), base, dtype=np.float32)
            for cx, cy, s, a in gaussians:
                z += a * np.exp(-(((X - cx) ** 2 + (Y - cy) ** 2) / (2 * s * s)))
            if noise:
                z += rng.standard_normal(z.shape, dtype=np.float32) * noise
            if floor is not None:
                z[z < floor] = nodata if nodata is not None else 0.0
            dst.write(z, 1, window=Window(0, r0, width, r1 - r0))
    return width, height


def make_region(root: Path, region: str, res_km: float) -> None:
    w, h = write_field(root / f"dem_{region}.tif", REGIONS[region], res_km,
                       DEM_FEATURES[region], base=60.0, noise=12.0, seed=3)
    print(f"scritto dem_{region}.tif ({w}x{h} @{res_km}km)")
    for i in range(12):
        t = i / 11
        cells = [(cx0 + dx * t, cy0 + dy * t, s, a)
                 for cx0, cy0, dx, dy, s, a in RADAR_CELLS[region]]
        name = (T0 + timedelta(minutes=10 * i)).strftime("radar_%Y%m%d%H%M.tif")
        w, h = write_field(root / f"radar_{region}" / name, REGIONS[region],
                           res_km, cells, noise=1.2, floor=4.0, nodata=0.0,
                           seed=11 + i)
    print(f"scritti 12 frame in radar_{region}/ ({w}x{h} @{res_km}km)")


SOLAR_CONST = 1361.0  # W/m²
SW_RES_DEG = 0.25     # risoluzione dei dataset space weather (gradi/pixel)


def write_global_field(path: Path, res_deg: float, func) -> tuple[int, int]:
    """Raster globale EPSG:4326 = func(lat_deg, lon_deg), scritto a strisce."""
    width = round(360 / res_deg)
    height = round(180 / res_deg)
    transform = from_origin(-180.0, 90.0, res_deg, res_deg)
    lon = (-180.0 + (np.arange(width, dtype=np.float32) + 0.5) * res_deg)[None, :]
    path.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(
        path, "w", driver="GTiff", height=height, width=width, count=1,
        dtype="float32", crs="EPSG:4326", transform=transform,
    ) as dst:
        for r0 in range(0, height, STRIP):
            r1 = min(r0 + STRIP, height)
            lat = (90.0 - (np.arange(r0, r1, dtype=np.float32) + 0.5)
                   * res_deg)[:, None]
            dst.write(func(lat, lon).astype(np.float32), 1,
                      window=Window(0, r0, width, r1 - r0))
    return width, height


def _cos_sza(lat, lon, decl, utc_hours, peak_lt=12.0):
    """Coseno dell'angolo zenitale solare; peak_lt sposta l'ora locale di picco."""
    hour_angle = np.radians(15.0 * (utc_hours - peak_lt) + lon)
    lat_r = np.radians(lat)
    return (np.sin(lat_r) * np.sin(decl)
            + np.cos(lat_r) * np.cos(decl) * np.cos(hour_angle))


def make_space_weather(root: Path) -> None:
    """Serie globali a 24 frame orari (0.25°/px), solo se mancanti."""
    day0 = T0.replace(hour=0, minute=0)
    decl = np.radians(23.44) * np.sin(
        2 * np.pi * (284 + day0.timetuple().tm_yday) / 365)

    if not (root / "irradianza").is_dir():
        for h in range(24):
            def irr(lat, lon, h=h):
                return SOLAR_CONST * np.clip(_cos_sza(lat, lon, decl, h),
                                             0.0, None)
            name = (day0 + timedelta(hours=h)).strftime(
                "irradianza_%Y%m%d%H%M.tif")
            w, hh = write_global_field(root / "irradianza" / name,
                                       SW_RES_DEG, irr)
        print(f"scritti 24 frame in irradianza/ ({w}x{hh} @{SW_RES_DEG}°)")

    if not (root / "tec").is_dir():
        for i in range(24):
            def tec(lat, lon, i=i):
                # fotoionizzazione: segue il sole con picco alle 14 locali
                day = np.clip(_cos_sza(lat, lon, decl, i, peak_lt=14.0),
                              0.0, None)
                # anomalia di ionizzazione equatoriale: due creste a ±13° di
                # latitudine magnetica (dipolo inclinato) con avvallamento
                # sull'equatore magnetico
                mlat = lat + 11.5 * np.cos(np.radians(lon - 108.0))
                eia = (0.5 + 0.9 * np.exp(-(((np.abs(mlat) - 13.0) / 6.5) ** 2))
                       - 0.25 * np.exp(-((mlat / 5.0) ** 2)))
                # tempesta ionosferica sul Nord America: cresce e decade
                # intorno al frame 15 (15:00 UTC)
                storm = (28.0 * np.exp(-(((i - 15.0) / 3.5) ** 2))
                         * np.exp(-(((lat - 52.0) / 7.0) ** 2)
                                  - (((lon + 75.0) / 18.0) ** 2)))
                return 3.0 + 6.0 * day + 55.0 * day ** 1.4 * eia + storm
            name = (day0 + timedelta(hours=i)).strftime("tec_%Y%m%d%H%M.tif")
            w, hh = write_global_field(root / "tec" / name, SW_RES_DEG, tec)
        print(f"scritti 24 frame in tec/ ({w}x{hh} @{SW_RES_DEG}°)")


def make_small_demo(root: Path) -> None:
    """dem.tif e radar/ piccoli, solo se mancanti (non tocca dati esistenti)."""
    if not (root / "dem.tif").exists():
        n = 512
        rng = np.random.default_rng(42)
        X, Y = np.meshgrid(np.linspace(0, 1, n, dtype=np.float32),
                           np.linspace(0, 1, n, dtype=np.float32))
        z = np.full((n, n), 150.0, dtype=np.float32)
        for cx, cy, s, a in [(0.30, 0.40, 0.18, 1200), (0.70, 0.60, 0.25, 900),
                             (0.55, 0.25, 0.12, 600), (0.20, 0.80, 0.20, 750)]:
            z += a * np.exp(-(((X - cx) ** 2 + (Y - cy) ** 2) / (2 * s * s)))
        z += rng.standard_normal(z.shape, dtype=np.float32) * 8
        with rasterio.open(
            root / "dem.tif", "w", driver="GTiff", height=n, width=n, count=1,
            dtype="float32", crs="EPSG:32632",
            transform=from_origin(500000, 5062000, 30, 30),
        ) as dst:
            dst.write(z, 1)
        print("scritto dem.tif (512x512 @30m)")
    if not (root / "radar").is_dir():
        n = 256
        X, Y = np.meshgrid(np.linspace(0, 1, n, dtype=np.float32),
                           np.linspace(0, 1, n, dtype=np.float32))
        rng = np.random.default_rng(7)
        (root / "radar").mkdir(parents=True, exist_ok=True)
        for i in range(12):
            t = i / 11
            z = np.zeros((n, n), dtype=np.float32)
            for cx0, cy0, dx, dy, s, a in [(0.15, 0.70, 0.70, -0.30, 0.09, 52),
                                           (0.05, 0.25, 0.85, 0.25, 0.13, 38)]:
                cx, cy = cx0 + dx * t, cy0 + dy * t
                z += a * np.exp(-(((X - cx) ** 2 + (Y - cy) ** 2) / (2 * s * s)))
            z += rng.standard_normal(z.shape, dtype=np.float32) * 1.2
            z[z < 4] = 0
            name = (T0 + timedelta(minutes=10 * i)).strftime("radar_%Y%m%d%H%M.tif")
            with rasterio.open(
                root / "radar" / name, "w", driver="GTiff", height=n, width=n,
                count=1, dtype="float32", crs="EPSG:4326", nodata=0.0,
                transform=from_origin(8.4, 46.0, 2.2 / n, 1.6 / n),
            ) as dst:
                dst.write(z, 1)
        print("scritti 12 frame in radar/ (256x256)")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("root", nargs="?", default="/data", type=Path)
    ap.add_argument("--region", choices=sorted(REGIONS),
                    help="genera anche dem_<regione> e radar_<regione> "
                         "(sovrascrive quelli esistenti)")
    ap.add_argument("--res-km", type=float, default=1.0,
                    help="risoluzione del dataset regionale (km/pixel)")
    args = ap.parse_args()
    make_small_demo(args.root)
    make_space_weather(args.root)
    if args.region:
        make_region(args.root, args.region, args.res_km)
    print(f"dati di esempio pronti in {args.root}")
