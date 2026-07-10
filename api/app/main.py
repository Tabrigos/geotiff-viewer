import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Query
from rio_tiler.errors import PointOutsideBounds
from titiler.core.errors import DEFAULT_STATUS_CODES, add_exception_handlers
from titiler.core.factory import TilerFactory

from .catalog import catalog
from .routes import router
from .watcher import watch_loop

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")


def cog_path_dependency(
    id: str = Query(..., description="id dell'elemento di catalogo"),
) -> str:
    """Gli endpoint TiTiler accettano solo id di catalogo, mai percorsi liberi."""
    fr = catalog.get(id)
    if fr is None:
        raise HTTPException(404, f"elemento sconosciuto: {id}")
    if not fr.ready:
        raise HTTPException(409, f"elemento non ancora pronto: {id}")
    return str(fr.cog_path)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await catalog.refresh()
    task = asyncio.create_task(watch_loop(catalog))
    yield
    task.cancel()


app = FastAPI(title="geotiff-viewer api", lifespan=lifespan)

tiler = TilerFactory(path_dependency=cog_path_dependency, router_prefix="/api/cog")
app.include_router(tiler.router, prefix="/api/cog", tags=["tiles"])
app.include_router(router, prefix="/api", tags=["catalog"])
add_exception_handlers(app, {**DEFAULT_STATUS_CODES, PointOutsideBounds: 400})


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok"}
