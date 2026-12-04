import { requireAdmin } from "@/auth/session";
import { getDb } from "@/db";
import { FLAG_REASONS, listOpenFlags } from "@/deals/flags";
import { formatPrice } from "@/lib/format";
import { resolveFlagAction } from "../actions";

export default async function Reports() {
  await requireAdmin();
  const flags = listOpenFlags(getDb());
  return (
    <>
      <h2>Reported deals ({flags.length})</h2>
      <p className="muted">Reports from friends about deals that were read wrongly. A reported deal is left out of the compare page until you close the report. “Mark ended” moves it to the ended deals (for a sale whose page is gone; no end date is guessed, so estimates aren’t skewed). “Hide deal” removes it from the site.</p>
      {flags.length === 0 && <div className="panel"><p>No open reports.</p></div>}
      {flags.map((f) => (
        <article key={f.id} className="deal">
          <div className="deal-main">
            <h3>{f.deal.title}</h3>
            <p className="muted">
              {f.deal.retailer} · {f.deal.sale_price_cents !== null ? formatPrice(f.deal.sale_price_cents) : "no price"}
              {f.deal.pack_label ? ` for ${f.deal.pack_label}` : ""}
              {f.deal.unit_price_cents !== null ? ` · ${formatPrice(f.deal.unit_price_cents)} each` : ""}
              {f.deal.brand ? ` · brand: ${f.deal.brand}` : ""}{f.deal.line ? ` · line: ${f.deal.line}` : ""}{f.deal.vitola ? ` · vitola: ${f.deal.vitola}` : ""}
            </p>
            <p><strong>{FLAG_REASONS[f.reason] ?? f.reason}</strong>{f.note ? `: “${f.note}”` : ""}</p>
            <p className="muted">Reported by {f.reporter ?? "a removed user"} on {f.created_at.slice(0, 10)}{f.reports > 1 ? ` · ${f.reports} reports in all` : ""}</p>
            <p className="actions">
              {f.deal.url && <a className="btn" href={f.deal.url} target="_blank" rel="noopener noreferrer nofollow">Open at {f.deal.retailer} ↗</a>}
            </p>
          </div>
          <div className="stack">
            {(["fixed", "dismissed", "ended", "hidden"] as const).map((r) => (
              <form key={r} action={resolveFlagAction}>
                <input type="hidden" name="deal" value={f.deal.id} />
                <input type="hidden" name="resolution" value={r} />
                <button className={r === "hidden" ? "secondary danger" : "secondary"}>{r === "fixed" ? "Mark fixed" : r === "dismissed" ? "Dismiss" : r === "ended" ? "Mark ended" : "Hide deal"}</button>
              </form>
            ))}
          </div>
        </article>
      ))}
    </>
  );
}
