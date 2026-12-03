import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb, openMemoryDb, getState } from "../db";
import { runPoll } from "./run";
import { rereadSkipped } from "./process";
import { recentUsage, recordUsage } from "./usage";
import { approveSender } from "../mail/senders";
import { searchDeals, sameDeal } from "../deals/store";
import { CLEAN_VERSION } from "../mail/clean";
import type { MailSource, RawMail } from "../mail/types";
import type { ImageRef } from "../extract/claude";

const NOW = new Date("2026-12-01T12:00:00Z");
const AUTH = ["mx.google.com; dkim=pass header.d=shop.example; dmarc=pass header.from=shop.example"];
let uid = 100;
const mail = (over: Partial<RawMail> = {}): RawMail => ({
  uid: ++uid, messageId: `<s${uid}@x>`, fromAddr: "deals@shop.example", fromDomain: "shop.example", subject: "Sale",
  date: NOW, authResults: AUTH, html: "<p>Hello</p>", text: null, ...over,
});
const source = (mails: RawMail[]): MailSource => ({ async fetchSince(last) { return { uidValidity: "1", mails: mails.filter((m) => m.uid > last) }; } });
const setup = () => {
  const db = openMemoryDb();
  approveSender(db, "shop.example", "Shop", NOW);
  return db;
};
const img = (src: string, alt = "") => `<a href="https://shop.example/l"><img src="${src}" alt="${alt}"></a>`;

test("an identical resend costs nothing and refreshes the deals", async () => {
  const db = setup();
  let calls = 0;
  const model = async () => (calls++, { deals: [{ title: "Rocky Patel Edge Toro", kind: "cigar", sale_price: 5, pack_size: 1 }] });
  const html = "<p>Rocky Patel Edge Toro $5.00 each</p>";
  const r1 = await runPoll({ db, source: source([mail({ html })]), callModel: model, now: NOW });
  assert.ok(!r1.busy && r1.process.extracted === 1);
  const later = new Date(NOW.getTime() + 3 * 86_400_000);
  const r2 = await runPoll({ db, source: source([mail({ html, date: later })]), callModel: model, now: later });
  assert.ok(!r2.busy);
  assert.equal(calls, 1, "the resend was not read again");
  assert.equal(r2.process.saved, 1);
  const [d] = searchDeals(db, { now: later });
  assert.equal(d.last_seen_at, later.toISOString());
  assert.equal(d.mail_count, 2);
  assert.equal(recentUsage(db)[0].saved_calls, 1);
});

test("deals are dated by when the email was sent, not when it was read", async () => {
  const db = setup();
  const model = async () => ({ deals: [{ title: "Rocky Patel Edge Toro", kind: "cigar", sale_price: 5, pack_size: 1 }] });
  const sent = new Date(NOW.getTime() - 12 * 3_600_000); // an evening email read the next morning
  await runPoll({ db, source: source([mail({ html: "<p>Rocky Patel Edge Toro $5.00 each</p>", date: sent })]), callModel: model, now: NOW });
  const [d] = searchDeals(db, { now: NOW });
  assert.equal(d.first_seen_at, sent.toISOString());
  assert.equal(d.last_seen_at, sent.toISOString());
  // An older copy read afterwards never moves last-seen back; a future date falls back to the read time.
  await runPoll({ db, source: source([mail({ html: "<p>Edge Toro still $5.00 each</p>", date: new Date(sent.getTime() - 86_400_000) })]), callModel: model, now: NOW });
  const [e] = searchDeals(db, { now: NOW });
  assert.equal(e.first_seen_at, new Date(sent.getTime() - 86_400_000).toISOString(), "first-seen moves to the earlier email");
  assert.equal(e.last_seen_at, sent.toISOString(), "last-seen stays at the newest email");
  const later = new Date(NOW.getTime() + 3_600_000);
  await runPoll({ db, source: source([mail({ html: "<p>Last call: Edge Toro $5.00 each</p>", date: new Date(NOW.getTime() + 86_400_000) })]), callModel: model, now: later });
  assert.equal(searchDeals(db, { now: later })[0].last_seen_at, later.toISOString(), "a future-dated email counts as read time");
});

test("banners already read are not sent again; their deals are refreshed", async () => {
  const db = setup();
  const seen: ImageRef[][] = [];
  const model = async (_s: string, _u: string, images?: ImageRef[]) => {
    seen.push(images ?? []);
    return { deals: [{ title: "Jas Sum Kral", kind: "cigar", sale_price: 2.95, pack_size: 1, image_index: images?.[0]?.n }] };
  };
  const banner = img("https://cdn.shop.example/jsk.jpg", "JAS SUM KRAL");
  await runPoll({ db, source: source([mail({ subject: "A", html: `<p>One</p>${banner}` })]), callModel: model, now: NOW });
  assert.deepEqual(seen[0], [{ n: 1, url: "https://cdn.shop.example/jsk.jpg" }]);
  assert.equal(searchDeals(db, { now: NOW })[0].image_url, "https://cdn.shop.example/jsk.jpg");

  // Another email reuses the banner and has no prices of its own: no model call at all.
  const later = new Date(NOW.getTime() + 2 * 86_400_000);
  const r = await runPoll({ db, source: source([mail({ subject: "B", html: `<p>Hello again</p>${banner}`, date: later })]), callModel: model, now: later });
  assert.ok(!r.busy);
  assert.equal(seen.length, 1);
  assert.equal(r.process.saved, 1);
  assert.equal(searchDeals(db, { now: later })[0].last_seen_at, later.toISOString());

  // A third email: old banner plus a new one. Only the new one is sent, keeping its own number.
  const fresh = img("https://cdn.shop.example/new.jpg", "NEW");
  await runPoll({ db, source: source([mail({ subject: "C", html: `<p>Hi</p>${banner}${fresh}` })]), callModel: model, now: later });
  assert.deepEqual(seen[1], [{ n: 2, url: "https://cdn.shop.example/new.jpg" }]);

  // "Re-read skipped" forgets what was read.
  assert.equal(rereadSkipped(db) >= 1, true);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM image_reads").get() as { n: number }).n, 0);
});

test("a discount-only deal is stored without a price and is not duplicated on a resend", async () => {
  const db = setup();
  const model = async () => ({
    deals: [
      { title: "Rocky Patel cigars", brand: "Rocky Patel", kind: "cigar", discount_percent: 49, conditions: "up to" },
      { title: "25% off orders of $99+", kind: "promo", discount_percent: 25, promo_code: "CYBERCASH", conditions: "orders of $99 or more" },
    ],
  });
  await runPoll({ db, source: source([mail({ html: "<p>Rocky Patel 49% off</p>" })]), callModel: model, now: NOW });
  await runPoll({ db, source: source([mail({ subject: "Again", html: "<p>Rocky Patel 49% off, last day</p>" })]), callModel: model, now: NOW });
  const deals = searchDeals(db, { now: NOW });
  assert.equal(deals.length, 2);
  assert.ok(deals.every((d) => d.sale_price_cents === null));
  assert.equal(searchDeals(db, { now: NOW, kind: "promo" })[0].promo_code, "CYBERCASH");
  assert.equal(searchDeals(db, { now: NOW, minDiscountPct: 40 }).length, 1);
  assert.equal(searchDeals(db, { now: NOW, sort: "unit" }).length, 2, "sorting by price copes with missing prices");
});

test("the same offer written two ways is one deal, but different products at one price are not", () => {
  const sig = (title: string, price: number | null = 295, pct: number | null = 77) => ({ title, packSize: 1, salePriceCents: price, discountPct: pct });
  assert.equal(sameDeal(sig("Jas Sum Kral cigars"), sig("Jas Sum Kral Nica Uber-Bouty Darlings")), true);
  assert.equal(sameDeal(sig("Jas Sum Kral cigars"), sig("Jas Sum Kral cigars", 300)), false, "different price");
  assert.equal(sameDeal(sig("Rocky Patel Edge Robusto", 500), sig("Rocky Patel Edge Toro", 500)), false, "different sizes");
  assert.equal(sameDeal(sig("Rocky Patel", 500), sig("Rocky Patel Edge Toro", 500)), false, "a bare brand does not swallow products");
  assert.equal(sameDeal(sig("Variety packs", null, 75), sig("Variety Packs", null, 75)), true);
  assert.equal(sameDeal(sig("Variety packs", null, 75), sig("Variety packs", null, 50)), false);
});

test("old databases are rebuilt in place: data and alerts survive and prices become optional", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cc-")), "old.db");
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE messages (id INTEGER PRIMARY KEY, message_id TEXT NOT NULL UNIQUE, uid INTEGER, sender_domain TEXT NOT NULL, from_addr TEXT NOT NULL, subject TEXT NOT NULL, received_at TEXT NOT NULL, auth_ok INTEGER NOT NULL, status TEXT NOT NULL, detail TEXT, attempts INTEGER NOT NULL DEFAULT 0, text_body TEXT, links_json TEXT, processed_at TEXT);
    CREATE TABLE deals (id INTEGER PRIMARY KEY, retailer TEXT NOT NULL, message_id INTEGER NOT NULL REFERENCES messages(id), title TEXT NOT NULL, brand TEXT, line TEXT, vitola TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('cigar','sampler','accessory','other')), pack_label TEXT, pack_size INTEGER, sale_price_cents INTEGER NOT NULL, original_price_cents INTEGER, unit_price_cents INTEGER,
      discount_pct INTEGER, promo_code TEXT, conditions TEXT, expires_at TEXT, url TEXT, search_text TEXT NOT NULL, dedupe_key TEXT NOT NULL UNIQUE, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, mail_count INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE watches (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, label TEXT NOT NULL, query TEXT NOT NULL, max_unit_price_cents INTEGER, min_discount_pct INTEGER, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
    CREATE TABLE alerts (id INTEGER PRIMARY KEY, watch_id INTEGER NOT NULL REFERENCES watches(id) ON DELETE CASCADE, deal_id INTEGER NOT NULL REFERENCES deals(id) ON DELETE CASCADE, created_at TEXT NOT NULL, read_at TEXT, emailed_at TEXT, UNIQUE (watch_id, deal_id));
    INSERT INTO messages VALUES (1,'<a>',1,'shop.example','x','s','2026-11-30T00:00:00Z',1,'extracted',NULL,0,NULL,NULL,NULL);
    INSERT INTO deals (id, retailer, message_id, title, kind, sale_price_cents, search_text, dedupe_key, first_seen_at, last_seen_at) VALUES (7,'Shop',1,'Oliva Serie V','cigar',1500,' shop oliva ','k1','2026-11-30T00:00:00Z','2026-11-30T00:00:00Z');
    INSERT INTO users VALUES (1,'u@x.com','U','h',0,'t');
    INSERT INTO watches VALUES (1,1,'w','oliva',NULL,NULL,1,'t');
    INSERT INTO alerts VALUES (1,1,7,'t',NULL,NULL);
  `);
  old.close();

  const db = openDb(file);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM deals").get() as { n: number }).n, 1);
  assert.equal((db.prepare("SELECT deal_id FROM alerts").get() as { deal_id: number }).deal_id, 7);
  db.prepare("INSERT INTO deals (retailer, message_id, title, kind, discount_pct, search_text, dedupe_key, first_seen_at, last_seen_at) VALUES ('Shop',1,'Sitewide','promo',25,' x ','k2','t','t')").run();
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal((db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys, 1);
  db.close();
  openDb(file).close(); // a second open changes nothing
});

test("after an upgrade, stored mail is cleaned again once and re-read; duplicates merge", async () => {
  const db = setup();
  let calls = 0;
  const model = async () => (calls++, { deals: [{ title: "Humidor Haul 25-Cigar Sampler", kind: "sampler", sale_price: 69.99, pack_size: 25 }] });
  const m = mail({ html: "<p>Humidor Haul 25-Cigar Sampler $69.99</p>" });
  await runPoll({ db, source: source([m]), callModel: model, now: NOW });
  // Pretend this message was stored by an older cleaner, with different text.
  db.prepare("UPDATE messages SET clean_version = 1, text_body = 'old text', content_hash = 'stale'").run();
  db.prepare("DELETE FROM state WHERE key = 'clean_version'").run();
  const r = await runPoll({ db, source: source([m]), callModel: model, now: NOW });
  assert.ok(!r.busy);
  assert.equal(calls, 2, "re-read once");
  assert.equal(searchDeals(db, { now: NOW }).length, 1, "no duplicate");
  assert.equal(getState(db, "clean_version"), String(CLEAN_VERSION));
  assert.equal((db.prepare("SELECT clean_version v FROM messages").get() as { v: number }).v, CLEAN_VERSION);
  const again = await runPoll({ db, source: source([m]), callModel: model, now: NOW });
  assert.ok(!again.busy);
  assert.equal(calls, 2, "and not again");
});

test("usage is totalled per day", () => {
  const db = openMemoryDb();
  recordUsage(db, { input: 1000, output: 200, images: 2 }, NOW);
  recordUsage(db, { input: 500, output: 100, images: 0 }, NOW);
  assert.deepEqual({ ...recentUsage(db)[0] }, { day: "2026-12-01", calls: 2, input_tokens: 1500, output_tokens: 300, images: 2, saved_calls: 0 });
});

test("a stored email's personalized pictures are never sent to the model", async () => {
  const db = setup();
  const seen: ImageRef[][] = [];
  const model = async (_s: string, _u: string, images?: ImageRef[]) => (seen.push(images ?? []), { deals: [] });
  const html = `<p>Top sellers</p>${img("https://recs.listrakbi.com/composer/image/abc/1.jpg", "x")}`;
  // Simulate mail stored by an older version: the picture is in the stored list.
  db.prepare("INSERT INTO messages (message_id, uid, sender_domain, from_addr, subject, received_at, auth_ok, status, text_body, links_json, images_json, content_hash, clean_version) VALUES ('<old>',1,'shop.example','a','S',?,1,'new','Top sellers [IMG1] x [L1]','[\"https://shop.example/l\"]','[\"https://recs.listrakbi.com/composer/image/abc/1.jpg\"]','h',?)").run(NOW.toISOString(), CLEAN_VERSION);
  const r = await runPoll({ db, source: source([]), callModel: model, now: NOW });
  assert.ok(!r.busy);
  assert.equal(seen.length, 0, "no model call: nothing readable and no prices");
  void html;
});
