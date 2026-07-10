import os
from pathlib import Path

DATA_DIR = Path(os.getenv("DATA_DIR", "/data"))
CACHE_DIR = Path(os.getenv("CACHE_DIR", "/cache"))

# timestamp nel nome file dei frame di una serie: YYYYMMDD[sep]HHMM[SS];
# se non matcha si ripiega sulla data di modifica del file
TIMESTAMP_REGEX = os.getenv(
    "TIMESTAMP_REGEX",
    r"(?P<Y>\d{4})(?P<m>\d{2})(?P<d>\d{2})[T_-]?(?P<H>\d{2})(?P<M>\d{2})(?P<S>\d{2})?",
)

TIF_SUFFIXES = {".tif", ".tiff"}
