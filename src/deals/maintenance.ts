import type { DatabaseSync } from "node:sqlite";
import { dedupeKey, sameDeal, searchTextFor } from "./store";
import { vitolaGroup, wrapperGroup } from "./attributes";
import { inferLink } from "../extract/links";
import { isPersonalizedImage } from "../mail/clean";

const VERSION = "5";

interface Row {
  id: number;
  retailer: string;
  title: string;
  brand: string | null;
  line: string | null;
  vitola: string | null;
  wrapper: string | null;
  pack_size: number | null;
  sale_price_cents: number | null;
  discount_pct: number | null;
  mail_count: number;
  first_seen_at: string;
  last_seen_at: string;
  expires_at: string | null;
  image_url: string | null;
}

/**
 * Rows saved before the extractor learned two things: a price ceiling ("Deals under $35") is not a
 * product, and "25% off orders of $99+" is a store-wide promo whose $99 was wrongly kept as its price.
 * They are removed; the re-read of stored mail records the promo properly. Deals read from
 * personalized recommendation pictures are removed too.
 */
function isLegacyJunk(r: Row): boolean {
  const ceiling = !r.brand && r.pack_size === null && /\b(under|below|less than|up to)\s+\$\s?\d/i.test(r.title);
  const minSpendPromo = /\b\d+%\s*off\b.*\b(orders?|purchases?)\b.*\$\s?\d/i.test(r.title);
  // Read from a per-recipient "recommended for you" picture: the name and the link can't be trusted to agree.
  const personalized = r.image_url !== null && isPersonalizedImage(r.image_url);
  return ceiling || minSpendPromo || personalized;
}

/**
 * One-time upgrade of deals saved by an older version: fill in vitola/wrapper groups, rebuild
 * search text, and recompute duplicate keys (merging deals that are the same offer written two ways).
 */
export function upgradeDeals(db: DatabaseSync): void {
  const done = db.prepare("SELECT value FROM state WHERE key = 'deals_upgrade'").get() as { value: string } | undefined;
  if (done?.value === VERSION) return;

  // Priced deals first, so a discount-only twin merges into the deal that has the price.
  const rows = db.prepare("SELECT * FROM deals ORDER BY sale_price_cents IS NULL, id").all() as unknown as Row[];
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("UPDATE deals SET dedupe_key = 'tmp:' || id"); // avoid transient UNIQUE clashes
    const keeper = new Map<string, Row>();
    const setKey = db.prepare("UPDATE deals SET dedupe_key = ?, vitola_group = ?, wrapper_group = ?, search_text = ? WHERE id = ?");
    const merge = db.prepare("UPDATE deals SET mail_count = ?, first_seen_at = ?, last_seen_at = ?, expires_at = COALESCE(expires_at, ?) WHERE id = ?");
    const moveAlerts = db.prepare("UPDATE OR IGNORE alerts SET deal_id = ? WHERE deal_id = ?");
    const drop = db.prepare("DELETE FROM deals WHERE id = ?");

    for (const r of rows) {
      if (isLegacyJunk(r)) {
        drop.run(r.id);
        continue;
      }
      const key = dedupeKey(r.retailer, { title: r.title, packSize: r.pack_size ?? undefined, salePriceCents: r.sale_price_cents ?? undefined, discountPct: r.discount_pct });
      const sig = (x: Row) => ({ title: x.title, packSize: x.pack_size, salePriceCents: x.sale_price_cents, discountPct: x.discount_pct });
      // Same offer written two ways ("Jas Sum Kral" vs "Jas Sum Kral Nica Uber-Bouty Darlings").
      const keep = keeper.get(key) ?? [...keeper.values()].find((k) => k.retailer.toLowerCase() === r.retailer.toLowerCase() && sameDeal(sig(k), sig(r)));
      if (keep) {
        keep.mail_count += r.mail_count;
        keep.first_seen_at = keep.first_seen_at < r.first_seen_at ? keep.first_seen_at : r.first_seen_at;
        keep.last_seen_at = keep.last_seen_at > r.last_seen_at ? keep.last_seen_at : r.last_seen_at;
        merge.run(keep.mail_count, keep.first_seen_at, keep.last_seen_at, r.expires_at, keep.id);
        moveAlerts.run(keep.id, r.id);
        drop.run(r.id);
        continue;
      }
      keeper.set(key, r);
      const vg = vitolaGroup(r.vitola, r.title);
      const wg = wrapperGroup(r.wrapper, r.title);
      setKey.run(key, vg, wg, searchTextFor(r.retailer, { ...r, vitolaGroup: vg, wrapperGroup: wg }), r.id);
    }
    // Deals saved without a link: take it from the stored email, the way new ones now do.
    const noLink = db.prepare("SELECT id, title, message_id, image_url FROM deals WHERE url IS NULL").all() as unknown as { id: number; title: string; message_id: number; image_url: string | null }[];
    const msg = db.prepare("SELECT text_body, links_json, images_json FROM messages WHERE id = ?");
    const setUrl = db.prepare("UPDATE deals SET url = ? WHERE id = ?");
    for (const d of noLink) {
      const m = msg.get(d.message_id) as { text_body: string | null; links_json: string | null; images_json: string | null } | undefined;
      if (!m?.text_body || !m.links_json) continue;
      const images = m.images_json ? (JSON.parse(m.images_json) as string[]) : [];
      const at = d.image_url ? images.indexOf(d.image_url) : -1;
      const url = inferLink({ text: m.text_body, links: JSON.parse(m.links_json) as string[], title: d.title, imageIndex: at >= 0 ? at + 1 : undefined });
      if (url) setUrl.run(url, d.id);
    }
    db.prepare("INSERT INTO state (key, value) VALUES ('deals_upgrade', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(VERSION);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
