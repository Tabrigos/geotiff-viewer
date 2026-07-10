"""Conversione dei GeoTIFF in COG nella cache; gli originali non vengono toccati."""

import logging
from pathlib import Path

from rio_cogeo.cogeo import cog_translate, cog_validate
from rio_cogeo.profiles import cog_profiles

log = logging.getLogger(__name__)


def ensure_cog(src: Path, dst: Path) -> Path:
    """Ritorna il COG da servire per `src`: l'originale se è già un COG valido,
    altrimenti una copia convertita in `dst` (rigenerata se l'originale è più recente)."""
    valid, _errors, _warnings = cog_validate(str(src), quiet=True)
    if valid:
        return src

    if dst.exists() and dst.stat().st_mtime >= src.stat().st_mtime:
        return dst

    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(dst.name + ".part")
    profile = cog_profiles.get("deflate")
    log.info("converto in COG: %s", src)
    cog_translate(str(src), str(tmp), profile, quiet=True)
    tmp.replace(dst)
    return dst
