import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb, openMemoryDb, getState, setState } from "../db";
import { searchDeals, upsertDeals, listBrands, setDealEnd } from "./store";
import { describeEnd } from "../lib/ends";
import { loadEndStats } from "./estimate";
import { productKeyFor, unitCents, watchQueryFor, backfillProductKeys } from "./product";
import { loadHistory, priceContext } from "./history";
import { compareProducts } from "./compare";
import { flagDeal, listOpenFlags, resolveFlagsForDeal, openFlagCount } from "./flags";
import { sendAlertDigests } from "../alerts/email";
import { addWatch, createAlerts } from "../alerts/engine";
import { backupDatabase, snapshotDatabase } from "../ops/backup";
import { alertIfModelHalted, alertIfUnhealthy, emailAdmins, inboxHealth, MODEL_HALT_HOURS, setWarningRecipients, warningRecipients } from "../ops/health";
import { acceptTerms, createUser, listUsers, removeUser, resetPasswordById, setEmailMode, changePassword, login } from "../auth/service";
import { allowRequest, rateLimitPerMinute, resetRateLimits } from "../lib/ratelimit";
import { startSession, userForToken } from "../auth/service";
import type { ExtractedDeal } from "../extract/schema";

const NOW = new Date("2026-11-30T15:00:00Z"); // 10:00 in New York
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

function setup() {
  const db = openMemoryDb();
  db.prepare("INSERT INTO messages (message_id, sender_domain, from_addr, subject, received_at, auth_ok, status) VALUES ('m1','r.com','a@r.com','s','2026-11-30',1,'extracted')").run();
  db.prepare("INSERT INTO users (email, name, password_hash, is_admin, created_at) VALUES ('a@x.com','A',?,1,'t'), ('b@x.com','B',?,0,'t')").run("h", "h");
  return db;
}
const serieV = (over: Partial<ExtractedDeal> = {}): ExtractedDeal => ({
  title: "Oliva Serie V Melanio Robusto 5-pack", brand: "Oliva", line: "Serie V Melanio", vitola: "Robusto", kind: "cigar",
  packSize: 5, salePriceCents: 4500, unitPriceCents: 900, ...over,
});

test("product keys match the same cigar across spellings and ignore packaging words", () => {
  const a = productKeyFor({ kind: "cigar", brand: "Oliva", line: "Oliva Serie V Melanio", vitola: "Robusto", vitola_group: null });
  const b = productKeyFor({ kind: "cigar", brand: "OLIVA", line: "Serie V Melanio Cigars", vitola: "robusto", vitola_group: null });
  assert.ok(a);
  assert.equal(a, b);
  assert.notEqual(a, productKeyFor({ kind: "cigar", brand: "Oliva", line: "Serie V Melanio", vitola: "Toro", vitola_group: null }));
  assert.notEqual(a, productKeyFor({ kind: "cigar", brand: "Oliva", line: "Serie G", vitola: "Robusto", vitola_group: null }));
});

test("deals that can't be pinned to one cigar get no key", () => {
  assert.equal(productKeyFor({ kind: "cigar", brand: "Oliva", line: null, vitola: "Robusto", vitola_group: null }), null);
  assert.equal(productKeyFor({ kind: "cigar", brand: "Oliva", line: "Serie V", vitola: null, vitola_group: null }), null);
  assert.equal(productKeyFor({ kind: "cigar", brand: "Oliva", line: "Oliva", vitola: "Robusto", vitola_group: null }), null, "line that is only the brand");
  assert.equal(productKeyFor({ kind: "sampler", brand: "Oliva", line: "Serie V", vitola: "Robusto", vitola_group: null }), null);
});

test("unit price comes from the stated price or pack math", () => {
  assert.equal(unitCents({ unit_price_cents: 900, sale_price_cents: 4500, pack_size: 5 }), 900);
  assert.equal(unitCents({ unit_price_cents: null, sale_price_cents: 4500, pack_size: 5 }), 900);
  assert.equal(unitCents({ unit_price_cents: null, sale_price_cents: 4500, pack_size: null }), null);
});

test("watch query for a deal repeats no word", () => {
  assert.equal(watchQueryFor({ title: "t", brand: "Oliva", line: "Oliva Serie V", vitola: "Robusto", vitola_group: null }), "oliva serie v robusto");
});

test("upsert stores the key and backfill repairs missing ones", () => {
  const db = setup();
  upsertDeals(db, 1, "A", [serieV()], NOW);
  const row = db.prepare("SELECT id, product_key FROM deals").get() as { id: number; product_key: string };
  assert.ok(row.product_key);
  db.prepare("UPDATE deals SET product_key = NULL").run();
  setState(db, "product_key_version", "0");
  backfillProductKeys(db);
  assert.equal((db.prepare("SELECT product_key FROM deals WHERE id = ?").get(row.id) as any).product_key, row.product_key);
});

test("compare ranks one cigar across retailers, cheapest first, one offer per retailer", () => {
  const db = setup();
  upsertDeals(db, 1, "Alpha", [serieV({ salePriceCents: 5000, unitPriceCents: 1000 })], NOW);
  upsertDeals(db, 1, "Beta", [serieV({ salePriceCents: 4000, unitPriceCents: 800 })], NOW);
  upsertDeals(db, 1, "Beta", [serieV({ salePriceCents: 4250, unitPriceCents: 850 })], NOW); // a dearer Beta deal
  upsertDeals(db, 1, "Gamma", [serieV({ line: "Serie G", title: "Oliva Serie G Robusto", salePriceCents: 3000, unitPriceCents: 600 })], NOW);
  const r = compareProducts(db, { now: NOW });
  assert.equal(r.compared, 1, "only the cigar sold by two retailers");
  assert.equal(r.singleOnly, 1);
  const g = r.groups[0];
  assert.deepEqual(g.offers.map((o) => [o.deal.retailer, o.unit]), [["Beta", 800], ["Alpha", 1000]]);
  assert.equal(g.savingsCents, 200);
  assert.equal(g.savingsPct, 20);
  assert.equal(compareProducts(db, { now: NOW, includeSingle: true }).groups.length, 2);
  assert.equal(compareProducts(db, { now: NOW, q: "gamma" }).groups.length, 0);
});

test("compare keeps wrapper variants apart and leaves out reported, hidden and broken deals", () => {
  const db = setup();
  upsertDeals(db, 1, "Alpha", [serieV({ wrapper: "Maduro", salePriceCents: 5000, unitPriceCents: 1000 })], NOW);
  upsertDeals(db, 1, "Beta", [serieV({ wrapper: "Natural", salePriceCents: 4000, unitPriceCents: 800 })], NOW);
  assert.equal(compareProducts(db, { now: NOW }).compared, 0, "Maduro and Natural are not the same cigar");

  const db2 = setup();
  upsertDeals(db2, 1, "Alpha", [serieV({ salePriceCents: 5000, unitPriceCents: 1000 })], NOW);
  upsertDeals(db2, 1, "Beta", [serieV({ salePriceCents: 4000, unitPriceCents: 800 })], NOW);
  assert.equal(compareProducts(db2, { now: NOW }).compared, 1);
  const beta = (db2.prepare("SELECT id FROM deals WHERE retailer = 'Beta'").get() as any).id;
  flagDeal(db2, 1, beta, "price", "", NOW);
  assert.equal(compareProducts(db2, { now: NOW }).compared, 0, "reported deal is out until reviewed");
  resolveFlagsForDeal(db2, beta, "dismissed", NOW);
  assert.equal(compareProducts(db2, { now: NOW }).compared, 1);
  db2.prepare("UPDATE deals SET link_status = 'dead' WHERE id = ?").run(beta);
  assert.equal(compareProducts(db2, { now: NOW }).compared, 0, "broken link is out");
});

test("real-low badge needs history and a different price; sparkline follows the sightings", () => {
  const db = setup();
  const prices = [1000, 950, 1000, 900];
  prices.forEach((c, i) => upsertDeals(db, 1, "Alpha", [serieV({ salePriceCents: c * 5, unitPriceCents: c })], day(i * 4)));
  const key = (db.prepare("SELECT product_key FROM deals LIMIT 1").get() as any).product_key as string;
  const points = loadHistory(db, [key]).get(key)!;
  assert.equal(points.length, 4 - 1, "the repeated $10.00 is one deal row that was seen twice");
  const latest = db.prepare("SELECT id, wrapper_group FROM deals WHERE unit_price_cents = 900").get() as any;
  const ctx = priceContext({ id: latest.id, wrapper_group: latest.wrapper_group, unit: 900 }, points);
  assert.equal(ctx.sightings, 3);
  assert.equal(ctx.low, null, "only two earlier prices: not enough to claim a low");

  const more = [1100, 1050, 1000];
  more.forEach((c, i) => upsertDeals(db, 1, "Beta", [serieV({ salePriceCents: c * 5, unitPriceCents: c })], day(-20 + i * 5)));
  const pts = loadHistory(db, [key]).get(key)!;
  const ctx2 = priceContext({ id: latest.id, wrapper_group: latest.wrapper_group, unit: 900 }, pts);
  assert.equal(ctx2.low, "lowest");
  assert.equal(ctx2.otherMin, 950);
  const tie = priceContext({ id: -1, wrapper_group: latest.wrapper_group, unit: 900 }, pts);
  assert.equal(tie.low, "ties", "equal to the cheapest seen");
  assert.ok(ctx2.series.length >= 2);
});

test("no badge when the deal isn't the cheapest", () => {
  const db = setup();
  [900, 950, 1000, 1100].forEach((c, i) => upsertDeals(db, 1, "Alpha", [serieV({ salePriceCents: c * 5, unitPriceCents: c })], day(i * 5)));
  const key = (db.prepare("SELECT product_key FROM deals LIMIT 1").get() as any).product_key as string;
  const row = db.prepare("SELECT id, wrapper_group FROM deals WHERE unit_price_cents = 1100").get() as any;
  assert.equal(priceContext({ id: row.id, wrapper_group: row.wrapper_group, unit: 1100 }, loadHistory(db, [key]).get(key)!).low, null);
});

test("price drop compares a deal with the same retailer's previous price, ignores small moves and other shops", () => {
  const db = setup();
  const add = (shop: string, c: number, d: number) => upsertDeals(db, 1, shop, [serieV({ salePriceCents: c * 5, unitPriceCents: c })], day(d));
  add("Alpha", 1000, 0);
  add("Beta", 1200, 2);
  add("Alpha", 900, 4);
  add("Alpha", 890, 8);
  add("Beta", 700, 10); // cheaper than Alpha's price, but a different shop: not a drop for Alpha
  const key = (db.prepare("SELECT product_key FROM deals LIMIT 1").get() as any).product_key as string;
  const pts = loadHistory(db, [key]).get(key)!;
  const ctxFor = (unit: number, shop: string) => {
    const row = db.prepare("SELECT id, wrapper_group FROM deals WHERE unit_price_cents = ? AND retailer = ?").get(unit, shop) as any;
    return priceContext({ id: row.id, wrapper_group: row.wrapper_group, unit }, pts);
  };
  assert.equal(ctxFor(1000, "Alpha").drop, null, "first sighting at a shop: nothing to compare");
  const d = ctxFor(900, "Alpha").drop!;
  assert.equal(d.pct, 10);
  assert.equal(d.fromCents, 1000);
  assert.equal(d.retailer, "Alpha");
  assert.equal(ctxFor(890, "Alpha").drop, null, "1% is noise");
  assert.equal(ctxFor(1200, "Beta").drop, null);
  assert.equal(ctxFor(700, "Beta").drop!.pct, 42, "Beta's own earlier price is the comparison, not Alpha's");
  assert.equal(priceContext({ id: -1, wrapper_group: null, unit: 100 }, pts).drop, null, "a deal not in the history makes no claim");
});

test("reports: one open report per person per deal, grouped for the admin, and hide removes the deal", () => {
  const db = setup();
  upsertDeals(db, 1, "Alpha", [serieV()], NOW);
  const id = (db.prepare("SELECT id FROM deals").get() as any).id;
  assert.equal(flagDeal(db, 2, id, "price", "says $9", NOW), "created");
  assert.equal(flagDeal(db, 2, id, "price", "again", NOW), "duplicate");
  assert.equal(flagDeal(db, 1, id, "cigar", "", NOW), "created");
  assert.throws(() => flagDeal(db, 2, id, "nonsense", "", NOW), /what looks wrong/);
  assert.throws(() => flagDeal(db, 2, 9999, "price", "", NOW), /no longer exists/);
  const open = listOpenFlags(db);
  assert.equal(open.length, 1);
  assert.equal(open[0].reports, 2);
  assert.equal(openFlagCount(db), 1);
  assert.equal(searchDeals(db, { now: NOW }).length, 1);
  resolveFlagsForDeal(db, id, "hidden", NOW);
  assert.equal(openFlagCount(db), 0);
  assert.equal(searchDeals(db, { now: NOW }).length, 0, "hidden deals leave the list");
});

test("reports: mark ended takes a deal out of current deals without teaching the estimates a run length", () => {
  const db = setup();
  upsertDeals(db, 1, "Alpha", [serieV()], NOW);
  const id = (db.prepare("SELECT id FROM deals").get() as any).id;
  const before = JSON.stringify([...loadEndStats(db, NOW).byRetailer]);
  flagDeal(db, 2, id, "expired", "page is gone", NOW);
  resolveFlagsForDeal(db, id, "ended", NOW);
  assert.equal(openFlagCount(db), 0);
  const row = db.prepare("SELECT ended_on, expires_at, hidden FROM deals WHERE id = ?").get(id) as any;
  assert.deepEqual([row.ended_on, row.expires_at, row.hidden], ["2026-11-30", null, 0], "no end date is invented and the deal is not hidden");
  assert.equal(searchDeals(db, { now: NOW }).length, 0, "out of current deals");
  assert.equal(searchDeals(db, { now: NOW, includeInactive: true }).length, 1, "still listed with ended deals");
  assert.equal(compareProducts(db, { now: NOW, includeSingle: true }).compared, 0, "out of Compare");
  assert.equal(listBrands(db, NOW).length, 0, "out of the brand filter");
  assert.equal(JSON.stringify([...loadEndStats(db, NOW).byRetailer]), before, "learned run lengths unchanged");
  resolveFlagsForDeal(db, id, "ended", day(2));
  assert.equal((db.prepare("SELECT ended_on FROM deals WHERE id = ?").get(id) as any).ended_on, "2026-11-30", "marking again keeps the first day");
  upsertDeals(db, 1, "Alpha", [serieV()], day(3));
  assert.equal((db.prepare("SELECT ended_on FROM deals WHERE id = ?").get(id) as any).ended_on, null, "advertised again: back in current deals");
  assert.equal(searchDeals(db, { now: day(3) }).length, 1);
});

test("once, existing deals are re-dated to when their first email was sent", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-sent-"));
  const file = path.join(dir, "app.db");
  const first = openDb(file);
  first.prepare("INSERT INTO messages (message_id, sender_domain, from_addr, subject, received_at, auth_ok, status) VALUES ('e1','r.com','a@r.com','s','2026-12-02T23:00:00.000Z',1,'extracted'), ('e2','r.com','a@r.com','s','junk',1,'extracted')").run();
  const ins = first.prepare("INSERT INTO deals (retailer, message_id, title, kind, search_text, dedupe_key, first_seen_at, last_seen_at) VALUES ('R', ?, ?, 'cigar', ' x ', ?, ?, ?)");
  ins.run(1, "read late", "k1", "2026-12-03T11:48:00.000Z", "2026-12-03T11:48:00.000Z");
  ins.run(2, "bad date", "k2", "2026-12-03T11:48:00.000Z", "2026-12-03T11:48:00.000Z");
  first.prepare("DELETE FROM state WHERE key = 'first_seen_from_mail'").run();
  first.close();
  const db = openDb(file);
  const at = (t: string) => (db.prepare("SELECT first_seen_at FROM deals WHERE title = ?").get(t) as any).first_seen_at;
  assert.equal(at("read late"), "2026-12-02T23:00:00.000Z");
  assert.equal(at("bad date"), "2026-12-03T11:48:00.000Z", "an unreadable email date changes nothing");
  assert.equal(getState(db, "first_seen_from_mail"), "1");
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("admin end date: validated, teaches the estimates, survives later emails, and can be cleared", () => {
  const db = setup();
  upsertDeals(db, 1, "Alpha", [serieV()], NOW);
  const id = (db.prepare("SELECT id FROM deals").get() as any).id;
  const row = () => db.prepare("SELECT expires_at, end_set_at, ended_on FROM deals WHERE id = ?").get(id) as any;
  assert.throws(() => setDealEnd(db, id, "2026-11-29", NOW), /before the deal was first advertised/);
  assert.throws(() => setDealEnd(db, id, "2027-06-01", NOW), /more than three months/);
  assert.throws(() => setDealEnd(db, id, "2026-02-30", NOW), /valid date/);
  assert.throws(() => setDealEnd(db, id, "2026-13-01", NOW), /valid date/);
  assert.throws(() => setDealEnd(db, 9999, "2026-12-04", NOW), /no longer exists/);
  resolveFlagsForDeal(db, id, "ended", NOW);
  setDealEnd(db, id, "2026-12-04", NOW);
  assert.deepEqual([row().expires_at, row().ended_on], ["2026-12-04", null], "a real date replaces the ended mark");
  assert.ok(row().end_set_at);
  const end = describeEnd(db.prepare("SELECT * FROM deals WHERE id = ?").get(id) as any, NOW);
  assert.equal(end.label, "Ends in 4 days");
  assert.match(end.detail, /from the shop's page/);
  assert.equal(loadEndStats(db, NOW).rows.find((r) => r.retailer === "Alpha")?.stated, 1, "counts as a stated end date for the estimates");
  upsertDeals(db, 1, "Alpha", [serieV({ expiresAt: "2026-12-10" })], day(1));
  assert.equal(row().expires_at, "2026-12-04", "a later email doesn't overwrite it");
  setDealEnd(db, id, null, NOW);
  assert.deepEqual([row().expires_at, row().end_set_at], [null, null]);
  upsertDeals(db, 1, "Alpha", [serieV({ expiresAt: "2026-12-10" })], day(1));
  assert.equal(row().expires_at, "2026-12-10", "once cleared, emails set it again");
});

test("once, subscription deals saved before the rule are removed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-subs-"));
  const file = path.join(dir, "app.db");
  const first = openDb(file);
  first.prepare("INSERT INTO messages (message_id, sender_domain, from_addr, subject, received_at, auth_ok, status) VALUES ('e1','r.com','a@r.com','s','2026-12-02T23:00:00.000Z',1,'extracted')").run();
  const ins = first.prepare("INSERT INTO deals (retailer, message_id, title, kind, search_text, dedupe_key, first_seen_at, last_seen_at) VALUES ('R', 1, ?, 'sampler', ' x ', ?, '2026-12-03T00:00:00Z', '2026-12-03T00:00:00Z')");
  ins.run("Matched cigar club: 4 cigars per month", "k1");
  ins.run("Sammy's Sampler of the Month: December Selection 2026", "k2");
  first.prepare("DELETE FROM state WHERE key = 'subscription_rule'").run();
  first.close();
  const db = openDb(file);
  assert.deepEqual((db.prepare("SELECT title FROM deals").all() as any[]).map((r) => r.title), ["Sammy's Sampler of the Month: December Selection 2026"]);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("once, saved sign-up offers are removed and misleading per-cigar prices cleared", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-rules-"));
  const file = path.join(dir, "app.db");
  const first = openDb(file);
  first.prepare("INSERT INTO messages (message_id, sender_domain, from_addr, subject, received_at, auth_ok, status) VALUES ('e1','r.com','a@r.com','s','2026-12-02T23:00:00.000Z',1,'extracted')").run();
  const ins = first.prepare("INSERT INTO deals (retailer, message_id, title, kind, pack_label, pack_size, sale_price_cents, unit_price_cents, discount_pct, search_text, dedupe_key, first_seen_at, last_seen_at) VALUES ('R', 1, ?, ?, ?, ?, ?, ?, ?, ' x ', ?, '2026-12-03T00:00:00Z', '2026-12-03T00:00:00Z')");
  ins.run("10% off your first order", "promo", null, null, null, null, 10, "k1");
  ins.run("Military and First Responders 10% off entire order", "promo", null, null, null, null, 10, "k2");
  ins.run("Grande-y-Gordo Mazos", "cigar", "mazo", 1, 2350, 2350, 80, "k3");
  ins.run("Oliva Serie V Robusto", "cigar", "5-pack", 5, 3000, 600, null, "k4");
  ins.run("15% off your order with code LTWSEPU-A5HW-MHFD-KM7W-3CT2", "promo", null, null, null, null, 15, "k5");
  first.prepare("DELETE FROM state WHERE key IN ('signup_rule', 'unit_rule')").run();
  first.close();
  const db = openDb(file);
  const rows = db.prepare("SELECT title, pack_size, unit_price_cents FROM deals ORDER BY id").all() as any[];
  assert.deepEqual(rows.map((r) => [r.title, r.pack_size, r.unit_price_cents]), [["Grande-y-Gordo Mazos", null, null], ["Oliva Serie V Robusto", 5, 600]]);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("an older database gains the ended_on column", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-ended-"));
  const file = path.join(dir, "app.db");
  const first = openDb(file);
  first.exec("ALTER TABLE deals DROP COLUMN ended_on");
  first.close();
  const db = openDb(file);
  assert.ok((db.prepare("PRAGMA table_info(deals)").all() as { name: string }[]).some((c) => c.name === "ended_on"));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("health: deals that can't be read for 6 hours email the admins once a day, and recovery resets it", async () => {
  const db = setup();
  const sent: { to: string; subject: string; text: string }[] = [];
  const send = async (m: { to: string; subject: string; text: string }) => void sent.push(m);
  const hour = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
  assert.equal(await alertIfModelHalted(db, send, { now: NOW }), false, "nothing wrong");
  setState(db, "model_halt", `${NOW.toISOString()}|Your Anthropic credit balance is too low.`);
  setState(db, "model_halt_since", NOW.toISOString());
  assert.equal(await alertIfModelHalted(db, send, { now: hour(MODEL_HALT_HOURS - 1) }), false, "not yet");
  assert.equal(await alertIfModelHalted(db, send, { now: hour(MODEL_HALT_HOURS) }), true);
  assert.equal(sent.length, 1, "one admin");
  assert.match(sent[0].subject, /deals not being read/);
  assert.match(sent[0].text, /for 6 hours[\s\S]*credit balance is too low/);
  assert.equal(await alertIfModelHalted(db, send, { now: hour(12) }), false, "not again within a day");
  assert.equal(await alertIfModelHalted(db, send, { now: hour(MODEL_HALT_HOURS + 24) }), true, "again a day later");
  db.prepare("DELETE FROM state WHERE key IN ('model_halt', 'model_halt_since')").run();
  assert.equal(await alertIfModelHalted(db, send, { now: hour(40) }), false);
  assert.equal(getState(db, "model_alert_at"), null, "recovery clears the reminder clock");
  const plain: string[] = [];
  const record = async (m: { to: string }) => void plain.push(m.to);
  await emailAdmins(db, record, "s", "t", { ALERT_TO: " Me@Home.example, nope, me@home.example ,other@x.org" });
  assert.deepEqual(plain, ["me@home.example", "other@x.org"], "ALERT_TO replaces the admin addresses; bad and repeated entries are skipped");
  plain.length = 0;
  await emailAdmins(db, record, "s", "t", { ALERT_TO: "" });
  assert.deepEqual(plain, ["a@x.com"], "unset: every admin account");
  const failing = async () => { throw new Error("SMTP down"); };
  const r = await emailAdmins(db, failing, "s", "t", {});
  assert.deepEqual([r.sent, r.errors.length], [0, 1]);
});

test("email preferences: instant sends now, daily waits for the morning once a day, off stays in-app", async () => {
  const db = setup();
  upsertDeals(db, 1, "Alpha", [serieV()], NOW);
  const id = (db.prepare("SELECT id FROM deals").get() as any).id;
  for (const u of [1, 2]) addWatch(db, u, { query: "oliva" }, NOW);
  createAlerts(db, [id], NOW);
  setEmailMode(db, 2, "daily");

  const sent: string[] = [];
  const send = async (m: { to: string; subject: string }) => void sent.push(m.to + " | " + m.subject);
  const early = new Date("2026-11-30T11:00:00Z"); // 06:00 in New York: before the digest hour
  await sendAlertDigests(db, send, { now: early });
  assert.deepEqual(sent.map((s) => s.split(" | ")[0]), ["a@x.com"], "daily user waits");
  const morning = new Date("2026-11-30T14:00:00Z"); // 09:00
  await sendAlertDigests(db, send, { now: morning });
  assert.deepEqual(sent.map((s) => s.split(" | ")[0]), ["a@x.com", "b@x.com"]);
  assert.match(sent[1], /daily digest/);

  // a second alert the same day waits until tomorrow
  upsertDeals(db, 1, "Beta", [serieV({ salePriceCents: 4000, unitPriceCents: 800 })], morning);
  createAlerts(db, [(db.prepare("SELECT MAX(id) AS id FROM deals").get() as any).id], morning);
  await sendAlertDigests(db, send, { now: new Date(morning.getTime() + 3_600_000) });
  assert.equal(sent.filter((s) => s.startsWith("b@x.com")).length, 1);
  await sendAlertDigests(db, send, { now: new Date(morning.getTime() + 86_400_000) });
  assert.equal(sent.filter((s) => s.startsWith("b@x.com")).length, 2);

  setEmailMode(db, 2, "off");
  upsertDeals(db, 1, "Gamma", [serieV({ salePriceCents: 3000, unitPriceCents: 600 })], day(3));
  createAlerts(db, [(db.prepare("SELECT MAX(id) AS id FROM deals").get() as any).id], day(3));
  const before = sent.length;
  await sendAlertDigests(db, send, { now: day(3) });
  assert.equal(sent.filter((s) => s.startsWith("b@x.com")).length, 2, "no email for someone who turned them off");
  assert.equal(sent.length, before + 1, "the instant user still gets theirs");
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE emailed_at IS NULL").get() as any).n, 0, "nothing piles up");
  assert.throws(() => setEmailMode(db, 2, "weekly"), /instant, daily or off/);
});

test("a snapshot is taken every time, beside the daily copies, and only the newest few are kept", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bk-"));
  try {
    const db = setup();
    upsertDeals(db, 1, "Alpha", [serieV()], NOW);
    backupDatabase(db, dir, { now: NOW, keep: 2 });
    const at = (sec: number) => new Date(NOW.getTime() + sec * 1000);
    const a = snapshotDatabase(db, dir, { now: at(0), keep: 2 });
    const b = snapshotDatabase(db, dir, { now: at(60), keep: 2 });
    assert.notEqual(a.made, b.made, "two snapshots on the same day are two files");
    const c = snapshotDatabase(db, dir, { now: at(120), keep: 2 });
    assert.equal(c.removed.length, 1, "the oldest snapshot is dropped");
    const names = fs.readdirSync(dir).sort();
    assert.equal(names.filter((n) => n.startsWith("pre-deploy-")).length, 2);
    assert.equal(names.filter((n) => n.startsWith("app-")).length, 1, "daily copies are left alone");
    assert.ok(names.every((n) => !n.endsWith(".partial")));
    const copy = openDb(c.made);
    assert.equal((copy.prepare("SELECT COUNT(*) AS n FROM deals").get() as any).n, 1);
    copy.close();
    // Daily rotation must not touch snapshots.
    backupDatabase(db, dir, { now: day(1), keep: 1 });
    assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith("pre-deploy-")).length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("backup writes one copy a day, restores cleanly, keeps only the newest", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bk-"));
  try {
    const db = setup();
    upsertDeals(db, 1, "Alpha", [serieV()], NOW);
    const first = backupDatabase(db, dir, { now: NOW, keep: 2 });
    assert.ok(first.made);
    assert.equal(backupDatabase(db, dir, { now: NOW, keep: 2 }).made, null, "second run the same day does nothing");
    backupDatabase(db, dir, { now: day(1), keep: 2 });
    const third = backupDatabase(db, dir, { now: day(2), keep: 2 });
    assert.equal(third.removed.length, 1);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["app-2026-12-01.db", "app-2026-12-02.db"]);
    assert.ok(getState(db, "last_backup_at"));
    const copy = openDb(path.join(dir, "app-2026-12-02.db"));
    assert.equal((copy.prepare("SELECT COUNT(*) AS n FROM deals").get() as any).n, 1);
    assert.equal((copy.prepare("PRAGMA integrity_check").get() as any).integrity_check, "ok");
    copy.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("health: fresh installs get a day of grace, a stale inbox emails admins once a day, recovery resets it", async () => {
  const db = setup();
  assert.equal(inboxHealth(db, NOW).ok, true, "just installed");
  const sent: { to: string; subject: string; text: string }[] = [];
  const send = async (m: { to: string; subject: string; text: string }) => void sent.push(m);
  assert.equal(await alertIfUnhealthy(db, send, { now: NOW }), false);
  assert.equal(await alertIfUnhealthy(db, send, { now: day(2), lastError: "Invalid credentials" }), true);
  assert.deepEqual(sent.map((m) => m.to), ["a@x.com"], "admins only");
  assert.match(sent[0].text, /Invalid credentials/);
  assert.equal(await alertIfUnhealthy(db, send, { now: new Date(day(2).getTime() + 3_600_000) }), false, "not again within a day");
  assert.equal(await alertIfUnhealthy(db, send, { now: day(3.5) }), true, "again the next day");
  setState(db, "last_poll_at", day(3.5).toISOString());
  assert.equal(inboxHealth(db, day(4)).ok, true);
  assert.equal(await alertIfUnhealthy(db, send, { now: day(4) }), false);
  assert.equal(await alertIfUnhealthy(db, null, { now: day(9) }), false, "no sender: banner only");
});

test("warning addresses: saved in the app, else ALERT_TO, else the admin accounts", () => {
  const db = setup();
  assert.deepEqual(warningRecipients(db, {}), { to: ["a@x.com"], source: "admin accounts" });
  assert.deepEqual(warningRecipients(db, { ALERT_TO: "me@home.example" }), { to: ["me@home.example"], source: "settings file" });
  assert.deepEqual(setWarningRecipients(db, " Me@Home.example; other@x.org\nme@home.example "), ["me@home.example", "other@x.org"]);
  assert.deepEqual(warningRecipients(db, { ALERT_TO: "file@x.com" }), { to: ["me@home.example", "other@x.org"], source: "app" }, "the app's setting wins");
  assert.throws(() => setWarningRecipients(db, "ok@x.com, not-an-address"), /Not an email address: not-an-address/);
  assert.equal(warningRecipients(db, {}).source, "app", "a rejected save changes nothing");
  assert.throws(() => setWarningRecipients(db, Array.from({ length: 11 }, (_, i) => `p${i}@x.com`).join(",")), /At most 10/);
  assert.deepEqual(setWarningRecipients(db, "   "), []);
  assert.deepEqual(warningRecipients(db, { ALERT_TO: "file@x.com" }), { to: ["file@x.com"], source: "settings file" }, "cleared: back to the file");
});

test("user admin: list, add, reset, remove with guards", async () => {
  const db = openMemoryDb();
  const admin = createUser(db, { email: "boss@x.com", name: "Boss", password: "correct horse battery", isAdmin: true }, NOW);
  const pal = createUser(db, { email: "pal@x.com", name: "Pal", password: "another long password" }, NOW);
  addWatch(db, pal, { query: "oliva" }, NOW);
  const list = listUsers(db);
  assert.deepEqual(list.map((u) => [u.email, u.is_admin, u.watches]), [["boss@x.com", true, 0], ["pal@x.com", false, 1]]);

  const r = resetPasswordById(db, pal);
  assert.match(r.password, /^[a-z2-9]{5}-[a-z2-9]{5}-[a-z2-9]{5}$/);
  assert.equal((await login(db, "pal@x.com", r.password, NOW)).ok, true);
  assert.equal((await login(db, "pal@x.com", "another long password", NOW)).ok, false, "old password stops working");

  assert.throws(() => removeUser(db, admin, admin), /own account/);
  assert.throws(() => removeUser(db, pal, admin), /at least one admin/);
  removeUser(db, admin, pal);
  assert.equal(listUsers(db).length, 1);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM watches").get() as any).n, 0, "their watches go with them");
});

test("changing your own password needs the current one, ends other sessions, and shares the lockout", async () => {
  const db = openMemoryDb();
  const id = createUser(db, { email: "me@x.com", name: "Me", password: "correct horse battery" }, NOW);
  await assert.rejects(changePassword(db, id, "wrong", "a brand new password", NOW), /current password is wrong/);
  await assert.rejects(changePassword(db, id, "correct horse battery", "short", NOW), /at least|characters/i);
  const s = await changePassword(db, id, "correct horse battery", "a brand new password", NOW);
  assert.ok(s.token);
  assert.equal((await login(db, "me@x.com", "a brand new password", NOW)).ok, true);
  assert.equal((await login(db, "me@x.com", "correct horse battery", NOW)).ok, false);
  for (let i = 0; i < 5; i++) await changePassword(db, id, "nope", "a brand new password 2", NOW).catch(() => {});
  await assert.rejects(changePassword(db, id, "a brand new password", "a brand new password 2", NOW), /Too many/);
});

test("migration adds the new columns to a v1.0.1 database and backfills keys", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mig-"));
  try {
    const file = path.join(dir, "app.db");
    const db = openDb(file);
    upsertDeals((db.prepare("INSERT INTO messages (message_id, sender_domain, from_addr, subject, received_at, auth_ok, status) VALUES ('m','r.com','a@r.com','s','2026-11-30',1,'extracted')").run(), db), 1, "Alpha", [serieV()], NOW);
    db.exec("DROP INDEX IF EXISTS idx_deals_product");
    db.exec("ALTER TABLE deals DROP COLUMN product_key");
    db.exec("ALTER TABLE users DROP COLUMN email_mode");
    db.exec("ALTER TABLE users DROP COLUMN terms_accepted_at");
    db.exec("DROP TABLE deal_flags");
    db.prepare("DELETE FROM state WHERE key = 'product_key_version'").run();
    db.close();
    const again = openDb(file);
    assert.ok((again.prepare("SELECT product_key FROM deals").get() as any).product_key);
    assert.equal((again.prepare("SELECT COUNT(*) AS n FROM deal_flags").get() as any).n, 0);
    again.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the 21+ agreement is recorded once and shows on the signed-in user", () => {
  const db = openMemoryDb();
  const id = createUser(db, { email: "me@x.com", name: "Me", password: "correct horse battery" }, NOW);
  const { token } = startSession(db, id, NOW);
  assert.equal(userForToken(db, token, NOW)!.terms_accepted, false);
  acceptTerms(db, id, NOW);
  const first = (db.prepare("SELECT terms_accepted_at AS t FROM users WHERE id = ?").get(id) as any).t;
  assert.equal(userForToken(db, token, NOW)!.terms_accepted, true);
  acceptTerms(db, id, day(5));
  assert.equal((db.prepare("SELECT terms_accepted_at AS t FROM users WHERE id = ?").get(id) as any).t, first, "the first acceptance time is kept");
});

test("rate limit: allows a burst up to the limit per address per minute, then resets; 0 turns it off", () => {
  resetRateLimits();
  const t0 = 1_000_000;
  for (let i = 0; i < 5; i++) assert.equal(allowRequest("1.2.3.4", 5, t0 + i), true);
  assert.equal(allowRequest("1.2.3.4", 5, t0 + 10), false, "sixth request in the minute");
  assert.equal(allowRequest("5.6.7.8", 5, t0 + 10), true, "another address is unaffected");
  assert.equal(allowRequest("1.2.3.4", 5, t0 + 60_001), true, "next minute");
  for (let i = 0; i < 50; i++) assert.equal(allowRequest("9.9.9.9", 0, t0), true);
  assert.equal(rateLimitPerMinute({}), 300);
  assert.equal(rateLimitPerMinute({ RATE_LIMIT_PER_MINUTE: "0" }), 0);
  assert.equal(rateLimitPerMinute({ RATE_LIMIT_PER_MINUTE: "abc" }), 300);
});
