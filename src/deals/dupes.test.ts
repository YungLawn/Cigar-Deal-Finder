import { test } from "node:test";
import assert from "node:assert/strict";
import { openMemoryDb } from "../db";
import { searchDeals, sameDeal, upsertDeals } from "./store";
import { upgradeDeals } from "./maintenance";
import { inferLink } from "../extract/links";
import { extractDeals } from "../extract";

const NOW = new Date("2026-12-01T12:00:00Z");
const sig = (title: string, price: number | null, pct: number | null = null, packSize: number | null = null) => ({ title, packSize, salePriceCents: price, discountPct: pct });

test("a headline percentage and the same product's price are one deal", () => {
  const a = sig("Working Man's 90+ Rated Five Packs, up to 82% off", null, 82);
  const b = sig("Working Man's 90+ Rated Five Packs (mix-n-match)", 1899, null, 5);
  assert.equal(sameDeal(a, b), true);
  assert.equal(sameDeal(b, a), true);
  assert.equal(sameDeal(sig("Mazo Clearance - up to 90% off", null, 90), sig("Mazo Clearance Grade-A Bundle", 2500)), false, "two-word title is too thin to merge");
  assert.equal(sameDeal(sig("Rocky Patel cigars", null, 49), sig("Rocky Patel Edge Toro", 500)), false);
  assert.equal(sameDeal(sig(a.title, null, 82, 5), sig("Working Man's 90+ Rated Five Packs", 1899, null, 10)), false, "different pack size");
});

function seed() {
  const db = openMemoryDb();
  db.prepare("INSERT INTO messages (message_id, sender_domain, from_addr, subject, received_at, auth_ok, status) VALUES ('m1','s.example','a','s',?,1,'extracted')").run(NOW.toISOString());
  db.prepare("INSERT INTO users (email, name, password_hash, created_at) VALUES ('u@x.com','U','h','t')").run();
  db.prepare("INSERT INTO watches (user_id, label, query, created_at) VALUES (1,'w','working','t')").run();
  return db;
}
const pct = { title: "Working Man's 90+ Rated Five Packs, up to 82% off", kind: "sampler" as const, discountPct: 82, conditions: "up to 82% off" };
const priced = { title: "Working Man's 90+ Rated Five Packs (mix-n-match)", kind: "sampler" as const, salePriceCents: 1899, packSize: 5, packLabel: "5-pack", unitPriceCents: 380, url: "https://s.example/l" };

test("seen first as a percentage, then with its price: one row, keeping its alerts, now priced", () => {
  const db = seed();
  const first = upsertDeals(db, 1, "Cigarpage", [pct], NOW);
  db.prepare("INSERT INTO alerts (watch_id, deal_id, created_at) VALUES (1, ?, 't')").run(first.newIds[0]);
  const second = upsertDeals(db, 1, "Cigarpage", [priced], NOW);
  assert.deepEqual(second.newIds, []);
  const deals = searchDeals(db, { now: NOW });
  assert.equal(deals.length, 1);
  assert.equal(deals[0].sale_price_cents, 1899);
  assert.equal(deals[0].unit_price_cents, 380);
  assert.equal(deals[0].discount_pct, 82);
  assert.equal(deals[0].url, "https://s.example/l");
  assert.equal(deals[0].title, priced.title);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM alerts WHERE deal_id = ?").get(first.newIds[0]) as { n: number }).n, 1);
  // and a repeat of either form changes nothing
  upsertDeals(db, 1, "Cigarpage", [pct, priced], NOW);
  assert.equal(searchDeals(db, { now: NOW }).length, 1);
});

test("seen first with its price, then as a percentage: still one row", () => {
  const db = seed();
  upsertDeals(db, 1, "Cigarpage", [priced], NOW);
  upsertDeals(db, 1, "Cigarpage", [pct], NOW);
  const deals = searchDeals(db, { now: NOW });
  assert.equal(deals.length, 1);
  assert.equal(deals[0].sale_price_cents, 1899);
});

const TEXT = `90+ RATED FIVERS FOR THE WORKING MAN [L9]

[IMG1] 90+ RATED FIVERS FOR THE WORKING MAN [L10]

All cream, top o’ the crop. Buy-more-save-more 90+ rated catnip action. [L11]

[IMG2] BUY 4, SAVE MORE [L13]

Rocky Patel's Playing the Hits with a 20-Cigar Sampler Only $99.99

SHOP NOW [L12]

[IMG3] View product recommended for you [L14]

[IMG4] View product recommended for you [L15]

[IMG5]
ACID Kuba Kuba + FREE Ashtray! 40% OFF! [L18]`;
const links = Array.from({ length: 20 }, (_, i) => `https://s.example/${i + 1}`);

test("a link is found from the email's own layout when the model named none", () => {
  const find = (title: string, imageIndex?: number) => inferLink({ text: TEXT, links, title, imageIndex });
  assert.equal(find("Working Man's 90+ Rated Five Packs, up to 82% off"), "https://s.example/9", "line that mentions the product");
  assert.equal(find("Rocky Patel Greatest Hits 20-Cigar Sampler"), "https://s.example/12", "button under the product text");
  assert.equal(find("Arturo Fuente 8-5-8 Maduro", 4), "https://s.example/15", "same line as the image it was read from");
  assert.equal(find("ACID Kuba Kuba 10 Cigar Ashtray Assortment", 5), "https://s.example/18");
  assert.equal(find("Something entirely different"), undefined, "no guess when nothing fits");
  assert.equal(inferLink({ text: "Widget [L30]", links: ["https://s.example/1"], title: "Widget" }), undefined, "never a link number the email doesn't have");
});

test("extractDeals fills in the link when the model leaves it out; the model's own choice still wins", async () => {
  const r = await extractDeals(
    async () => ({
      deals: [
        { title: "Working Man's 90+ Rated Five Packs", kind: "sampler", sale_price: 18.99, pack_size: 5 },
        { title: "Rocky Patel Greatest Hits 20-Cigar Sampler", kind: "sampler", sale_price: 99.99, link_index: 2 },
      ],
    }),
    { retailer: "R", subject: "Sale", date: NOW, text: TEXT, links },
  );
  assert.equal(r.deals[0].url, "https://s.example/9");
  assert.equal(r.deals[1].url, "https://s.example/2");
});

test("the upgrade merges existing twins and gives link-less deals their link", () => {
  const db = seed();
  db.prepare("UPDATE messages SET text_body = ?, links_json = ?, images_json = ? WHERE id = 1").run(TEXT, JSON.stringify(links), JSON.stringify(["https://cdn/1.jpg", "https://cdn/2.jpg"]));
  const ins = db.prepare(
    `INSERT INTO deals (retailer, message_id, title, kind, sale_price_cents, discount_pct, pack_size, search_text, dedupe_key, first_seen_at, last_seen_at, image_url)
     VALUES ('Cigarpage', 1, ?, 'sampler', ?, ?, ?, ' x ', ?, ?, ?, ?)`,
  );
  ins.run(pct.title, null, 82, null, "k1", "2026-11-30T00:00:00Z", "2026-11-30T00:00:00Z", null);
  ins.run(priced.title, 1899, null, 5, "k2", "2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z", "https://cdn/1.jpg");
  db.prepare("DELETE FROM state WHERE key = 'deals_upgrade'").run();
  upgradeDeals(db);
  const deals = searchDeals(db, { now: NOW });
  assert.equal(deals.length, 1);
  assert.equal(deals[0].sale_price_cents, 1899, "the surviving row is the priced one");
  assert.equal(deals[0].first_seen_at, "2026-11-30T00:00:00Z", "keeps the earliest sighting");
  assert.equal(deals[0].url, "https://s.example/9");
});

test("the upgrade removes deals read from per-recipient recommendation pictures", () => {
  const db = seed();
  const ins = db.prepare(
    `INSERT INTO deals (retailer, message_id, title, kind, sale_price_cents, search_text, dedupe_key, first_seen_at, last_seen_at, image_url) VALUES ('Shop', 1, ?, 'cigar', 1000, ' x ', ?, 't', 't', ?)`,
  );
  ins.run("Baccarat Rothschild Natural", "p1", "https://recs.listrakbi.com/composer/image/abc/1.jpg");
  ins.run("Real banner deal", "p2", "https://cdn.shop.example/banner.jpg");
  db.prepare("DELETE FROM state WHERE key = 'deals_upgrade'").run();
  upgradeDeals(db);
  assert.deepEqual(searchDeals(db, { now: NOW }).map((d) => d.title), ["Real banner deal"]);
});
