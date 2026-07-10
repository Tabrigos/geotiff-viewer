"""Catalogo in memoria: raster singoli alla radice di DATA_DIR, una serie per
ogni sottocartella. Nessun database: lo stato si ricostruisce con uno scan."""

import asyncio
import logging
import re
import time
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

import rasterio
from rasterio.warp import transform_bounds

from . import config
from .ingest import ensure_cog

log = logging.getLogger(__name__)


@dataclass
class Frame:
    id: str  # percorso relativo posix dentro DATA_DIR, stabile
    path: Path
    name: str
    src_mtime: float = 0.0
    timestamp: datetime | None = None
    cog_path: Path | None = None  # None finché l'ingest non è completo
    bounds: list[float] | None = None  # WGS84 [w, s, e, n]
    band_count: int | None = None
    error: str | None = None

    @property
    def ready(self) -> bool:
        return self.cog_path is not None


@dataclass
class Series:
    id: str
    name: str
    frames: list[Frame] = field(default_factory=list)


def _read_info(path: Path) -> tuple[list[float], int]:
    with rasterio.open(path) as src:
        bounds = transform_bounds(src.crs, "EPSG:4326", *src.bounds)
        return list(bounds), src.count


class Catalog:
    def __init__(self) -> None:
        self.rasters: dict[str, Frame] = {}
        self.series: dict[str, Series] = {}
        self._frames_by_id: dict[str, Frame] = {}
        self._inflight: set[str] = set()
        self._lock = asyncio.Lock()
        self._ts_re = re.compile(config.TIMESTAMP_REGEX)

    def get(self, item_id: str) -> Frame | None:
        return self._frames_by_id.get(item_id)

    def _parse_timestamp(self, path: Path) -> datetime:
        m = self._ts_re.search(path.stem)
        if m:
            g = m.groupdict()
            try:
                return datetime(
                    int(g["Y"]), int(g["m"]), int(g["d"]),
                    int(g["H"]), int(g["M"]), int(g["S"] or 0),
                )
            except (ValueError, KeyError):
                pass
        return datetime.fromtimestamp(path.stat().st_mtime)

    def _scan_fs(self) -> tuple[list[Path], dict[str, list[Path]]]:
        rasters: list[Path] = []
        series: dict[str, list[Path]] = {}
        root = config.DATA_DIR
        if not root.is_dir():
            return rasters, series
        for p in sorted(root.iterdir()):
            if p.is_file() and p.suffix.lower() in config.TIF_SUFFIXES:
                rasters.append(p)
            elif p.is_dir() and not p.name.startswith("."):
                frames = sorted(
                    q for q in p.iterdir()
                    if q.is_file() and q.suffix.lower() in config.TIF_SUFFIXES
                )
                if frames:
                    series[p.name] = frames
        return rasters, series

    def _frame_for(self, path: Path, with_timestamp: bool) -> Frame:
        fid = path.relative_to(config.DATA_DIR).as_posix()
        mtime = path.stat().st_mtime
        fr = self._frames_by_id.get(fid)
        if fr is not None and fr.src_mtime != mtime:
            # l'originale è cambiato: forza il re-ingest
            fr = None
        if fr is None:
            fr = Frame(id=fid, path=path, name=path.stem, src_mtime=mtime)
        if with_timestamp and fr.timestamp is None:
            fr.timestamp = self._parse_timestamp(path)
        return fr

    async def refresh(self) -> None:
        """Riallinea il catalogo al filesystem e avvia l'ingest dei file nuovi."""
        async with self._lock:
            raster_paths, series_paths = await asyncio.to_thread(self._scan_fs)

            new_map: dict[str, Frame] = {}
            for p in raster_paths:
                fr = self._frame_for(p, with_timestamp=False)
                new_map[fr.id] = fr

            new_series: dict[str, Series] = {}
            for name, paths in series_paths.items():
                s = Series(id=name, name=name)
                for p in paths:
                    fr = self._frame_for(p, with_timestamp=True)
                    s.frames.append(fr)
                    new_map[fr.id] = fr
                s.frames.sort(key=lambda f: (f.timestamp or datetime.min, f.name))
                new_series[name] = s

            self.rasters = {f.id: f for f in new_map.values() if "/" not in f.id}
            self.series = new_series
            self._frames_by_id = new_map

        now = time.time()
        for fr in new_map.values():
            if fr.error is not None and now - fr.src_mtime < 60:
                # fallito su un file scritto da poco: quasi certamente l'ingest
                # è partito a metà scrittura, vale la pena riprovare
                fr.error = None
            if not fr.ready and fr.error is None and fr.id not in self._inflight:
                asyncio.create_task(self._ingest(fr))

    async def _ingest(self, fr: Frame) -> None:
        self._inflight.add(fr.id)
        try:
            dst = config.CACHE_DIR / fr.id
            cog = await asyncio.to_thread(ensure_cog, fr.path, dst)
            fr.bounds, fr.band_count = await asyncio.to_thread(_read_info, cog)
            fr.cog_path = cog
            log.info("pronto: %s -> %s", fr.id, cog)
        except Exception as e:
            fr.error = str(e)
            log.exception("ingest fallito per %s", fr.id)
        finally:
            self._inflight.discard(fr.id)

    def to_dict(self) -> dict:
        items: list[dict] = []
        for f in self.rasters.values():
            items.append({
                "type": "raster",
                "id": f.id,
                "name": f.name,
                "ready": f.ready,
                "error": f.error,
                "bounds": f.bounds,
                "band_count": f.band_count,
            })
        for s in self.series.values():
            items.append({
                "type": "series",
                "id": s.id,
                "name": s.name,
                "bounds": next((f.bounds for f in s.frames if f.bounds), None),
                "frames": [
                    {
                        "id": f.id,
                        "name": f.name,
                        "timestamp": f.timestamp.isoformat() if f.timestamp else None,
                        "ready": f.ready,
                        "error": f.error,
                        "band_count": f.band_count,
                    }
                    for f in s.frames
                ],
            })
        items.sort(key=lambda i: str(i["name"]).lower())
        return {"items": items}


catalog = Catalog()
