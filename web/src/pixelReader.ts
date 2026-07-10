/**
 * Lettura client-side dei valori pixel da un COG via HTTP range request.
 * Sceglie l'overview adatta allo zoom corrente, così il valore mostrato è
 * coerente con quello che TiTiler sta renderizzando e i byte letti sono pochi.
 */
import { fromUrl, GeoTIFFImage } from "geotiff";
import * as geokeysToProj4 from "geotiff-geokeys-to-proj4";
import proj4 from "proj4";

export interface PixelSample {
  value: number[] | null; // null = nodata
  nativeXY: [number, number];
}

export class PixelReader {
  private images: GeoTIFFImage[];
  private baseWidth: number;
  private bbox: [number, number, number, number];
  private noData: number | null;
  private isGeographic: boolean;
  private toNative: ((lon: number, lat: number) => [number, number]) | null;
  readonly bandCount: number;

  static async open(url: string): Promise<PixelReader> {
    const tiff = await fromUrl(url);
    const count = await tiff.getImageCount();
    const images: GeoTIFFImage[] = [];
    for (let i = 0; i < count; i++) images.push(await tiff.getImage(i));
    return new PixelReader(images);
  }

  private constructor(images: GeoTIFFImage[]) {
    this.images = images;
    const base = images[0];
    this.baseWidth = base.getWidth();
    this.bbox = base.getBoundingBox() as [number, number, number, number];
    this.noData = base.getGDALNoData();
    this.bandCount = base.getSamplesPerPixel();
    const geoKeys = base.getGeoKeys();
    this.isGeographic = geoKeys?.GTModelTypeGeoKey === 2;
    this.toNative = null;
    try {
      const mod: any = geokeysToProj4;
      const toProj4 = mod.toProj4 ?? mod.default?.toProj4;
      const p = toProj4(geoKeys);
      const conv = proj4("EPSG:4326", p.proj4);
      this.toNative = (lon, lat) => conv.forward([lon, lat]) as [number, number];
    } catch (e) {
      console.warn("CRS del raster non riconosciuto: hover senza valori", e);
    }
  }

  get hasCrs(): boolean {
    return this.toNative !== null;
  }

  toNativeXY(lon: number, lat: number): [number, number] | null {
    return this.toNative ? this.toNative(lon, lat) : null;
  }

  /** overview più grossolana che resta più fine della risoluzione mappa */
  private pickLevel(mapMetersPerPx: number, lat: number): number {
    const degToM = this.isGeographic ? 111320 * Math.cos((lat * Math.PI) / 180) : 1;
    const baseRes = ((this.bbox[2] - this.bbox[0]) / this.baseWidth) * degToM;
    let level = 0;
    for (let i = 1; i < this.images.length; i++) {
      const factor = this.baseWidth / this.images[i].getWidth();
      if (baseRes * factor <= mapMetersPerPx) level = i;
      else break;
    }
    return level;
  }

  /** null = punto fuori dall'extent del raster (o CRS ignoto) */
  async sample(
    lon: number,
    lat: number,
    mapMetersPerPx: number,
    bands: number[],
  ): Promise<PixelSample | null> {
    if (!this.toNative) return null;
    const [x, y] = this.toNative(lon, lat);
    const [minx, miny, maxx, maxy] = this.bbox;
    if (x < minx || x > maxx || y < miny || y > maxy) return null;

    const img = this.images[this.pickLevel(mapMetersPerPx, lat)];
    const w = img.getWidth();
    const h = img.getHeight();
    const px = Math.min(w - 1, Math.max(0, Math.floor(((x - minx) / (maxx - minx)) * w)));
    const py = Math.min(h - 1, Math.max(0, Math.floor(((maxy - y) / (maxy - miny)) * h)));

    const samples = bands.map((b) => b - 1).filter((i) => i >= 0 && i < this.bandCount);
    if (samples.length === 0) samples.push(0);
    const data: any = await img.readRasters({
      window: [px, py, px + 1, py + 1],
      samples,
    });
    const vals = samples.map((_, i) => Number(data[i][0]));
    const isNodata =
      this.noData !== null && vals.every((v) => v === this.noData || Number.isNaN(v));
    return { value: isNodata ? null : vals, nativeXY: [x, y] };
  }
}
