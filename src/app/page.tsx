import Link from "next/link";
import { requireUser } from "@/auth/session";
import { getDb } from "@/db";
import { listBrands, listFacets, listRetailers, searchDeals, type DealRow, type DealSort } from "@/deals/store";
import { describeEnd } from "@/lib/ends";
import { estimateEnd, loadEndStats, type EndStats } from "@/deals/estimate";
import AutoSubmitSelect from "./AutoSubmitSelect";
import { formatPrice } from "@/lib/format";
import { tokenize } from "@/lib/text";

type Params = { q?: string; retailer?: string; brand?: string; kind?: string; vitola?: string; wrapper?: string; max?: string; discount?: string; sort?: string; ended?: string; soon?: string; clean?: string };

const KINDS = ["cigar", "sampler", "accessory", "promo", "other"] as const;
const KIND_LABEL: Record<(typeof KINDS)[number], string> = { cigar: "cigar", sampler: "sampler", accessory: "accessory", promo: "store-wide promo", other: "other" };
const num = (s?: string) => (s && Number.isFinite(Number(s)) && Number(s) > 0 ? Number(s) : undefined);

function Deal({ d, now, stats }: { d: DealRow; now: Date; stats: EndStats }) {
  const end = describeEnd(d, now, undefined, undefined, estimateEnd(d, stats));
  const watchQuery = tokenize([d.brand, d.line, d.vitola].filter(Boolean).join(" ") || d.title).join(" ");
  return (
    <article className="deal">
      <div>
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
        {d.kind === "promo" && !d.promo_code && <p className="muted">No code listed in the email{d.url ? "; the offer may apply only through its own link" : ""}</p>}
        <p className="actions">
          {d.url && <a href={d.url} target="_blank" rel="noopener noreferrer nofollow">View at {d.retailer} ↗</a>}
          {(d.link_status === "mismatch" || d.link_status === "dead") && (
            <span className="pill warn" title={d.link_note ?? undefined}>{d.link_status === "dead" ? "Link broken" : "Link may be wrong"}</span>
          )}
          <Link href={`/alerts?q=${encodeURIComponent(watchQuery)}`}>Watch for this</Link>
        </p>
      </div>
      <div className="price">
        {d.sale_price_cents !== null ? (
          <>
            {d.discount_pct !== null && <span className="pill">{d.discount_pct}% off</span>}
            <strong>{formatPrice(d.sale_price_cents)}</strong>
          </>
        ) : (
          <>
            <strong>{d.discount_pct}% off</strong>
            <span className="muted">no price listed</span>
          </>
        )}
        {d.pack_label && <span className="muted">{d.pack_label}</span>}
        {d.unit_price_cents !== null && <span className="unit">{formatPrice(d.unit_price_cents)} each</span>}
        {d.original_price_cents !== null && <s className="muted">{formatPrice(d.original_price_cents)}</s>}
      </div>
    </article>
  );
}

export default async function Deals({ searchParams }: { searchParams: Promise<Params> }) {
  await requireUser();
  const p = await searchParams;
  const db = getDb();
  const maxDollars = num(p.max);
  const minDiscount = num(p.discount);
  const now = new Date();
  const isCigar = p.kind === "cigar";
  const stats = loadEndStats(db, now);
  const facets = listFacets(db, now);
  const brands = listBrands(db, now);
  const brand = brands.find((b) => b.name.toLowerCase() === (p.brand ?? "").toLowerCase())?.name;
  const vitola = isCigar && facets.vitolas.some((f) => f.name === p.vitola) ? p.vitola : undefined;
  const wrapper = isCigar && facets.wrappers.some((f) => f.name === p.wrapper) ? p.wrapper : undefined;
  const deals = searchDeals(db, {
    now,
    brand,
    vitola,
    wrapper,
    endsWithinDays: p.soon === "1" ? 2 : undefined,
    q: p.q,
    retailer: p.retailer || undefined,
    kind: (KINDS as readonly string[]).includes(p.kind ?? "") ? (p.kind as DealRow["kind"]) : undefined,
    maxUnitCents: maxDollars ? Math.round(maxDollars * 100) : undefined,
    minDiscountPct: minDiscount ? Math.round(minDiscount) : undefined,
    includeInactive: p.ended === "1",
    hideFlagged: p.clean === "1",
    sort: (["newest", "unit", "discount", "ending"].includes(p.sort ?? "") ? p.sort : "newest") as DealSort,
    limit: 200,
  });
  const retailers = listRetailers(db);
  const total = (db.prepare("SELECT COUNT(*) n FROM deals").get() as { n: number }).n;
  const filtered = !!(p.q || p.retailer || brand || p.kind || p.max || p.discount || p.ended || p.soon || p.clean || vitola || wrapper);

  return (
    <>
      <form className="filters" action="/">
        <input name="q" defaultValue={p.q} placeholder="Search cigars, e.g. Oliva Serie V" aria-label="Search" />
        <select name="retailer" defaultValue={p.retailer ?? ""} aria-label="Retailer">
          <option value="">All retailers</option>
          {retailers.map((r) => <option key={r}>{r}</option>)}
        </select>
        <select name="brand" defaultValue={brand ?? ""} aria-label="Brand">
          <option value="">All brands</option>
          {brands.map((b) => <option key={b.name} value={b.name}>{b.name} ({b.count})</option>)}
        </select>
        <AutoSubmitSelect name="kind" defaultValue={p.kind ?? ""} aria-label="Type">
          <option value="">All types</option>
          {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </AutoSubmitSelect>
        {isCigar && (
          <>
            <select name="vitola" defaultValue={vitola ?? ""} aria-label="Vitola (size/shape)">
              <option value="">Any vitola</option>
              {facets.vitolas.map((f) => <option key={f.name} value={f.name}>{f.name} ({f.count})</option>)}
            </select>
            <select name="wrapper" defaultValue={wrapper ?? ""} aria-label="Wrapper">
              <option value="">Any wrapper</option>
              {facets.wrappers.map((f) => <option key={f.name} value={f.name}>{f.name} ({f.count})</option>)}
            </select>
          </>
        )}
        <input name="max" defaultValue={p.max} inputMode="decimal" placeholder="Max $ each" aria-label="Maximum price per cigar" size={9} />
        <input name="discount" defaultValue={p.discount} inputMode="numeric" placeholder="Min % off" aria-label="Minimum discount percent" size={8} />
        <select name="sort" defaultValue={p.sort ?? "newest"} aria-label="Sort">
          <option value="newest">Newest</option>
          <option value="unit">Lowest price each</option>
          <option value="discount">Biggest discount</option>
          <option value="ending">Ending soonest</option>
        </select>
        <label className="check"><input type="checkbox" name="soon" value="1" defaultChecked={p.soon === "1"} /> Ending within 2 days</label>
        <label className="check"><input type="checkbox" name="clean" value="1" defaultChecked={p.clean === "1"} /> Hide flagged links</label>
        <label className="check"><input type="checkbox" name="ended" value="1" defaultChecked={p.ended === "1"} /> Show ended</label>
        <button className="primary">Search</button>
      </form>

      {p.q && (
        <p className="muted">
          <Link href={`/alerts?q=${encodeURIComponent(tokenize(p.q).join(" "))}`}>Alert me when “{p.q}” goes on sale →</Link>
        </p>
      )}

      {deals.length === 0 ? (
        <div className="panel">
          {total === 0 ? (
            <p>No deals yet. Subscribe the promo inbox to retailer newsletters, approve each sender on the Senders page, then run a check.</p>
          ) : filtered ? (
            <p>No current deals match. Try fewer words or loosen the filters, or <Link href="/alerts">set an alert</Link> to be told when one appears.</p>
          ) : (
            <p>No current deals. Everything on file has ended or gone stale; tick “Show ended” to see it.</p>
          )}
        </div>
      ) : (
        <>
          <p className="muted">{deals.length} deal{deals.length === 1 ? "" : "s"}</p>
          {deals.map((d) => <Deal key={d.id} d={d} now={now} stats={stats} />)}
        </>
      )}
    </>
  );
}
