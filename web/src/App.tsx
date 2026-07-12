import type { Map as MlMap } from "maplibre-gl";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchCatalog, fetchInfo, fetchStats, fetchTileJson, FrameLayer } from "./api";
import Controls from "./components/Controls";
import MapView from "./components/MapView";
import Sidebar from "./components/Sidebar";
import Timeline from "./components/Timeline";
import { CatalogItem, DEFAULT_PARAMS, FrameInfo, RenderParams } from "./types";

function paramsFromUrl(q: URLSearchParams): Partial<RenderParams> {
  const p: Partial<RenderParams> = {};
  if (q.get("band")) p.band = Number(q.get("band"));
  const rgb = q.get("rgb")?.split(",").map(Number);
  if (rgb?.length === 3) p.rgb = rgb as [number, number, number];
  if (q.get("cmap") !== null) p.colormap = q.get("cmap")!;
  const rs = q.get("rescale")?.split(",").map(Number);
  if (rs?.length === 2) p.rescale = rs as [number, number];
  if (q.get("hs") === "1") p.hillshade = true;
  const ct = Number(q.get("ct"));
  if (ct > 0) {
    p.contours = {
      interval: ct,
      smooth: Math.max(0, Number(q.get("cts")) || 0),
      dark: q.get("ctd") === "1",
    };
  }
  return p;
}

const SMALL_SCREEN = "(max-width: 700px)";

export default function App() {
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(
    () => !window.matchMedia(SMALL_SCREEN).matches,
  );
  const [sel, setSel] = useState<CatalogItem | null>(null);
  const [params, setParams] = useState<RenderParams>(DEFAULT_PARAMS);
  const [info, setInfo] = useState<any>(null);
  const [stats, setStats] = useState<any>(null);
  const [layers, setLayers] = useState<FrameLayer[] | null>(null);
  const [frameIdx, setFrameIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [fps, setFps] = useState(2);
  const [opacity, setOpacity] = useState(0.8);
  const mapRef = useRef<MlMap | null>(null);
  const seq = useRef(0);
  const selSeq = useRef(0);
  const restored = useRef(false);

  const loadCatalog = useCallback(async (): Promise<CatalogItem[]> => {
    try {
      const c = await fetchCatalog();
      setCatalog(c.items);
      return c.items;
    } catch (e) {
      console.error("catalogo non raggiungibile", e);
      return [];
    }
  }, []);

  async function selectItem(item: CatalogItem, override?: Partial<RenderParams>) {
    setSel(item);
    if (window.matchMedia(SMALL_SCREEN).matches) setSidebarOpen(false);
    setFrameIdx(0);
    setPlaying(false);
    setInfo(null);
    setStats(null);
    if (item.bounds && mapRef.current) {
      mapRef.current.fitBounds(item.bounds, { padding: 60, duration: 700 });
    }
    const my = ++selSeq.current;
    // reset subito: le statistiche arrivano dopo e non devono scavalcare
    // le modifiche che l'utente fa nel frattempo
    setParams({ ...DEFAULT_PARAMS, ...override });
    const readyIds =
      item.type === "raster"
        ? item.ready ? [item.id] : []
        : (item.frames ?? []).filter((f) => f.ready).map((f) => f.id);
    if (readyIds.length === 0) return;
    try {
      // statistiche dal frame centrale: stretch fisso per tutta la serie
      const [inf, st] = await Promise.all([
        fetchInfo(readyIds[0]),
        fetchStats(readyIds[Math.floor(readyIds.length / 2)]),
      ]);
      if (selSeq.current !== my) return; // nel frattempo è cambiato elemento
      setInfo(inf);
      setStats(st);
      const b = st?.b1;
      const rescale: [number, number] | null = b
        ? [b.percentile_2 ?? b.min, b.percentile_98 ?? b.max]
        : null;
      setParams((cur) => (cur.rescale ? cur : { ...cur, rescale }));
    } catch (e) {
      console.warn("info/statistiche non disponibili", e);
    }
  }

  // primo caricamento + ripristino selezione dall'URL
  useEffect(() => {
    (async () => {
      const items = await loadCatalog();
      if (restored.current) return;
      restored.current = true;
      const q = new URLSearchParams(location.search);
      const op = q.get("op");
      if (op !== null) setOpacity(Math.min(1, Math.max(0.1, Number(op))));
      const item = items.find((i) => i.id === q.get("item"));
      if (item) selectItem(item, paramsFromUrl(q));
    })();
  }, []);

  // polling finché ci sono conversioni in corso
  const anyPending = catalog.some((i) =>
    i.type === "raster"
      ? !i.ready && !i.error
      : i.frames!.some((f) => !f.ready && !f.error),
  );
  useEffect(() => {
    if (!anyPending) return;
    const t = setInterval(async () => {
      const items = await loadCatalog();
      setSel((cur) => items.find((i) => i.id === cur?.id) ?? cur);
    }, 4000);
    return () => clearInterval(t);
  }, [anyPending, loadCatalog]);

  // frame pronti della selezione corrente
  const readyFrames: FrameInfo[] =
    sel == null
      ? []
      : sel.type === "raster"
        ? sel.ready
          ? [{ id: sel.id, name: sel.name, timestamp: null, ready: true }]
          : []
        : (sel.frames ?? []).filter((f) => f.ready);
  const framesKey = sel ? sel.id + "|" + readyFrames.map((f) => f.id).join(",") : "";
  const paramsKey = JSON.stringify(params);

  // tilejson per ogni frame quando cambiano selezione, parametri o frame pronti
  useEffect(() => {
    if (!sel || readyFrames.length === 0) {
      setLayers(null);
      return;
    }
    if (!params.rescale && !params.hillshade) {
      // colormap su float senza rescale = tile 500: aspetta le statistiche
      setLayers(null);
      return;
    }
    const my = ++seq.current;
    (async () => {
      try {
        const ls = await Promise.all(
          readyFrames.map((f) => fetchTileJson(f.id, params, f.timestamp)),
        );
        if (seq.current === my) setLayers(ls);
      } catch (e) {
        console.error("tilejson fallita", e);
      }
    })();
  }, [framesKey, paramsKey]);

  // riproduzione serie
  useEffect(() => {
    if (!playing || !layers || layers.length < 2) return;
    const t = setInterval(
      () => setFrameIdx((i) => (i + 1) % layers.length),
      1000 / fps,
    );
    return () => clearInterval(t);
  }, [playing, fps, layers?.length]);

  // stato condivisibile nell'URL (posizione mappa nell'hash, gestita da maplibre)
  useEffect(() => {
    if (!restored.current) return;
    const q = new URLSearchParams();
    if (sel) {
      q.set("item", sel.id);
      if (params.rgb) q.set("rgb", params.rgb.join(","));
      else q.set("band", String(params.band));
      if (params.colormap) q.set("cmap", params.colormap);
      if (params.rescale) q.set("rescale", params.rescale.join(","));
      if (params.hillshade) q.set("hs", "1");
      if (params.contours) {
        q.set("ct", String(params.contours.interval));
        q.set("cts", String(params.contours.smooth));
        if (params.contours.dark) q.set("ctd", "1");
      }
      q.set("op", String(opacity));
      history.replaceState(null, "", `?${q}${location.hash}`);
    }
  }, [sel?.id, paramsKey, opacity]);

  const idx = Math.min(frameIdx, (layers?.length ?? 1) - 1);

  return (
    <div className="app">
      {sidebarOpen && (
        <Sidebar
          items={catalog}
          selectedId={sel?.id ?? null}
          onSelect={selectItem}
          onClose={() => setSidebarOpen(false)}
        />
      )}
      <div className={sidebarOpen ? "main" : "main with-toggle"}>
        {!sidebarOpen && (
          <button
            className="sidebar-open"
            title="Apri l'elenco dei layer"
            onClick={() => setSidebarOpen(true)}
          >
            ☰
          </button>
        )}
        <MapView
          layers={layers}
          currentIndex={idx}
          opacity={opacity}
          contoursDark={params.contours?.dark ?? false}
          hoverBands={params.rgb ?? [params.band]}
          onMapReady={(m) => (mapRef.current = m)}
        />
        {sel && (
          <Controls
            name={sel.name}
            info={info}
            stats={stats}
            params={params}
            onChange={setParams}
            opacity={opacity}
            onOpacity={setOpacity}
          />
        )}
        {sel?.type === "series" && layers && layers.length > 0 && (
          <Timeline
            layers={layers}
            index={idx}
            onIndex={setFrameIdx}
            playing={playing}
            onPlayToggle={() => setPlaying((p) => !p)}
            fps={fps}
            onFps={setFps}
            total={sel.frames!.length}
          />
        )}
      </div>
    </div>
  );
}
