"""Osserva DATA_DIR e riallinea il catalogo quando compaiono/cambiano GeoTIFF."""

import logging
import os
from pathlib import Path

from watchfiles import awatch

from . import config

log = logging.getLogger(__name__)


async def watch_loop(catalog) -> None:
    # sui bind mount Windows/WSL e di rete gli eventi inotify non arrivano:
    # il polling è il default sicuro (disattivabile con WATCH_FORCE_POLLING=0)
    force_polling = os.getenv("WATCH_FORCE_POLLING", "1") == "1"
    log.info("watcher su %s (polling=%s)", config.DATA_DIR, force_polling)
    try:
        async for changes in awatch(
            config.DATA_DIR, force_polling=force_polling, poll_delay_ms=1000
        ):
            relevant = [
                p for _, p in changes if Path(p).suffix.lower() in config.TIF_SUFFIXES
            ]
            if relevant:
                log.info("cambiamenti in %d file, aggiorno il catalogo", len(relevant))
                await catalog.refresh()
    except Exception:
        log.exception("watcher terminato con errore; il catalogo resta com'è")
