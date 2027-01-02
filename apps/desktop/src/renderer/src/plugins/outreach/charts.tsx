import { makeStyles, tokens } from "@fluentui/react-components";
import type { DashboardActivity } from "@growmos/shared";
import { useEffect, useRef, useState } from "react";

/** Checked with the colour-blindness validator on white; the pipeline is one blue, light to dark. */
export const SERIES = { sent: "#257de0", replies: "#e5631f" };
export const FUNNEL = ["#84b9f3", "#519ced", "#2370cd", "#0f4a96"];
export const TRACK = "#cce3fd";

const useStyles = makeStyles({
  box: {
    position: "relative",
    borderRadius: tokens.borderRadiusMedium,
    "& text": { fontSize: "12px", fill: tokens.colorNeutralForeground3, fontFamily: "inherit" },
    ":focus-visible": { outline: "2px solid #0f6cbd", outlineOffset: "2px" },
  },
  tip: {
    position: "absolute",
    top: "6px",
    pointerEvents: "none",
    padding: "8px 12px",
    borderRadius: tokens.borderRadiusLarge,
    background: "#292827",
    color: "#ffffff",
    fontSize: "13px",
    whiteSpace: "nowrap",
    boxShadow: tokens.shadow16,
  },
  row: { display: "flex", alignItems: "center", gap: "8px" },
  key: { width: "12px", height: "3px", borderRadius: "2px" },
  hidden: { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clipPath: "inset(50%)" },
});

const H = 240;
const M = { l: 34, r: 4, t: 10, b: 28 };

/** 1, 2 or 5 times a power of ten: whole numbers, about four lines. */
function niceStep(raw: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  return ([1, 2, 5, 10].find((f) => f * power >= raw) ?? 10) * power;
}

/** A bar with a rounded top and a square foot. */
function bar(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, h, w / 2);
  return `M${x},${y + h}V${y + r}A${r},${r} 0 0 1 ${x + r},${y}H${x + w - r}A${r},${r} 0 0 1 ${x + w},${y + r}V${y + h}Z`;
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

function names(unit: DashboardActivity["unit"], iso: string): { label: string; title: string } {
  const d = new Date(iso);
  const text = (o: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-GB", o);
  if (unit === "month") return { label: text({ month: "short" }), title: text({ month: "long", year: "numeric" }) };
  if (unit === "week") return { label: text({ day: "numeric", month: "short" }), title: `Week of ${text({ day: "numeric", month: "short" })}` };
  return { label: sameDay(d, new Date()) ? "Today" : d.getDate() === 1 ? text({ day: "numeric", month: "short" }) : String(d.getDate()), title: text({ weekday: "short", day: "numeric", month: "short" }) };
}

/** Sent and replies side by side. Point at a day, or use the arrow keys, for its numbers. */
export function ActivityChart({ data }: { data: DashboardActivity }) {
  const c = useStyles();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [on, setOn] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current!;
    const seen = new ResizeObserver(() => setWidth(el.clientWidth));
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  const { points, unit } = data;
  const count = points.length;
  const active = on !== null && on < count ? on : null;
  const plotW = Math.max(0, width - M.l - M.r);
  const plotH = H - M.t - M.b;
  // At least 4 high, so that one email is not a bar over the whole height.
  const peak = Math.max(4, ...points.flatMap((p) => [p.sent, p.replies]));
  const step = niceStep(peak / 4);
  const top = Math.ceil(peak / step) * step;
  const y = (v: number) => M.t + plotH - (v / top) * plotH;
  const band = plotW / count;
  const w = Math.max(2, Math.min(16, (band * 0.62 - 2) / 2));
  const every = Math.ceil(count / Math.max(1, Math.floor(plotW / 48)));
  const at = (i: number) => M.l + i * band;
  const label = (i: number) => i === count - 1 || ((count - 1 - i) % every === 0 && count - 1 - i >= 1);

  return (
    <div
      ref={box}
      className={c.box}
      role="group"
      aria-label="Email activity. Use the arrow keys to read each bar."
      tabIndex={0}
      onFocus={(e) => e.currentTarget.matches(":focus-visible") && setOn(count - 1)}
      onBlur={() => setOn(null)}
      onPointerLeave={() => setOn(null)}
      onKeyDown={(e) => {
        const move = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
        if (!move) return;
        e.preventDefault();
        setOn(Math.max(0, Math.min(count - 1, (active ?? count) + move)));
      }}
    >
      <svg width={width} height={H} aria-hidden="true" style={{ display: "block" }}>
        {width > 0 &&
          Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step).map((t) => (
            <g key={t}>
              <line x1={M.l} x2={width - M.r} y1={y(t)} y2={y(t)} stroke={t === 0 ? "#c8c6c4" : "#edebe9"} shapeRendering="crispEdges" />
              <text x={M.l - 8} y={y(t) + 4} textAnchor="end">
                {t.toLocaleString("en")}
              </text>
            </g>
          ))}
        {width > 0 &&
          points.map((p, i) => {
            const x = at(i) + (band - 2 * w - 2) / 2;
            return (
              <g key={p.start}>
                {active === i && <rect x={at(i) + 1} y={M.t} width={Math.max(1, band - 2)} height={plotH} rx={4} fill="#f3f2f1" />}
                {p.sent > 0 && <path d={bar(x, y(p.sent), w, y(0) - y(p.sent))} fill={SERIES.sent} />}
                {p.replies > 0 && <path d={bar(x + w + 2, y(p.replies), w, y(0) - y(p.replies))} fill={SERIES.replies} />}
                {label(i) && (
                  <text x={Math.min(at(i) + band / 2, width - 18)} y={H - 8} textAnchor="middle">
                    {names(unit, p.start).label}
                  </text>
                )}
                <rect x={at(i)} y={0} width={band} height={H} fill="transparent" onPointerEnter={() => setOn(i)} />
              </g>
            );
          })}
      </svg>
      {active !== null && (
        <div className={c.tip} role="status" style={active > count / 2 ? { right: width - at(active) + 6 } : { left: at(active + 1) + 6 }}>
          <div>{names(unit, points[active].start).title}</div>
          {(["sent", "replies"] as const).map((k) => (
            <div key={k} className={c.row}>
              <span className={c.key} style={{ background: SERIES[k] }} />
              <strong>{points[active][k]}</strong> {k}
            </div>
          ))}
        </div>
      )}
      <table className={c.hidden}>
        <caption>Emails sent and replies</caption>
        <thead>
          <tr>
            <th>Time</th>
            <th>Sent</th>
            <th>Replies</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.start}>
              <td>{names(unit, p.start).title}</td>
              <td>{p.sent}</td>
              <td>{p.replies}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The small line of a tile; its tile says the number. Nothing when there is nothing to draw. */
export function Trend({ values }: { values: number[] }) {
  if (values.length < 2 || values.every((v) => v === values[0])) return null;
  const [w, h, pad] = [72, 32, 6];
  const max = Math.max(...values);
  const min = Math.min(...values);
  const pts = values.map((v, i) => [pad + (i * (w - 2 * pad)) / (values.length - 1), pad + (h - 2 * pad) * (1 - (v - min) / (max - min))]);
  const [x, y] = pts.at(-1)!;
  return (
    <svg width={w} height={h} aria-hidden="true" style={{ flexShrink: 0 }}>
      <polyline points={pts.map((p) => p.join(",")).join(" ")} fill="none" stroke="#b3b0ad" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x} cy={y} r={4} fill={SERIES.sent} stroke="#ffffff" strokeWidth={2} />
    </svg>
  );
}
