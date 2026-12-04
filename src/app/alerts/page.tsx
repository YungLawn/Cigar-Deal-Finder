import Logo from "../Logo";
import { requireUser } from "@/auth/session";
import { getDb } from "@/db";
import { listAlerts, listWatches } from "@/alerts/engine";
import { formatPrice } from "@/lib/format";
import { describeEnd } from "@/lib/ends";
import { estimateEnd, loadEndStats } from "@/deals/estimate";
import { publicLink } from "@/lib/publicLink";
import { addWatchAction, deleteWatchAction, markReadAction, toggleWatchAction } from "../actions";

export default async function Alerts({ searchParams }: { searchParams: Promise<{ q?: string; error?: string }> }) {
  const user = await requireUser();
  const { q, error } = await searchParams;
  const db = getDb();
  const stats = loadEndStats(db);
  const alerts = listAlerts(db, user.id, { limit: 100 });
  const watches = listWatches(db, user.id);
  const unread = alerts.filter((a) => !a.read_at).length;

  return (
    <>
      <section className="panel">
        <h2>New watch</h2>
        {error && <p className="error">{error}</p>}
        <form action={addWatchAction} className="row">
          <label>Words to match<input name="query" defaultValue={q} placeholder="e.g. Padron 1964" required /></label>
          <label>Max $ per cigar<input name="max" inputMode="decimal" placeholder="optional" size={8} /></label>
          <label>Min % off<input name="discount" inputMode="numeric" placeholder="optional" size={6} /></label>
          <label>Name<input name="label" placeholder="optional" /></label>
          <button className="primary">Add watch</button>
        </form>
        <p className="muted">You&apos;re alerted when a new deal contains all of the words and meets your limits. Deals with no per-cigar price never match a price limit.</p>
      </section>

      <section>
        <div className="between">
          <h2>Alerts {unread > 0 && <span className="badge">{unread} new</span>}</h2>
          {unread > 0 && <form action={markReadAction}><button className="secondary">Mark all read</button></form>}
        </div>
        {alerts.length === 0 && <div className="empty"><Logo size={56} /><p className="muted">Nothing yet. Alerts appear here (and by email) when a matching deal arrives.</p></div>}
        {alerts.map((a) => (
          <article key={a.id} className={`deal ${a.read_at ? "" : "unread"}`}>
            <div>
              <h3>{a.deal.title}</h3>
              <p className="muted">Watch “{a.watch_label}” · {a.deal.retailer} · {a.created_at.slice(0, 10)}</p>
              {publicLink(a.deal, true) && <p className="actions"><a className="btn accent" href={publicLink(a.deal, true) ?? undefined} target="_blank" rel="noopener noreferrer nofollow">View at {a.deal.retailer} ↗</a></p>}
              {a.deal.promo_code && <p>Code <code>{a.deal.promo_code}</code></p>}
              {(() => { const e = describeEnd(a.deal, new Date(), undefined, undefined, estimateEnd(a.deal, stats)); return <p className={`ends ${e.tone}`}><strong>{e.label}</strong><span className="muted"> · {e.detail}</span></p>; })()}
            </div>
            <div className="price">
              {a.deal.sale_price_cents !== null ? (
                <>
                  <strong>{formatPrice(a.deal.sale_price_cents)}</strong>
                  {a.deal.unit_price_cents !== null && <span className="unit">{formatPrice(a.deal.unit_price_cents)} each</span>}
                  {a.deal.discount_pct !== null && <span className="pill">{a.deal.discount_pct}% off</span>}
                </>
              ) : (
                <strong>{a.deal.discount_pct}% off</strong>
              )}
            </div>
          </article>
        ))}
      </section>

      <section>
        <h2>Your watches</h2>
        {watches.length === 0 && <p className="muted">No watches yet.</p>}
        {watches.map((w) => (
          <div key={w.id} className="deal slim">
            <div>
              <strong>{w.label}</strong> <span className="muted">“{w.query}”
                {w.max_unit_price_cents !== null && ` · under ${formatPrice(w.max_unit_price_cents)} each`}
                {w.min_discount_pct !== null && ` · ${w.min_discount_pct}%+ off`}
                {!w.active && " · paused"}</span>
            </div>
            <div className="actions">
              <form action={toggleWatchAction}>
                <input type="hidden" name="id" value={w.id} />
                <input type="hidden" name="active" value={w.active ? "0" : "1"} />
                <button className="secondary">{w.active ? "Pause" : "Resume"}</button>
              </form>
              <form action={deleteWatchAction}>
                <input type="hidden" name="id" value={w.id} />
                <button className="secondary danger">Delete</button>
              </form>
            </div>
          </div>
        ))}
      </section>
    </>
  );
}

