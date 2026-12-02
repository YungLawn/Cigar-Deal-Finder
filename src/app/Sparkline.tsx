import { formatPrice } from "@/lib/format";

/** A tiny price-over-time line. Drawn on the server; no script needed. */
export default function Sparkline({ series, label }: { series: number[]; label?: string }) {
  if (series.length < 2) return null;
  const w = 84;
  const h = 24;
  const pad = 3;
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = max - min || 1;
  const x = (i: number) => pad + (i * (w - pad * 2)) / (series.length - 1);
  const y = (v: number) => h - pad - ((v - min) / span) * (h - pad * 2);
  const pts = series.map((v, i) => `${x(i).toFixed(1)},${(max === min ? h / 2 : y(v)).toFixed(1)}`).join(" ");
  const lastY = max === min ? h / 2 : y(series[series.length - 1]);
  const text = label ?? `Price per cigar over ${series.length} sightings: low ${formatPrice(min)}, high ${formatPrice(max)}, now ${formatPrice(series[series.length - 1])}`;
  return (
    <svg className="spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={text}>
      <title>{text}</title>
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(series.length - 1)} cy={lastY} r="2.5" fill="currentColor" />
    </svg>
  );
}
