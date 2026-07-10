import { FrameLayer } from "../api";

interface Props {
  layers: FrameLayer[];
  index: number;
  onIndex: (i: number) => void;
  playing: boolean;
  onPlayToggle: () => void;
  fps: number;
  onFps: (f: number) => void;
  total: number;
}

export default function Timeline({
  layers, index, onIndex, playing, onPlayToggle, fps, onFps, total,
}: Props) {
  const i = Math.min(index, layers.length - 1);
  const cur = layers[i];
  const label = cur?.timestamp
    ? new Date(cur.timestamp).toLocaleString("it-IT", {
        dateStyle: "short",
        timeStyle: "short",
      })
    : cur?.frameId;

  return (
    <div className="timeline">
      <button className="play" onClick={onPlayToggle}>
        {playing ? "⏸" : "▶"}
      </button>
      <input
        type="range"
        min={0}
        max={layers.length - 1}
        value={i}
        onChange={(e) => onIndex(Number(e.target.value))}
      />
      <span className="ts">{label}</span>
      <select value={fps} onChange={(e) => onFps(Number(e.target.value))}>
        {[1, 2, 4].map((f) => (
          <option key={f} value={f}>{f} fps</option>
        ))}
      </select>
      {layers.length < total && (
        <span className="muted">{layers.length}/{total} pronti</span>
      )}
    </div>
  );
}
