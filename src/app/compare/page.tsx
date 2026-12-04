import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/auth/session";
import { getDb } from "@/db";
import { compareProducts } from "@/deals/compare";
import { formatPrice } from "@/lib/format";
import { publicLink } from "@/lib/publicLink";
import { PriceHistory } from "../DealCard";
import Logo from "../Logo";

export default async function Compare({ searchParams }: { searchParams: Promise<{ q?: string; all?: string }> }) {
  const user = await getCurrentUser();
  if (user && !user.terms_accepted) redirect("/welcome");
  const { q, all } = await searchParams;
  const r = compareProducts(getDb(), { q, includeSingle: all === "1", limit: 100 });

  return (
    <>
      <form className="filters" action="/compare">
        <input name="q" defaultValue={q} placeholder="Filter, e.g. Oliva Serie V" aria-label="Filter" />
        <label className="check"><input type="checkbox" name="all" value="1" defaultChecked={all === "1"} /> Include cigars only one retailer has</label>
        <button className="primary">Filter</button>
      </form>
      <p className="muted">
        The same brand, line and size, matched across retailers and ranked by price per cigar. {r.compared} cigar{r.compared === 1 ? "" : "s"} on sale at two or more retailers
        {all === "1" ? "" : ` (${r.singleOnly} more at only one)`}.
      </p>

      {r.groups.length === 0 && (
        <div className="panel empty">
          <Logo size={56} />
          <p>Nothing to compare yet. A cigar shows up here once two retailers have a current deal on it with a known size and a per-cigar price.</p>
        </div>
      )}

      {r.groups.map((g) => (
        <article key={`${g.key}|${g.wrapper ?? ""}`} className="deal compare">
          <div className="deal-main">
            <h3>{g.name}{g.wrapper ? <span className="muted"> · {g.wrapper}</span> : null}</h3>
            <table className="mini">
              <thead><tr><th>Retailer</th><th>Each</th><th>Deal</th><th></th></tr></thead>
              <tbody>
                {g.offers.map((o, i) => (
                  <tr key={o.deal.id} className={i === 0 ? "best" : undefined}>
                    <td>{o.deal.retailer}{i === 0 && g.offers.length > 1 ? <span className="pill good">Best</span> : null}</td>
                    <td><strong>{formatPrice(o.unit)}</strong>{i > 0 ? <span className="muted"> +{formatPrice(o.unit - g.offers[0].unit)}</span> : null}</td>
                    <td className="muted">{o.deal.pack_label ?? "—"}{o.deal.promo_code ? ` · code ${o.deal.promo_code}` : ""}</td>
                    <td>{(() => { const href = publicLink(o.deal, !!user); return href ? <a className="btn" href={href} target="_blank" rel="noopener noreferrer nofollow">View ↗</a> : null; })()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <PriceHistory ctx={g.context} />
          </div>
          {g.savingsCents !== null && g.savingsCents > 0 && (
            <div className="price">
              <span className="pill">Save {g.savingsPct}%</span>
              <strong>{formatPrice(g.offers[0].unit)}</strong>
              <span className="unit">{formatPrice(g.savingsCents)} less each than {g.offers[1].deal.retailer}</span>
            </div>
          )}
        </article>
      ))}
      <p className="muted"><Link href="/">Back to all deals</Link></p>
    </>
  );
}
