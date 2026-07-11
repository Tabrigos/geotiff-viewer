import asyncio

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse, Response

from . import isolinee
from .catalog import catalog

router = APIRouter()


@router.get("/catalog")
async def get_catalog() -> dict:
    return catalog.to_dict()


@router.get("/items/{item_id:path}/cog")
async def get_item_cog(item_id: str) -> FileResponse:
    """Il COG grezzo, con supporto Range: è quello che geotiff.js legge nel
    browser per i valori del tooltip hover."""
    fr = catalog.get(item_id)
    if fr is None:
        raise HTTPException(404, f"elemento sconosciuto: {item_id}")
    if not fr.ready:
        raise HTTPException(409, f"elemento non ancora pronto: {item_id}")
    return FileResponse(fr.cog_path, media_type="image/tiff", filename=fr.path.name)


@router.get("/contours")
async def get_contours(
    id: str,
    interval: float = Query(..., gt=0, description="distanza tra i livelli"),
    smooth: float = Query(0.0, ge=0, le=16,
                          description="sigma del prefiltro gaussiano, in pixel"),
    bidx: int = Query(1, ge=1, description="banda"),
) -> Response:
    """Isolinee vettoriali come GeoJSON (una MultiLineString per livello,
    proprietà level/label/major), calcolate dal COG con cache in memoria."""
    fr = catalog.get(id)
    if fr is None:
        raise HTTPException(404, f"elemento sconosciuto: {id}")
    if not fr.ready:
        raise HTTPException(409, f"elemento non ancora pronto: {id}")
    try:
        body = await asyncio.to_thread(
            isolinee.contours_geojson, fr.cog_path, bidx, interval, smooth)
    except ValueError as e:
        raise HTTPException(422, str(e))
    return Response(content=body, media_type="application/geo+json")
