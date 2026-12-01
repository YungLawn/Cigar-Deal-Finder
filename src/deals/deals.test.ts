import { test } from "node:test";
import assert from "node:assert/strict";
import { openMemoryDb } from "../db";
import { searchDeals, upsertDeals, dedupeKey } from "./store";
import { addWatch, createAlerts, deleteWatch, listAlerts, markAllRead, unreadCount, watchMatchesDeal } from "../alerts/engine";
import type { ExtractedDeal } from "../extract/schema";

const NOW = new Date("2026-11-30T12:00:00Z");
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

function setup() {
  const db = openMemoryDb();
  db.prepare("INSERT INTO messages (message_id, sender_domain, from_addr, subject, received_at, auth_ok, status) VALUES ('m1','r.com','a@r.com','s','2026-11-30',1,'extracted')").run();
  db.prepare("INSERT INTO users (email, name, password_hash, created_at) VALUES ('a@x.com','A','h','t'), ('b@x.com','B','h','t')").run();
  return db;
}

const oliva: ExtractedDeal = {
  title: "Oliva Serie V Double Robusto Box of 24", brand: "Oliva", line: "Serie V", vitola: "5x54", kind: "cigar",
  packSize: 24, salePriceCents: 13956, unitPriceCents: 582, originalPriceCents: 24999, discountPct: 44,
};
const padron: ExtractedDeal = { title: "Padron 1964 Anniversary Exclusivo 5-pack", kind: "cigar", packSize: 5, salePriceCents: 9000, unitPriceCents: 1800 };

test("upsert dedupes the same deal across emails and reports only new ids", () => {
  const db = setup();
  const a = upsertDeals(db, 1, "Retailer", [oliva, padron], NOW);
  assert.equal(a.newIds.length, 2);
  const b = upsertDeals(db, 1, "Retailer", [{ ...oliva, title: "Serie V Oliva Double Robusto box of 24", expiresAt: "2026-12-05" }], day(1));
  assert.deepEqual(b.newIds, []);
  assert.equal(b.updated, 1);
  const row = db.prepare("SELECT mail_count, expires_at, last_seen_at FROM deals WHERE id = ?").get(a.newIds[0]) as any;
  assert.equal(row.mail_count, 2);
  assert.equal(row.expires_at, "2026-12-05");
  assert.equal(row.last_seen_at, day(1).toISOString());
  // different price or retailer is a different deal
  assert.notEqual(dedupeKey("Retailer", oliva), dedupeKey("Retailer", { ...oliva, salePriceCents: 12000 }));
  assert.notEqual(dedupeKey("Retailer", oliva), dedupeKey("Other", oliva));
});

test("search matches whole words only and ANDs them", () => {
  const db = setup();
  upsertDeals(db, 1, "Retailer", [oliva, padron], NOW);
  const t = (q: string) => searchDeals(db, { q, now: NOW }).map((d) => d.brand ?? d.title);
  assert.equal(t("oliva").length, 1);
  assert.equal(t("serie v").length, 1);
  assert.equal(t("OLIVA 5x54").length, 1);
  assert.equal(t('5" x 54').length, 1);
  assert.equal(t("oliva padron").length, 0);
  assert.equal(t("oli").length, 0, "partial words don't match");
  assert.equal(t("").length, 2);
  assert.equal(t("100%").length, 0, "LIKE wildcards are not special");
});

test("filters and sorting", () => {
  const db = setup();
  upsertDeals(db, 1, "Retailer", [oliva, padron], NOW);
  assert.equal(searchDeals(db, { maxUnitCents: 1000, now: NOW }).length, 1);
  assert.equal(searchDeals(db, { minDiscountPct: 40, now: NOW })[0].brand, "Oliva");
  assert.equal(searchDeals(db, { retailer: "Nope", now: NOW }).length, 0);
  assert.equal(searchDeals(db, { sort: "unit", now: NOW })[0].unit_price_cents, 582);
  assert.equal(searchDeals(db, { sort: "discount", now: NOW })[0].discount_pct, 44);
});

test("ended and stale deals are hidden unless asked for", () => {
  const db = setup();
  upsertDeals(db, 1, "Retailer", [{ ...oliva, expiresAt: "2026-11-29" }, { ...padron, expiresAt: "2026-12-01" }], NOW);
  upsertDeals(db, 1, "Retailer", [{ title: "Old Stick Single", kind: "cigar", salePriceCents: 500 }], day(-20));
  const active = searchDeals(db, { now: NOW }).map((d) => d.title);
  assert.deepEqual(active, ["Padron 1964 Anniversary Exclusivo 5-pack"]);
  assert.equal(searchDeals(db, { now: NOW, includeInactive: true }).length, 3);
  assert.equal(searchDeals(db, { now: NOW }).length, 1);
  assert.equal(searchDeals(db, { now: day(-19) }).length >= 1, true);
});

test("watch matching honors words, max unit price and min discount", () => {
  const db = setup();
  const { newIds } = upsertDeals(db, 1, "Retailer", [oliva], NOW);
  const deal = searchDeals(db, { now: NOW })[0];
  assert.equal(newIds.length, 1);
  assert.equal(watchMatchesDeal({ query: "oliva serie", max_unit_price_cents: null, min_discount_pct: null }, deal), true);
  assert.equal(watchMatchesDeal({ query: "oliva", max_unit_price_cents: 600, min_discount_pct: 40 }, deal), true);
  assert.equal(watchMatchesDeal({ query: "oliva", max_unit_price_cents: 500, min_discount_pct: null }, deal), false);
  assert.equal(watchMatchesDeal({ query: "oliva", max_unit_price_cents: null, min_discount_pct: 50 }, deal), false);
  assert.equal(watchMatchesDeal({ query: "padron", max_unit_price_cents: null, min_discount_pct: null }, deal), false);
  assert.equal(watchMatchesDeal({ query: "   ", max_unit_price_cents: null, min_discount_pct: null }, deal), false);
  const noUnit = { ...deal, unit_price_cents: null, discount_pct: null };
  assert.equal(watchMatchesDeal({ query: "oliva", max_unit_price_cents: 9999, min_discount_pct: null }, noUnit), false);
});

test("alerts: per-user, only for new deals, never duplicated, owner-scoped", () => {
  const db = setup();
  addWatch(db, 1, { query: "Oliva Serie V" }, NOW);
  addWatch(db, 1, { query: "padron", maxUnitPriceCents: 1000 }, NOW); // too strict to match
  const bWatch = addWatch(db, 2, { query: "oliva", label: "Bee's" }, NOW);
  assert.throws(() => addWatch(db, 1, { query: "  ! " }, NOW), /at least one word/);

  const first = upsertDeals(db, 1, "Retailer", [oliva, padron], NOW);
  assert.equal(createAlerts(db, first.newIds, NOW), 2);
  assert.equal(createAlerts(db, first.newIds, NOW), 0, "re-evaluating adds nothing");
  const again = upsertDeals(db, 1, "Retailer", [oliva], day(1));
  assert.equal(createAlerts(db, again.newIds, day(1)), 0);

  assert.equal(unreadCount(db, 1), 1);
  assert.equal(unreadCount(db, 2), 1);
  assert.equal(listAlerts(db, 2)[0].watch_label, "Bee's");
  assert.equal(listAlerts(db, 1)[0].deal.brand, "Oliva");

  markAllRead(db, 1, NOW);
  assert.equal(unreadCount(db, 1), 0);
  assert.equal(unreadCount(db, 2), 1, "other users unaffected");

  deleteWatch(db, 1, bWatch); // wrong owner: no effect
  assert.equal(unreadCount(db, 2), 1);
  deleteWatch(db, 2, bWatch);
  assert.equal(unreadCount(db, 2), 0, "alerts go with their watch");
});

test("inactive watches create no alerts", () => {
  const db = setup();
  const w = addWatch(db, 1, { query: "oliva" }, NOW);
  db.prepare("UPDATE watches SET active = 0 WHERE id = ?").run(w);
  const r = upsertDeals(db, 1, "Retailer", [oliva], NOW);
  assert.equal(createAlerts(db, r.newIds, NOW), 0);
});

test("alert digest: one email per user, marked only on success, never to the inbox itself", async () => {
  const { sendAlertDigests } = await import("../alerts/email");
  const db = setup();
  addWatch(db, 1, { query: "oliva" }, NOW);
  addWatch(db, 2, { query: "padron" }, NOW);
  const r = upsertDeals(db, 1, "Retailer", [{ ...oliva, packLabel: "box of 24", promoCode: "SAVE20", url: "https://x.example/o" }, padron], NOW);
  createAlerts(db, r.newIds, NOW);

  const sent: { to: string; subject: string; text: string }[] = [];
  let fail = true;
  const send = async (m: { to: string; subject: string; text: string }) => {
    if (fail && m.to === "a@x.com") throw new Error("smtp down");
    sent.push(m);
  };
  const first = await sendAlertDigests(db, send, { now: NOW, baseUrl: "https://app.example/" });
  assert.deepEqual(first, { sent: 1, failed: 1 });
  assert.equal(sent[0].to, "b@x.com");

  fail = false;
  const second = await sendAlertDigests(db, send, { now: NOW });
  assert.deepEqual(second, { sent: 1, failed: 0 });
  assert.match(sent[1].text, /Oliva Serie V.*\$139\.56 for box of 24.*\$5\.82 each.*44% off/s);
  assert.match(sent[1].text, /Code: SAVE20/);
  assert.equal((await sendAlertDigests(db, send, { now: NOW })).sent, 0, "nothing left to send");

  // loop guard
  const r2 = upsertDeals(db, 1, "Retailer", [{ ...oliva, salePriceCents: 12000, unitPriceCents: 500 }], NOW);
  createAlerts(db, r2.newIds, NOW);
  const n = sent.length;
  await sendAlertDigests(db, send, { now: NOW, inboxAddress: "A@x.com" });
  assert.equal(sent.length, n);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM alerts WHERE emailed_at IS NULL").get() as any).n, 0);
});

const withAttrs = (title: string, over: Partial<ExtractedDeal> = {}): ExtractedDeal => ({
  title, kind: "cigar", packSize: 1, salePriceCents: 1000, unitPriceCents: 1000, ...over,
});

test("vitola and wrapper filters and facets work within cigar deals", async () => {
  const { listFacets } = await import("./store");
  const db = setup();
  upsertDeals(db, 1, "Retailer", [
    withAttrs("Oliva Serie V Double Robusto Box", { salePriceCents: 11000 }),
    withAttrs("Padron 1926 Toro Maduro", { salePriceCents: 12000 }),
    withAttrs("Padron 1964 Robusto Maduro 5-pack", { salePriceCents: 13000 }),
    withAttrs("Mystery Cigar", { vitola: "Churchill", wrapper: "Connecticut", salePriceCents: 14000 }),
    withAttrs("Humidor Combo", { kind: "accessory", salePriceCents: 3000 }),
  ], NOW);

  const f = listFacets(db, NOW);
  assert.deepEqual(f.wrappers.map((w) => [w.name, w.count]), [["Maduro", 2], ["Connecticut", 1]]);
  assert.deepEqual(f.vitolas.map((v) => v.name).sort(), ["Churchill", "Double Robusto", "Robusto", "Toro"]);

  const titles = (o: object) => searchDeals(db, { now: NOW, ...o }).map((d) => d.title);
  assert.deepEqual(titles({ wrapper: "Maduro", sort: "unit" }).sort(), ["Padron 1926 Toro Maduro", "Padron 1964 Robusto Maduro 5-pack"]);
  assert.deepEqual(titles({ wrapper: "Maduro", vitola: "Toro" }), ["Padron 1926 Toro Maduro"]);
  assert.deepEqual(titles({ vitola: "Churchill" }), ["Mystery Cigar"]);
  assert.deepEqual(titles({ q: "maduro" }).length, 2, "wrapper words are searchable too");
  assert.equal(titles({ vitola: "Torpedo" }).length, 0);
});

test("ending-soon filter and 'ending soonest' sort use the local calendar day", () => {
  const db = setup();
  const now = new Date("2026-12-01T02:00:00Z"); // 9pm Nov 30 in New York
  upsertDeals(db, 1, "Retailer", [
    withAttrs("Ends tonight", { salePriceCents: 1100, expiresAt: "2026-11-30" }),
    withAttrs("Ends in two", { salePriceCents: 1200, expiresAt: "2026-12-02" }),
    withAttrs("Ends in ten", { salePriceCents: 1300, expiresAt: "2026-12-10" }),
    withAttrs("No end date", { salePriceCents: 1400 }),
    withAttrs("Ended yesterday", { salePriceCents: 1500, expiresAt: "2026-11-29" }),
  ], now);
  const titles = (o: object) => searchDeals(db, { now, ...o }).map((d) => d.title);
  assert.deepEqual(titles({ sort: "ending" }), ["Ends tonight", "Ends in two", "Ends in ten", "No end date"], "'ends tonight' is still live at 9pm local time");
  assert.deepEqual(titles({ endsWithinDays: 2, sort: "ending" }), ["Ends tonight", "Ends in two"]);
  assert.equal(titles({ includeInactive: true }).length, 5);
});

test("the same deal described two ways is stored once; end info is kept when it shows up later", () => {
  const db = setup();
  upsertDeals(db, 1, "Retailer", [withAttrs("Black Friday Fiver Madness 5-Pack", { packSize: 5, salePriceCents: 1999 })], NOW);
  const again = upsertDeals(db, 1, "Retailer", [withAttrs("Black Friday Fiver Madness - 5 Packs", { packSize: 5, salePriceCents: 1999, expiresAt: "2026-12-02", endsText: "ends Wednesday" })], day(1));
  assert.deepEqual(again.newIds, []);
  const [d] = searchDeals(db, { now: NOW });
  assert.equal(d.expires_at, "2026-12-02");
  assert.equal(d.ends_text, "ends Wednesday");
  assert.equal(d.mail_count, 2);
});

test("upgrade merges old duplicates, re-points alerts, fills attributes, and runs once", async () => {
  const { upgradeDeals } = await import("./maintenance");
  const db = setup();
  addWatch(db, 1, { query: "fiver" }, NOW);
  const ins = db.prepare(
    `INSERT INTO deals (retailer, message_id, title, kind, pack_size, sale_price_cents, search_text, dedupe_key, first_seen_at, last_seen_at, mail_count, expires_at)
     VALUES ('Retailer', 1, ?, 'cigar', 5, 1999, ' old ', ?, ?, ?, 1, ?)`,
  );
  ins.run("Black Friday Fiver Madness 5-Pack Maduro", "oldkey1", "2026-11-28T00:00:00Z", "2026-11-29T00:00:00Z", null);
  ins.run("Black Friday Fiver Madness - 5 Packs Maduro", "oldkey2", "2026-11-29T00:00:00Z", "2026-11-30T00:00:00Z", "2026-12-02");
  db.prepare("INSERT INTO alerts (watch_id, deal_id, created_at) VALUES (1, 2, 't')").run();
  db.prepare("DELETE FROM state WHERE key = 'deals_upgrade'").run();

  upgradeDeals(db);
  const rows = db.prepare("SELECT * FROM deals").all() as any[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].mail_count, 2);
  assert.equal(rows[0].first_seen_at, "2026-11-28T00:00:00Z");
  assert.equal(rows[0].last_seen_at, "2026-11-30T00:00:00Z");
  assert.equal(rows[0].expires_at, "2026-12-02");
  assert.equal(rows[0].wrapper_group, "Maduro");
  assert.match(rows[0].search_text, / maduro /);
  assert.equal((db.prepare("SELECT deal_id FROM alerts").get() as any).deal_id, rows[0].id, "alert follows the surviving deal");

  upgradeDeals(db); // second run changes nothing
  assert.equal((db.prepare("SELECT COUNT(*) n FROM deals").get() as any).n, 1);
});

test("a user can have at most 50 watches; query is capped", () => {
  const db = setup();
  for (let i = 0; i < 50; i++) addWatch(db, 1, { query: `brand${i}` }, NOW);
  assert.throws(() => addWatch(db, 1, { query: "one more" }, NOW), /up to 50 watches/);
  addWatch(db, 2, { query: "a b c d e f g h i j k l" }, NOW);
  assert.equal((db.prepare("SELECT query FROM watches WHERE user_id = 2").get() as any).query, "a b c d e f g h");
});
