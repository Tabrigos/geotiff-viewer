export interface FrameInfo {
  id: string;
  name: string;
  timestamp: string | null;
  ready: boolean;
  error?: string | null;
  band_count?: number | null;
}

export interface CatalogItem {
  type: "raster" | "series";
  id: string;
  name: string;
  ready?: boolean;
  error?: string | null;
  bounds?: [number, number, number, number] | null;
  band_count?: number | null;
  frames?: FrameInfo[];
}

export interface ContourParams {
  interval: number; // distanza tra i livelli, in unità del dato
  smooth: number; // sigma del prefiltro gaussiano in pixel (dati rumorosi)
  dark: boolean; // linee scure invece che bianche
}

export interface RenderParams {
  band: number;
  rgb: [number, number, number] | null;
  colormap: string;
  rescale: [number, number] | null;
  hillshade: boolean;
  contours: ContourParams | null;
}

export const DEFAULT_PARAMS: RenderParams = {
  band: 1,
  rgb: null,
  colormap: "viridis",
  rescale: null,
  hillshade: false,
  contours: null,
};
