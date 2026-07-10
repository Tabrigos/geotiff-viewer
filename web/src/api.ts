import { CatalogItem, RenderParams } from "./types";

export interface TileJson {
  tiles: string[];
  bounds?: [number, number, number, number];
  minzoom?: number;
  maxzoom?: number;
}

export interface FrameLayer {
  frameId: string;
  timestamp: string | null;
  tilejson: TileJson;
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

export async function fetchTileJson(
  id: string,
  p: RenderParams,
  timestamp: string | null = null,
): Promise<FrameLayer> {
  const tj = (await getJson(
    `/api/cog/WebMercatorQuad/tilejson.json?${renderQuery(id, p)}`,
  )) as TileJson;
  // il BE genera URL con l'host che vede lui: riportali all'origin del browser
  tj.tiles = tj.tiles.map(
    (t) => location.origin + t.replace(/^https?:\/\/[^/]+/, ""),
  );
  return { frameId: id, timestamp, tilejson: tj };
}
