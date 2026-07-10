FROM python:3.12-slim

# libexpat serve alle wheel manylinux di rasterio/GDAL
RUN apt-get update && apt-get install -y --no-install-recommends libexpat1 \
    && rm -rf /var/lib/apt/lists/*

ENV PYTHONUNBUFFERED=1 \
    GDAL_CACHEMAX=128 \
    GDAL_DISABLE_READDIR_ON_OPEN=EMPTY_DIR \
    VSI_CACHE=TRUE \
    VSI_CACHE_SIZE=67108864

WORKDIR /srv

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY scripts ./scripts

EXPOSE 8000
# un solo worker: il watcher e l'ingest vivono nel processo; prima di scalare
# i worker, l'ingest va spostato in un processo dedicato
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
