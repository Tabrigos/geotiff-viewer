import { ContourParams, RenderParams } from "../types";

const COLORMAPS = ["viridis", "turbo", "plasma", "inferno", "magma", "terrain", "gray"];

/** arrotonda a un passo "bello" (1-2-5 per decade) */
function niceStep(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 10;
  const pow = Math.pow(10, Math.floor(Math.log10(x)));
  const m = x / pow;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * pow;
}

interface Props {
  name: string;
  info: any;
  stats: any;
  params: RenderParams;
  onChange: (p: RenderParams) => void;
  opacity: number;
  onOpacity: (v: number) => void;
}

export default function Controls({
  name, info, stats, params, onChange, opacity, onOpacity,
}: Props) {
  const count: number = info?.count ?? info?.band_descriptions?.length ?? 1;
  const set = (patch: Partial<RenderParams>) => onChange({ ...params, ...patch });

  const autoRescale = () => {
    const b = stats?.[`b${params.band}`] ?? stats?.b1;
    if (b) {
      set({ rescale: [b.percentile_2 ?? b.min, b.percentile_98 ?? b.max] });
    }
  };

  const bandOptions = Array.from({ length: count }, (_, i) => i + 1);

  const defaultContours = (): ContourParams => {
    const b = stats?.[`b${params.band}`] ?? stats?.b1;
    const span = b
      ? (b.percentile_98 ?? b.max) - (b.percentile_2 ?? b.min)
      : NaN;
    return { interval: niceStep(span / 8), smooth: 1, dark: false };
  };

  const setContours = (patch: Partial<ContourParams>) =>
    set({ contours: { ...params.contours!, ...patch } });

  return (
    <div className="controls">
      <div className="controls-title">{name}</div>

      {count >= 3 && (
        <label className="row">
          <input
            type="checkbox"
            checked={!!params.rgb}
            onChange={(e) =>
              set({ rgb: e.target.checked ? [1, 2, 3] : null, hillshade: false })
            }
          />
          composizione RGB
        </label>
      )}

      {params.rgb ? (
        <div className="row">
          {(["R", "G", "B"] as const).map((ch, i) => (
            <label key={ch}>
              {ch}
              <select
                value={params.rgb![i]}
                onChange={(e) => {
                  const rgb = [...params.rgb!] as [number, number, number];
                  rgb[i] = Number(e.target.value);
                  set({ rgb });
                }}
              >
                {bandOptions.map((b) => (
                  <option key={b} value={b}>{b}</option>
                ))}
              </select>
            </label>
          ))}
        </div>
      ) : (
        <>
          {count > 1 && (
            <label className="row">
              banda
              <select
                value={params.band}
                onChange={(e) => set({ band: Number(e.target.value) })}
              >
                {bandOptions.map((b) => (
                  <option key={b} value={b}>{b}</option>
                ))}
              </select>
            </label>
          )}
          <label className="row">
            colormap
            <select
              value={params.colormap}
              disabled={params.hillshade}
              onChange={(e) => set({ colormap: e.target.value })}
            >
              <option value="">nessuna</option>
              {COLORMAPS.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </label>
          <label className="row">
            <input
              type="checkbox"
              checked={params.hillshade}
              onChange={(e) => set({ hillshade: e.target.checked })}
            />
            hillshade
          </label>
          <label className="row">
            <input
              type="checkbox"
              checked={!!params.contours}
              onChange={(e) =>
                set({ contours: e.target.checked ? defaultContours() : null })
              }
            />
            isolinee
          </label>
          {params.contours && (
            <>
              <div className="row rescale">
                <label>
                  intervallo
                  <input
                    type="number"
                    step="any"
                    min={0}
                    value={params.contours.interval}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (v > 0) setContours({ interval: v });
                    }}
                  />
                </label>
                <label title="sigma del prefiltro gaussiano: alzalo se le linee sono rumorose">
                  smooth
                  <input
                    type="number"
                    step={0.5}
                    min={0}
                    max={16}
                    value={params.contours.smooth}
                    onChange={(e) =>
                      setContours({ smooth: Math.max(0, Number(e.target.value)) })
                    }
                  />
                </label>
              </div>
              <label className="row">
                <input
                  type="checkbox"
                  checked={params.contours.dark}
                  onChange={(e) => setContours({ dark: e.target.checked })}
                />
                linee scure
              </label>
            </>
          )}
        </>
      )}

      <label className="row">
        opacità
        <input
          type="range"
          min={0.1}
          max={1}
          step={0.05}
          value={opacity}
          onChange={(e) => onOpacity(Number(e.target.value))}
        />
        <span className="muted">{Math.round(opacity * 100)}%</span>
      </label>

      {!params.hillshade && (
        <div className="row rescale">
          <label>
            min
            <input
              type="number"
              step="any"
              value={params.rescale?.[0] ?? ""}
              onChange={(e) =>
                set({ rescale: [Number(e.target.value), params.rescale?.[1] ?? 0] })
              }
            />
          </label>
          <label>
            max
            <input
              type="number"
              step="any"
              value={params.rescale?.[1] ?? ""}
              onChange={(e) =>
                set({ rescale: [params.rescale?.[0] ?? 0, Number(e.target.value)] })
              }
            />
          </label>
          <button onClick={autoRescale} title="2°–98° percentile">auto</button>
        </div>
      )}
    </div>
  );
}
