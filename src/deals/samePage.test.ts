import { test } from "node:test";
import assert from "node:assert/strict";
import { openMemoryDb } from "../db";
import { searchDeals } from "./store";
import { mergeSamePageDeals } from "./samePage";
import { estimateAccuracy, loadEndStats } from "./estimate";
import { describeEnd } from "../lib/ends";

const NOW = new Date("2026-12-04T15:00:00Z");

function db0() {
  const db = openMemoryDb();
  db.prepare("INSERT INTO users (email, name, password_hash, is_admin, created_at) VALUES ('a@x.com','A','h',1,'t')").run();
  return db;
}
let n = 0;
function msg(db: ReturnType<typeof openMemoryDb>, at: string, status = "extracted", domain = "cigarpage.com") {
  return Number(db.prepare("INSERT INTO messages (message_id, sender_domain, from_addr, subject, received_at, auth_ok, status) VALUES (?,?,?,?,?,1,?)").run(`m${++n}`, domain, `a@${domain}`, "s", at, status).lastInsertRowid);
}
function deal(db: ReturnType<typeof openMemoryDb>, o: { title: string; first: string; last?: string; page?: string | null; mails?: number; expires?: string | null; retailer?: string; message?: number }) {
  const m = o.message ?? msg(db, o.first);
  const url = "https://click.example/x" + n;
  return Number(db.prepare(
    `INSERT INTO deals (retailer, message_id, title, kind, sale_price_cents, search_text, dedupe_key, first_seen_at, last_seen_at, mail_count, expires_at, url, link_url, link_final_url, link_status)
     VALUES (?, ?, ?, 'sampler', 3999, ' x ', ?, ?, ?, ?, ?, ?, ?, ?, 'blocked')`,
  ).run(o.retailer ?? "Cigarpage", m, o.title, `k${n}-${o.title}`, o.first, o.last ?? o.first, o.mails ?? 1, o.expires ?? null, url, url, o.page === undefined ? "https://www.cigarpage.com/romeo-vs-the-world?utm_source=x" : o.page).lastInsertRowid);
}
const titles = (db: ReturnType<typeof openMemoryDb>) => (db.prepare("SELECT title FROM deals ORDER BY id").all() as any[]).map((r) => r.title);

test("the same deal advertised twice on one page becomes one deal, counted from its first email", () => {
  const db = db0();
  const a = deal(db, { title: "Romeo Versus The World 5v5 Smash Packs", first: "2026-12-02T23:00:00Z", mails: 1 });
  db.prepare("INSERT INTO watches (user_id, label, query, created_at) VALUES (1, 'Romeo', 'romeo', 't')").run();
  db.prepare("INSERT INTO alerts (watch_id, deal_id, created_at) VALUES (1, ?, 't')").run(a);
  const b = deal(db, { title: "Romeo Versus The World 5v5 Smash Packs", first: "2026-12-03T19:00:00Z", mails: 1 });
  assert.equal(mergeSamePageDeals(db, NOW), 1);
  const rows = db.prepare("SELECT id, first_seen_at, mail_count FROM deals").all() as any[];
  assert.deepEqual(rows.map((r) => [r.id, r.first_seen_at, r.mail_count]), [[b, "2026-12-02T23:00:00Z", 2]], "the newer row stays, dated from the first email");
  assert.equal((db.prepare("SELECT deal_id FROM alerts").get() as any).deal_id, b, "alerts follow the deal");
  assert.equal(mergeSamePageDeals(db, NOW), 0, "nothing left to merge");
});

test("only similar titles on the same, specific page within one run are merged", () => {
  const db = db0();
  deal(db, { title: "Fiver Madness: 5-pack mix and match", first: "2026-12-01T15:00:00Z" });
  deal(db, { title: "Black Friday Fiver Madness - 5 Packs", first: "2026-12-02T15:00:00Z" });
  deal(db, { title: "Gurkha 5-Star Sampler Mayhem", first: "2026-12-02T16:00:00Z" }); // same page, different deal
  deal(db, { title: "Camacho Smackdown Combos", first: "2026-12-01T15:00:00Z", page: "https://www.cigarpage.com/" });
  deal(db, { title: "Camacho Smackdown Combos", first: "2026-12-02T15:00:00Z", page: "https://www.cigarpage.com/?utm_source=y" }); // home page
  deal(db, { title: "Nub Box-Pressed Bonanza", first: "2026-11-01T15:00:00Z", last: "2026-11-02T15:00:00Z", page: "https://www.cigarpage.com/redux-on-nub-boxes" });
  deal(db, { title: "Nub Box-Pressed Bonanza", first: "2026-11-20T15:00:00Z", page: "https://www.cigarpage.com/redux-on-nub-boxes" }); // came back weeks later
  deal(db, { title: "Mazo Clearance", first: "2026-11-20T15:00:00Z", expires: "2026-11-21", page: "https://www.cigarpage.com/clearance-mazo-time" });
  deal(db, { title: "Mazo Clearance", first: "2026-11-23T15:00:00Z", page: "https://www.cigarpage.com/clearance-mazo-time" }); // earlier run had ended
  deal(db, { title: "Mazo Clearance", first: "2026-11-23T15:00:00Z", retailer: "Other Shop", page: "https://www.cigarpage.com/clearance-mazo-time" });
  assert.equal(mergeSamePageDeals(db, NOW), 1);
  assert.ok(!titles(db).includes("Fiver Madness: 5-pack mix and match"), "the two Fiver Madness rows merged into the newer");
  assert.equal(titles(db).length, 9);
});

test("a regular in a shop's emails that drops out of the latest ones reads Probably over", () => {
  const db = db0();
  const first = msg(db, "2026-12-01T14:00:00Z");
  const regular = deal(db, { title: "Jas Sum Kral Nica", first: "2026-12-01T14:00:00Z", last: "2026-12-02T14:00:00Z", mails: 7, message: first, page: null });
  const once = deal(db, { title: "One-email deal", first: "2026-12-02T14:00:00Z", mails: 1, message: first, page: null });
  for (const t of ["2026-12-02T20:00:00Z", "2026-12-03T01:00:00Z", "2026-12-03T14:00:00Z"]) msg(db, t);
  msg(db, "2026-12-03T16:00:00Z", "skipped"); // emails without deals don't count
  msg(db, "2026-12-03T17:00:00Z", "extracted", "other.com"); // nor do other senders
  const show = (id: number) => {
    const d = searchDeals(db, { now: NOW }).find((x) => x.id === id)!;
    return describeEnd(d, NOW, "America/New_York");
  };
  assert.equal(searchDeals(db, { now: NOW }).find((x) => x.id === regular)!.mails_since, 3);
  assert.notEqual(show(regular).label, "Probably over", "3 emails without it is not enough");
  msg(db, "2026-12-03T19:00:00Z");
  assert.equal(show(regular).label, "Probably over");
  assert.match(show(regular).detail, /Was in 7 emails, but not in this shop's last 4/);
  assert.notEqual(show(once).label, "Probably over", "a deal from a single email says nothing by dropping out");
});

test("accuracy: each known end date is checked against the retailer's other deals", () => {
  const db = db0();
  const runs = [4, 4, 4, 1, 4, 7];
  runs.forEach((r, i) => {
    const first = new Date(Date.UTC(2026, 10, 1 + i * 3, 17));
    const end = new Date(first.getTime() + r * 86_400_000).toISOString().slice(0, 10);
    const id = deal(db, { title: `deal ${i}`, first: first.toISOString(), expires: end, page: null });
    // Every deal but the first had its date set from the shop's page; the first stated it in the email.
    if (i > 0) db.prepare("UPDATE deals SET end_set_at = ? WHERE id = ?").run(NOW.toISOString(), id);
  });
  for (let i = 0; i < 5; i++) deal(db, { title: `stated ${i}`, first: `2026-11-0${1 + i}T17:00:00Z`, expires: `2026-11-0${3 + i}`, retailer: "Always Dated", page: null });
  const [a, ...rest] = estimateAccuracy(db, "America/New_York");
  assert.equal(a.retailer, "Cigarpage");
  assert.equal(a.checked, 5, "only the dates set from the shop's page are scored");
  assert.equal(a.inWindow, 3, "the 1-day and 7-day runs fall outside the others' window");
  assert.equal(a.typicalMiss, 0, "most runs were exactly the typical 4 days");
  assert.deepEqual([a.early, a.late], [1, 1]);
  assert.equal(rest.length, 0, "a shop whose emails state every end date is not scored");
});

test("the same coupon code for the same discount is one offer, however differently it's titled", () => {
  const db = db0();
  const promo = (title: string, first: string, code: string, pct: number) => {
    const id = deal(db, { title, first, expires: "2026-12-05", retailer: "Gothamcigars", page: null });
    db.prepare("UPDATE deals SET promo_code = ?, discount_pct = ?, sale_price_cents = NULL, kind = 'promo' WHERE id = ?").run(code, pct, id);
    return id;
  };
  promo("10% off your first order (new subscriber code M2SM-VSB4-IM5W)", "2026-12-02T15:00:00Z", "M2SM-VSB4-IM5W", 10);
  const newer = promo("10% off store-wide welcome offer (code M2SM-VSB4-IM5W)", "2026-12-03T15:00:00Z", "m2sm-vsb4-im5w", 10);
  promo("15% off cigars (code M2SM-VSB4-IM5W)", "2026-12-03T16:00:00Z", "M2SM-VSB4-IM5W", 15); // same code, different discount
  promo("10% off accessories (code ACC10)", "2026-12-03T16:00:00Z", "ACC10", 10);
  assert.equal(mergeSamePageDeals(db, NOW), 1);
  assert.deepEqual(titles(db), ["10% off store-wide welcome offer (code M2SM-VSB4-IM5W)", "15% off cigars (code M2SM-VSB4-IM5W)", "10% off accessories (code ACC10)"]);
  assert.equal((db.prepare("SELECT first_seen_at FROM deals WHERE id = ?").get(newer) as any).first_seen_at, "2026-12-02T15:00:00Z");
});

test("deals that drop out of a shop's emails teach the estimates", () => {
  const db = db0();
  const dom = "shop.example";
  const first = msg(db, "2026-11-01T14:00:00Z", "extracted", dom);
  // Five deals that each ran 3 days in the shop's running list, then dropped out; no end dates stated.
  for (let i = 0; i < 5; i++) {
    const start = new Date(Date.UTC(2026, 10, 20 + i, 14));
    deal(db, { title: `regular ${i}`, first: start.toISOString(), last: new Date(start.getTime() + 3 * 86_400_000).toISOString(), mails: 4, retailer: "Shop", message: first, page: null });
  }
  for (let h = 0; h < 4; h++) msg(db, `2026-12-0${2 + h}T09:00:00Z`, "extracted", dom);
  const s = loadEndStats(db, new Date("2026-12-04T15:00:00Z"), "America/New_York");
  assert.deepEqual([s.byRetailer.get("Shop")?.days, s.byRetailer.get("Shop")?.basis, s.byRetailer.get("Shop")?.n], [3, "history", 5]);
});

test("the same sale from a shop that blocks the link checker is merged by its stated end date", () => {
  const db = db0();
  const sale = (title: string, first: string, pct: number | null, price: number | null, expires = "2026-12-09") => {
    const id = deal(db, { title, first, expires, retailer: "Bestcigarprices", page: null });
    db.prepare("UPDATE deals SET discount_pct = ?, sale_price_cents = ? WHERE id = ?").run(pct, price, id);
    return id;
  };
  sale("130+ Cigar Samplers", "2026-12-03T15:00:00Z", 80, null);
  sale("130+ Cigar Samplers", "2026-12-04T15:00:00Z", 80, 1199);
  const kept = sale("Ho Ho Holy Savings! 130+ Cigar Samplers", "2026-12-05T15:00:00Z", 80, 1199);
  sale("Short Smokes Nub 56% OFF", "2026-12-03T15:00:00Z", 56, null, "2026-12-07");
  const sampler = sale("Nub 15-Cigar Sampler (Connecticut, Cameroon & Maduro)", "2026-12-04T15:00:00Z", 56, 5999, "2026-12-07");
  sale("Nub cigars", "2026-12-05T15:00:00Z", 56, null, "2026-12-07");
  sale("Premium Powerhouse 10-Cigar Sampler", "2026-12-04T15:00:00Z", 62, 4999, "2026-12-07"); // same day, different sale
  sale("10 Exclusive Cigars Sampler", "2026-12-04T15:00:00Z", 48, 3999, "2026-12-09"); // same day, different sale
  assert.equal(mergeSamePageDeals(db, NOW), 3);
  const rows = db.prepare("SELECT id, title, first_seen_at, sale_price_cents FROM deals ORDER BY id").all() as any[];
  assert.deepEqual(rows.map((r) => r.title).sort(), [
    "Short Smokes Nub 56% OFF",
    "Nub 15-Cigar Sampler (Connecticut, Cameroon & Maduro)",
    "Ho Ho Holy Savings! 130+ Cigar Samplers",
    "Premium Powerhouse 10-Cigar Sampler",
    "10 Exclusive Cigars Sampler",
  ].sort());
  assert.equal(rows.length, 5, "three 130+ rows become one; the two unpriced Nub headers become one; the priced Nub sampler stays");
  assert.equal(rows.find((r) => r.id === kept).first_seen_at, "2026-12-03T15:00:00Z", "dated from the first email of the sale");
  assert.equal(rows.find((r) => r.id === kept).sale_price_cents, 1199, "the copy with a price is the one kept");
  assert.ok(rows.find((r) => r.id === sampler), "a priced product isn't folded into a vague header");
});

test("different discounts or prices on the same end date stay separate", () => {
  const db = db0();
  for (const [t, pct, price] of [["Nub cigars", 56, null], ["Nub cigars", 30, null], ["Rocky Patel Edge", 40, 2999], ["Rocky Patel Edge", 40, 4999]] as const) {
    const id = deal(db, { title: t, first: "2026-12-04T15:00:00Z", expires: "2026-12-07", retailer: "Bestcigarprices", page: null });
    db.prepare("UPDATE deals SET discount_pct = ?, sale_price_cents = ? WHERE id = ?").run(pct, price, id);
  }
  assert.equal(mergeSamePageDeals(db, NOW), 0);
});
