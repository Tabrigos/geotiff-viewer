from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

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
