import maplibregl, { Map as MlMap, MapMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import { cogUrl, fetchPoint, FrameLayer } from "../api";
import { PixelReader } from "../pixelReader";

const BASE_STYLE = {
  version: 8 as const,
  // glyph vendorizzati nella build (servono per le etichette delle isolinee);
  // per i numeri basta il range 0-255 di Noto Sans Regular
  glyphs: location.origin + "/fonts/{fontstack}/{range}.pbf",
  sources: {
    osm: {
      type: "raster" as const,
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors",
    },
  },
  layers: [{ id: "osm", type: "raster" as const, source: "osm" }],
};

interface Props {
  layers: FrameLayer[] | null;
  currentIndex: number;
  opacity: number;
  contoursDark: boolean;
  hoverBands: number[];
  onMapReady: (map: MlMap) => void;
}

interface Tooltip {
  x: number;
  y: number;
  lines: string[];
}

const metersPerPixel = (lat: number, zoom: number) =>
  (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;

const fmt = (v: number) =>
  Number.isInteger(v) ? String(v) : v.toPrecision(5);

export default function MapView({
  layers, currentIndex, opacity, contoursDark, hoverBands, onMapReady,
}: Props) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const [ready, setReady] = useState(false);
  const [tooltip, setTooltip] = useState<Tooltip | null>(null);

  // refs per gli handler registrati una volta sola
  const layersRef = useRef(layers);
  const currentRef = useRef(currentIndex);
  const hoverBandsRef = useRef(hoverBands);
  const opacityRef = useRef(opacity);
  layersRef.current = layers;
  currentRef.current = currentIndex;
  hoverBandsRef.current = hoverBands;
  opacityRef.current = opacity;

  const readers = useRef(new Map<string, Promise<PixelReader | null>>());
  const hoverBusy = useRef(false);
  const hoverPending = useRef<MapMouseEvent | null>(null);

  function getReader(frameId: string): Promise<PixelReader | null> {
    let p = readers.current.get(frameId);
    if (!p) {
      p = PixelReader.open(cogUrl(frameId)).catch((e) => {
        console.warn("PixelReader non disponibile per", frameId, e);
        return null;
      });
      readers.current.set(frameId, p);
    }
    return p;
  }

  async function handleMove(e: MapMouseEvent) {
    hoverPending.current = e;
    if (hoverBusy.current) return;
    hoverBusy.current = true;
    try {
      while (hoverPending.current) {
        const ev = hoverPending.current;
        hoverPending.current = null;
        const { lng, lat } = ev.lngLat;
        const lines = [`${lat.toFixed(5)}, ${lng.toFixed(5)}`];
        const cur = layersRef.current?.[currentRef.current];
        if (cur) {
          const reader = await getReader(cur.frameId);
          if (reader?.hasCrs) {
            const map = mapRef.current!;
            const s = await reader.sample(
              lng, lat, metersPerPixel(lat, map.getZoom()), hoverBandsRef.current,
            );
            if (s) lines.push(s.value ? s.value.map(fmt).join("  ") : "nodata");
          }
        }
        setTooltip({ x: ev.point.x, y: ev.point.y, lines });
      }
    } finally {
      hoverBusy.current = false;
    }
  }

  async function handleClick(e: MapMouseEvent) {
    const cur = layersRef.current?.[currentRef.current];
    if (!cur) return;
    const { lng, lat } = e.lngLat;
    try {
      const [pt, reader] = await Promise.all([
        fetchPoint(cur.frameId, lng, lat),
        getReader(cur.frameId),
      ]);
      const native = reader?.toNativeXY(lng, lat) ?? null;
      const values: (number | null)[] = pt.values ?? [];
      const names: string[] =
        pt.band_names ?? values.map((_, i: number) => `b${i + 1}`);
      const rows = values
        .map((v, i) => `<tr><td>${names[i]}</td><td>${v == null ? "—" : fmt(v)}</td></tr>`)
        .join("");
      const html =
        `<div class="popup"><div class="popup-coords">lon ${lng.toFixed(6)} · lat ${lat.toFixed(6)}` +
        (native
          ? `<br/><span class="muted">CRS nativo: ${native[0].toFixed(2)}, ${native[1].toFixed(2)}</span>`
          : "") +
        `</div><table>${rows}</table></div>`;
      new maplibregl.Popup({ maxWidth: "300px" })
        .setLngLat(e.lngLat)
        .setHTML(html)
        .addTo(mapRef.current!);
    } catch (err) {
      // click fuori dall'extent del raster: nessun popup
      console.debug("point query fallita", err);
    }
  }

  useEffect(() => {
    const map = new maplibregl.Map({
      container: el.current!,
      style: BASE_STYLE as any,
      center: [9.5, 45.4],
      zoom: 6.5,
      hash: true,
    });
    map.addControl(new maplibregl.NavigationControl(), "top-right");
    map.addControl(new maplibregl.ScaleControl());
    map.on("load", () => {
      setReady(true);
      onMapReady(map);
    });
    map.on("mousemove", handleMove);
    map.on("mouseout", () => setTooltip(null));
    map.on("click", handleClick);
    mapRef.current = map;
    return () => map.remove();
  }, []);

  // sincronizza sorgenti/layer con i frame correnti (tutti montati, solo il
  // corrente visibile: è il prefetch che rende lo scorrimento istantaneo)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const style = map.getStyle();
    for (const l of style.layers ?? []) {
      if (l.id.startsWith("cog-")) map.removeLayer(l.id);
    }
    for (const sid of Object.keys(style.sources ?? {})) {
      if (sid.startsWith("cog-")) map.removeSource(sid);
    }
    if (!layers) return;
    const keep = new Set(layers.map((f) => f.frameId));
    for (const k of [...readers.current.keys()]) {
      if (!keep.has(k)) readers.current.delete(k);
    }
    const lineColor = contoursDark ? "#37474f" : "#ffffff";
    const haloColor = contoursDark ? "rgba(255,255,255,0.85)" : "rgba(0,0,0,0.55)";
    layers.forEach((f, i) => {
      const on = i === currentIndex;
      const sid = "cog-" + f.frameId;
      // niente minzoom: sotto quel livello MapLibre non chiederebbe tile e il
      // raster sparirebbe; oltre maxzoom invece fa overzoom client-side
      map.addSource(sid, {
        type: "raster",
        tiles: f.tilejson.tiles,
        tileSize: 256,
        bounds: f.tilejson.bounds,
        maxzoom: f.tilejson.maxzoom,
      } as any);
      map.addLayer({
        id: sid,
        type: "raster",
        source: sid,
        paint: {
          "raster-opacity": on ? opacityRef.current : 0,
          "raster-fade-duration": 0,
          "raster-opacity-transition": { duration: 0 },
        } as any,
      });
      if (!f.contours) return;
      const cid = sid + "-ct";
      map.addSource(cid, { type: "geojson", data: f.contours as any });
      map.addLayer({
        id: cid,
        type: "line",
        source: cid,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": lineColor,
          "line-width": ["case", ["get", "major"], 1.8, 0.9],
          "line-opacity": on ? opacityRef.current : 0,
          "line-opacity-transition": { duration: 0 },
        } as any,
      });
      map.addLayer({
        id: cid + "l",
        type: "symbol",
        source: cid,
        filter: ["get", "major"] as any,
        layout: {
          "symbol-placement": "line",
          "text-field": ["get", "label"],
          "text-font": ["Noto Sans Regular"],
          "text-size": 11,
          // visibility (non solo opacità): i simboli entrano nella collision
          // detection globale anche a opacità 0 e i frame nascosti
          // sopprimerebbero le etichette del frame visibile
          visibility: on ? "visible" : "none",
        } as any,
        paint: {
          "text-color": lineColor,
          "text-halo-color": haloColor,
          "text-halo-width": 1.2,
          "text-opacity": on ? opacityRef.current : 0,
          "text-opacity-transition": { duration: 0 },
        } as any,
      });
    });
  }, [layers, ready, contoursDark]);

  // cambio frame o trasparenza: solo opacità (e visibility delle etichette),
  // nessun caricamento
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !layers) return;
    layers.forEach((f, i) => {
      const on = i === currentIndex;
      const sid = "cog-" + f.frameId;
      if (map.getLayer(sid)) {
        map.setPaintProperty(sid, "raster-opacity", on ? opacity : 0);
      }
      if (map.getLayer(sid + "-ct")) {
        map.setPaintProperty(sid + "-ct", "line-opacity", on ? opacity : 0);
      }
      if (map.getLayer(sid + "-ctl")) {
        map.setPaintProperty(sid + "-ctl", "text-opacity", on ? opacity : 0);
        map.setLayoutProperty(sid + "-ctl", "visibility", on ? "visible" : "none");
      }
    });
  }, [currentIndex, layers, ready, opacity]);

  return (
    <div className="map-wrap">
      <div ref={el} className="map" />
      {tooltip && (
        <div className="tooltip" style={{ left: tooltip.x + 14, top: tooltip.y + 14 }}>
          {tooltip.lines.map((l, i) => (
            <div key={i} className={i === 0 ? "muted" : ""}>{l}</div>
          ))}
        </div>
      )}
    </div>
  );
}
