"""Isolinee vettoriali dal COG: GeoJSON con una MultiLineString per livello.

Estrazione con contourpy (il motore di contouring di matplotlib) su una
lettura decimata del raster, smoothing gaussiano opzionale per i dati
rumorosi, riproiezione in WGS84. Una piccola cache LRU in memoria evita di
ricalcolare i frame di una serie a ogni cambio frame: si ricalcola solo al
cambio di parametri (o di file).
"""

import json
import threading
from collections import OrderedDict
from pathlib import Path

import numpy as np
import rasterio
from contourpy import LineType, contour_generator
from rasterio.enums import Resampling
from rasterio.warp import transform as transform_coords

MAX_DIM = 2048     # lato massimo della griglia di calcolo (decimazione)
MAX_LEVELS = 300   # guardia contro intervalli minuscoli -> GeoJSON enormi
_CACHE: "OrderedDict[tuple, str]" = OrderedDict()
_CACHE_MAX = 256
_lock = threading.Lock()


def _gaussian_blur(arr: np.ndarray, sigma: float) -> np.ndarray:
    """Blur gaussiano separabile, bordi replicati (solo numpy)."""
    radius = max(1, int(3 * sigma))
    x = np.arange(-radius, radius + 1, dtype=np.float64)
    kernel = np.exp(-(x * x) / (2 * sigma * sigma))
    kernel /= kernel.sum()
    padded = np.pad(arr, radius, mode="edge")
    for axis in (0, 1):
        padded = np.apply_along_axis(np.convolve, axis, padded, kernel,
                                     mode="same")
    return padded[radius:-radius, radius:-radius]


def _compute(path: Path, bidx: int, interval: float, smooth: float) -> dict:
    with rasterio.open(path) as src:
        scale = max(1.0, max(src.width, src.height) / MAX_DIM)
        out_w = max(2, round(src.width / scale))
        out_h = max(2, round(src.height / scale))
        data = src.read(bidx, out_shape=(out_h, out_w), masked=True,
                        resampling=Resampling.average)
        transform = src.transform * src.transform.scale(
            src.width / out_w, src.height / out_h)
        crs = src.crs

    valid = ~np.ma.getmaskarray(data)
    if not valid.any():
        return {"type": "FeatureCollection", "features": []}

    arr = np.asarray(data.filled(data.min()), dtype=np.float64)
    if smooth > 0:
        arr = _gaussian_blur(arr, smooth)
    vmin = float(arr[valid].min())
    vmax = float(arr[valid].max())
    k0 = int(np.ceil(vmin / interval))
    k1 = int(np.floor(vmax / interval))
    if k1 - k0 + 1 > MAX_LEVELS:
        raise ValueError(
            f"intervallo {interval:g} troppo piccolo: "
            f"{k1 - k0 + 1} livelli (max {MAX_LEVELS})")

    # z mascherato: le linee si interrompono al bordo del nodata invece di
    # accumularsi sul gradino del valore di riempimento
    gen = contour_generator(z=np.ma.MaskedArray(arr, mask=~valid),
                            line_type=LineType.Separate)
    is_wgs84 = crs is not None and crs.to_epsg() == 4326
    t = transform
    features = []
    for k in range(k0, k1 + 1):
        level = k * interval
        segs = [s for s in gen.lines(level) if len(s) >= 2]
        if not segs:
            continue
        # tutte le coordinate del livello in un colpo solo: affine
        # vettorizzata + un'unica riproiezione pyproj
        pts = np.concatenate(segs)
        cols = pts[:, 0] + 0.5  # contourpy lavora sui centri pixel
        rows = pts[:, 1] + 0.5
        xs = t.c + t.a * cols + t.b * rows
        ys = t.f + t.d * cols + t.e * rows
        if not is_wgs84:
            xs, ys = transform_coords(crs, "EPSG:4326", xs, ys)
        coords = np.round(np.column_stack([xs, ys]), 5)
        parts, pos = [], 0
        for s in segs:
            parts.append(coords[pos:pos + len(s)].tolist())
            pos += len(s)
        features.append({
            "type": "Feature",
            "properties": {
                "level": level,
                "label": f"{level:g}",
                # ogni 5 livelli una linea maestra (più spessa, etichettata)
                "major": k % 5 == 0,
            },
            "geometry": {"type": "MultiLineString", "coordinates": parts},
        })
    return {"type": "FeatureCollection", "features": features}


def contours_geojson(path: Path, bidx: int, interval: float,
                     smooth: float) -> str:
    """GeoJSON già serializzato: si cache-a la stringa, così la risposta
    non paga la ri-serializzazione a ogni richiesta."""
    key = (str(path), path.stat().st_mtime_ns, bidx,
           round(interval, 6), round(smooth, 3))
    with _lock:
        if key in _CACHE:
            _CACHE.move_to_end(key)
            return _CACHE[key]
    result = json.dumps(_compute(path, bidx, interval, smooth),
                        separators=(",", ":"))
    with _lock:
        _CACHE[key] = result
        _CACHE.move_to_end(key)
        while len(_CACHE) > _CACHE_MAX:
            _CACHE.popitem(last=False)
    return result
