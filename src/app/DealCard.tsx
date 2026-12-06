import Link from "next/link";
import type { DealRow } from "@/deals/store";
import type { PriceContext } from "@/deals/history";
import { FLAG_REASONS } from "@/deals/flags";
import { describeEnd } from "@/lib/ends";
import { estimateEnd, type EndStats } from "@/deals/estimate";
import { formatPrice } from "@/lib/format";
import { publicLink } from "@/lib/publicLink";
import { flagDealAction, setEndDateAction, watchDealAction } from "./actions";
import { FROM_PRICE } from "@/extract/subscription";
import Sparkline from "./Sparkline";

export interface CardProps {
  d: DealRow;
  now: Date;
  stats: EndStats;
  ctx?: PriceContext;
  /** The viewer already has a watch for this cigar. */
  /** Someone is signed in; visitors only see the deal itself, with a prompt to sign in to watch it. */
  signedIn: boolean;
  watching: boolean;
  /** The viewer has reported this deal and it's still waiting for review. */
  reported: boolean;
  /** Admin view: how many open reports this deal has. */
  reports?: number;
  /** Admin view: offer "Set end date". */
  admin?: boolean;
}

export function PriceHistory({ ctx }: { ctx?: PriceContext }) {
  if (!ctx) return null;
  const badge =
    ctx.low === "lowest" ? <span className="pill good" title={`Cheaper than all ${ctx.sightings - 1} earlier prices we've seen`}>Lowest we&apos;ve seen</span>
    : ctx.low === "ties" ? <span className="pill good" title="Matches the lowest price we've seen">Ties the lowest</span>
    : null;
  const drop = ctx.drop ? (
    <span className="pill good" title={`Was ${formatPrice(ctx.drop.fromCents)} each at ${ctx.drop.retailer} when we last saw it (${ctx.drop.at.slice(0, 10)})`}>
      ↓ {ctx.drop.pct}% since last time
    </span>
  ) : null;
  if (!badge && !drop && ctx.series.length < 2) return null;
  return (
    <p className="history">
      {drop}
      {badge}
      <Sparkline series={ctx.series} />
      {ctx.typical !== null && ctx.sightings > 2 && <span className="muted">usually {formatPrice(ctx.typical)} each</span>}
    </p>
  );
}

export function DealCard({ d, now, stats, ctx, signedIn, watching, reported, reports, admin }: CardProps) {
  const href = publicLink(d, signedIn);
  // "Starting at $11.99" is the cheapest item of a wider sale, so it reads "from $11.99".
  const fromPrice = FROM_PRICE.test(`${d.title} ${d.conditions ?? ""} ${d.pack_label ?? ""}`);
  const end = describeEnd(d, now, undefined, undefined, estimateEnd(d, stats));
  return (
    <article className="deal">
      <div className="deal-main">
        <h3>{d.title}</h3>
        <p className="muted">
          {d.retailer}
          {d.vitola_group ? ` · ${d.vitola_group}` : ""}
          {d.wrapper_group ? ` · ${d.wrapper_group} wrapper${d.attrs_source === "reference" ? " (looked up)" : ""}` : ""}
          {d.conditions ? ` · ${d.conditions}` : ""}
        </p>
        <p className={`ends ${end.tone}`}>
          <strong>{end.label}</strong>
          <span className="muted"> · {end.detail}</span>
        </p>
        {d.promo_code && <p>Code <code>{d.promo_code}</code></p>}
        {d.kind === "promo" && !d.promo_code && <p className="muted">No code listed in the email{href ? "; the offer may apply only through its own link" : ""}</p>}
        <PriceHistory ctx={ctx} />
        <div className="actions">
          {href && <a className="btn accent" href={href} target="_blank" rel="noopener noreferrer nofollow">View at {d.retailer} ↗</a>}
          {(d.link_status === "mismatch" || d.link_status === "dead") && (
            <span className="pill warn" title={d.link_note ?? undefined}>{d.link_status === "dead" ? "Link broken" : "Link may be wrong"}</span>
          )}
          {d.kind === "cigar" && d.product_key && <Link href={`/compare?q=${encodeURIComponent(d.product_key.replace(/\|/g, " "))}&all=1`} className="btn">Compare prices</Link>}
          {d.kind !== "accessory" && !signedIn && <Link href="/login" className="btn">Sign in to watch</Link>}
          {d.kind !== "accessory" && signedIn && (
            watching ? (
              <span className="muted">Watching ✓</span>
            ) : (
              <form action={watchDealAction}>
                <input type="hidden" name="id" value={d.id} />
                <button className="secondary">Watch this</button>
              </form>
            )
          )}
          {reports ? <span className="pill warn">{reports} report{reports === 1 ? "" : "s"}</span> : null}
        </div>
        {admin && (
          <details className="flag">
            <summary>{d.end_set_at ? "Change end date" : "Set end date"}</summary>
            <form action={setEndDateAction} className="row">
              <input type="hidden" name="id" value={d.id} />
              <label>Last day of the deal (from the shop&apos;s page)
                <input type="date" name="date" required defaultValue={d.expires_at ?? ""} />
              </label>
              <button className="primary">Save</button>
            </form>
            {d.expires_at && (
              <form action={setEndDateAction}>
                <input type="hidden" name="id" value={d.id} />
                <input type="hidden" name="clear" value="1" />
                <button className="secondary">Clear end date</button>
              </form>
            )}
          </details>
        )}
        {!signedIn ? null : reported ? (
          <p className="muted small">You reported this. Thanks, it will be reviewed.</p>
        ) : (
          <details className="flag">
            <summary>Looks wrong?</summary>
            <form action={flagDealAction} className="row">
              <input type="hidden" name="id" value={d.id} />
              <label>What&apos;s wrong
                <select name="reason" required defaultValue="">
                  <option value="" disabled>Choose…</option>
                  {Object.entries(FLAG_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label>Details (optional)<input name="note" maxLength={300} /></label>
              <button className="primary">Report</button>
            </form>
          </details>
        )}
      </div>
      <div className="price">
        {d.sale_price_cents !== null ? (
          <>
            {d.discount_pct !== null && <span className="pill">{d.discount_pct}% off</span>}
            <strong>{fromPrice ? "from " : ""}{formatPrice(d.sale_price_cents)}</strong>
          </>
        ) : (
          <>
            <strong>{d.discount_pct}% off</strong>
            <span className="muted">no price listed</span>
          </>
        )}
        {d.pack_label && !/^(starting at|from|as low as)$/i.test(d.pack_label.trim()) && <span className="muted">{d.pack_label}</span>}
        {d.unit_price_cents !== null && <span className="unit">{formatPrice(d.unit_price_cents)} each</span>}
        {d.original_price_cents !== null && <s className="muted">{formatPrice(d.original_price_cents)}</s>}
      </div>
    </article>
  );
}
