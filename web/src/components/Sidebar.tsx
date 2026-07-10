import { CatalogItem } from "../types";

interface Props {
  items: CatalogItem[];
  selectedId: string | null;
  onSelect: (item: CatalogItem) => void;
}

export default function Sidebar({ items, selectedId, onSelect }: Props) {
  return (
    <aside className="sidebar">
      <h1>GeoTIFF Viewer</h1>
      {items.length === 0 && (
        <p className="muted">
          Nessun GeoTIFF in <code>./data</code>. Genera i dati di esempio:{" "}
          <code>podman compose run --rm sample-data</code>
        </p>
      )}
      <ul>
        {items.map((it) => {
          const readyCount =
            it.type === "series" ? it.frames!.filter((f) => f.ready).length : undefined;
          const selectable =
            it.type === "raster" ? !!it.ready : (readyCount ?? 0) > 0;
          const meta = it.error
            ? "errore"
            : it.type === "series"
              ? `${readyCount}/${it.frames!.length}`
              : it.ready
                ? ""
                : "conversione…";
          return (
            <li
              key={it.id}
              title={it.error ?? it.id}
              className={
                (selectedId === it.id ? "sel" : "") + (selectable ? "" : " disabled")
              }
              onClick={() => selectable && onSelect(it)}
            >
              <span className="kind">{it.type === "series" ? "▶" : "▦"}</span>
              <span className="name">{it.name}</span>
              <span className="meta muted">{meta}</span>
            </li>
          );
        })}
      </ul>
      <footer className="muted">i file arrivano da ./data (sola lettura)</footer>
    </aside>
  );
}
