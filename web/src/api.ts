import { CatalogItem, RenderParams } from "./types";

export interface TileJson {
  tiles: string[];
  bounds?: [number, number, number, number];
  minzoom?: number;
  maxzoom?: number;
}

/** GeoJSON dell'endpoint /api/contours: una MultiLineString per livello,
 * proprietà level (numero), label (testo) e major (linea maestra). */
export interface ContourCollection {
  type: "FeatureCollection";
  features: unknown[];
}

export interface FrameLayer {
  frameId: string;
  timestamp: string | null;
  tilejson: TileJson;
  contours?: ContourCollection; // isolinee vettoriali del frame
}

async function getJson(url: string): Promise<any> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}: ${await r.text()}`);
  return r.json();
}

export const fetchCatalog = () =>
  getJson("/api/catalog") as Promise<{ items: CatalogItem[] }>;

export const fetchInfo = (id: string) =>
  getJson(`/api/cog/info?id=${encodeURIComponent(id)}`);

export const fetchStats = (id: string) =>
  getJson(`/api/cog/statistics?id=${encodeURIComponent(id)}`);

export const fetchPoint = (id: string, lng: number, lat: number) =>
  getJson(`/api/cog/point/${lng},${lat}?id=${encodeURIComponent(id)}`);

/** URL del COG grezzo (letto da geotiff.js via range request per l'hover). */
export const cogUrl = (id: string) =>
  "/api/items/" + id.split("/").map(encodeURIComponent).join("/") + "/cog";

function renderQuery(id: string, p: RenderParams): URLSearchParams {
  const q = new URLSearchParams();
  q.set("id", id);
  if (p.hillshade) {
    q.set("bidx", String(p.band));
    q.set("algorithm", "hillshade");
  } else if (p.rgb) {
    p.rgb.forEach((b) => q.append("bidx", String(b)));
    if (p.rescale) q.set("rescale", p.rescale.join(","));
  } else {
    q.set("bidx", String(p.band));
    if (p.rescale) q.set("rescale", p.rescale.join(","));
    if (p.colormap) q.set("colormap_name", p.colormap);
  }
  return q;
}

function contourUrl(id: string, p: RenderParams): string {
  const c = p.contours!;
  const q = new URLSearchParams();
  q.set("id", id);
  q.set("bidx", String(p.band));
  q.set("interval", String(c.interval));
  if (c.smooth > 0) q.set("smooth", String(c.smooth));
  return `/api/contours?${q}`;
}

// il BE genera URL con l'host che vede lui: riportali all'origin del browser
const normalizeTiles = (tj: TileJson): TileJson => ({
  ...tj,
  tiles: tj.tiles.map((t) => location.origin + t.replace(/^https?:\/\/[^/]+/, "")),
});

export async function fetchTileJson(
  id: string,
  p: RenderParams,
  timestamp: string | null = null,
): Promise<FrameLayer> {
  const withContours = !!p.contours && !p.rgb;
  const [tj, contours] = await Promise.all([
    getJson(`/api/cog/WebMercatorQuad/tilejson.json?${renderQuery(id, p)}`),
    withContours ? getJson(contourUrl(id, p)) : Promise.resolve(null),
  ]);
  return {
    frameId: id,
    timestamp,
    tilejson: normalizeTiles(tj),
    ...(contours ? { contours } : {}),
  };
}
