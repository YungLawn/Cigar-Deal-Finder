import { test } from "node:test";
import assert from "node:assert/strict";
import { openMemoryDb } from "../db";
import { upsertDeals, searchDeals, listBrands } from "../deals/store";
import { enrichFromReference, type LookupFn } from "./enrich";
import { applyReferences, pendingLookups, referenceStats, refKey, saveReference } from "./store";
import { importReferenceCsv, parseCsv } from "./csv";
import { addWatch, createAlerts, unreadCount } from "../alerts/engine";
import type { ExtractedDeal } from "../extract/schema";

const NOW = new Date("2026-11-30T12:00:00Z");
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

function setup() {
  const db = openMemoryDb();
  db.prepare("INSERT INTO messages (message_id, sender_domain, from_addr, subject, received_at, auth_ok, status) VALUES ('m1','r.com','a@r.com','s','2026-11-30',1,'extracted')").run();
  db.prepare("INSERT INTO users (email, name, password_hash, created_at) VALUES ('a@x.com','A','h','t')").run();
  return db;
}
const deal = (title: string, over: Partial<ExtractedDeal> = {}): ExtractedDeal => ({ title, kind: "cigar", packSize: 1, salePriceCents: 1000, unitPriceCents: 1000, ...over });

const individual = deal("Padron 1964 Anniversary Exclusivo", { brand: "Padron", line: "1964 Anniversary", vitola: "Exclusivo" });
const brandWide = deal("Jas Sum Kral Nica Uber-Bouty Darlings", { brand: "Jas Sum Kral" });
const noBrand = deal("Mystery Box Sampler", { kind: "sampler" });

test("only individual cigars are looked up: brand-wide deals, samplers and already-known wrappers are skipped", () => {
  const db = setup();
  upsertDeals(db, 1, "R", [individual, brandWide, noBrand, deal("Oliva Serie V Maduro Toro", { brand: "Oliva", line: "Serie V", vitola: "Toro" })], NOW);
  const pending = pendingLookups(db, NOW, 10);
  assert.deepEqual(pending.map((p) => p.brand).sort(), ["Padron"], "Oliva already shows a wrapper in its title; the others aren't specific cigars");
});

test("a looked-up wrapper is saved, applied to deals, searchable, and counted", async () => {
  const db = setup();
  upsertDeals(db, 1, "R", [individual, deal("Padron 1964 Anniversary Exclusivo 5-pack", { brand: "Padron", line: "1964 Anniversary", vitola: "Exclusivo", salePriceCents: 5000 })], NOW);
  const calls: string[] = [];
  const lookup: LookupFn = async (q) => {
    calls.push(`${q.brand}|${q.line}`);
    return { wrapper: "Natural", sourceUrl: "https://cigars.example/padron-1964" };
  };
  const r = await enrichFromReference(db, lookup, NOW);
  assert.equal(r.looked, 1, "both Padron deals are the same cigar: one lookup");
  assert.equal(r.found, 1);
  assert.equal(r.applied, 2);
  assert.deepEqual(calls, ["Padron|1964 Anniversary"]);

  const rows = searchDeals(db, { now: NOW, wrapper: "Natural" });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].attrs_source, "reference");
  assert.equal(searchDeals(db, { now: NOW, q: "natural" }).length, 2, "found wrapper is searchable");
  assert.deepEqual(referenceStats(db), { found: 1, notFound: 0, web: 1, imported: 0 });

  // nothing left to do: no further lookups
  assert.equal((await enrichFromReference(db, lookup, NOW)).looked, 0);
  assert.equal(calls.length, 1);
});

test("known answers apply to new deals later without another lookup", async () => {
  const db = setup();
  saveReference(db, { brand: "Padron", line: "1964 Anniversary", wrapper: "Maduro", source: "import" }, NOW);
  upsertDeals(db, 1, "R", [individual], NOW);
  let called = 0;
  const r = await enrichFromReference(db, async () => (called++, null), NOW);
  assert.equal(r.applied, 1);
  assert.equal(called, 0);
  assert.equal(searchDeals(db, { now: NOW })[0].wrapper_group, "Maduro", "line-wide answer covers every size");
});

test("not-found is remembered for 30 days; errors stop the run and are not remembered", async () => {
  const db = setup();
  upsertDeals(db, 1, "R", [individual, deal("Cohiba Behike 52", { brand: "Cohiba", line: "Behike", vitola: "Toro" })], NOW);
  let n = 0;
  const none: LookupFn = async () => (n++, null);
  assert.equal((await enrichFromReference(db, none, NOW)).looked, 2);
  assert.equal(referenceStats(db).notFound, 2);
  assert.equal((await enrichFromReference(db, none, day(5))).looked, 0, "recent miss isn't retried");
  assert.equal((await enrichFromReference(db, none, day(31))).looked, 0, "31 days later, but the deals are stale now");
  upsertDeals(db, 1, "R", [deal("Padron 1964 Anniversary Exclusivo box", { brand: "Padron", line: "1964 Anniversary", vitola: "Exclusivo", salePriceCents: 22222 })], day(31));
  assert.equal((await enrichFromReference(db, none, day(31))).looked, 1, "retried after 30 days");

  const db2 = setup();
  upsertDeals(db2, 1, "R", [individual, deal("Cohiba Behike 52", { brand: "Cohiba", line: "Behike", vitola: "Toro" })], NOW);
  let calls = 0;
  const boom: LookupFn = async () => (calls++, Promise.reject(new Error("web search unavailable")));
  const r = await enrichFromReference(db2, boom, NOW);
  assert.equal(calls, 1, "stops at the first error");
  assert.match(r.error ?? "", /unavailable/);
  assert.equal(referenceStats(db2).notFound, 0, "an error is not a 'not found'");
});

test("the per-run limit is honored, and unrecognized wrappers are not stored as found", async () => {
  const db = setup();
  upsertDeals(db, 1, "R", ["A", "B", "C", "D"].map((b) => deal(`${b} Reserva Robusto`, { brand: b, line: "Reserva", vitola: "Robusto" })), NOW);
  const r = await enrichFromReference(db, async () => ({ wrapper: "Purple Haze" }), NOW, 3);
  assert.equal(r.looked, 3);
  assert.equal(r.found, 0, "'Purple Haze' is not a recognized wrapper type");
  assert.equal(referenceStats(db).notFound, 3);
});

test("a found wrapper lets existing watches alert on it", async () => {
  const db = setup();
  addWatch(db, 1, { query: "padron natural" }, NOW);
  const { newIds } = upsertDeals(db, 1, "R", [individual], NOW);
  await enrichFromReference(db, async () => ({ wrapper: "Natural" }), NOW);
  assert.equal(createAlerts(db, newIds, NOW), 1);
  assert.equal(unreadCount(db, 1), 1);
});

test("CSV import: quoted fields, validation messages, applied to current deals", () => {
  assert.deepEqual(parseCsv('brand,line,wrapper\r\n"Rocky Patel, Vintage",1990,Connecticut\n\n'), [["brand", "line", "wrapper"], ["Rocky Patel, Vintage", "1990", "Connecticut"]]);
  const db = setup();
  upsertDeals(db, 1, "R", [individual], NOW);
  const r = importReferenceCsv(
    db,
    `brand,line,vitola,wrapper
Padron,1964 Anniversary,,Maduro
Oliva,Serie V,Torro,Habano
,Serie G,,Connecticut
Perdomo,Reserve,Robusto,Purple Haze
Perdomo,Reserve,Robusto,Sumatra`,
    NOW,
  );
  assert.equal(r.imported, 2);
  assert.equal(r.problems.length, 3);
  assert.match(r.problems[0], /Row 3: "Torro" is not a recognized vitola/);
  assert.match(r.problems[2], /Row 5: "Purple Haze" is not a recognized wrapper/);
  assert.equal(r.appliedToDeals, 1);
  assert.equal(referenceStats(db).imported, 2);
  assert.deepEqual(importReferenceCsv(db, "name,color\nx,y", NOW).problems, ["The header row needs: brand, wrapper, and line and/or vitola."]);
  assert.equal(refKey("Rocky Patel", "Vintage 1990", "Robusto"), "rocky patel|vintage 1990|robusto");
});

test("brand filter: case-insensitive merge of spellings, counts, and filtering", () => {
  const db = setup();
  upsertDeals(db, 1, "R", [
    deal("Oliva Serie V Toro", { brand: "Oliva", salePriceCents: 1100 }),
    deal("Oliva Serie G Toro", { brand: "OLIVA", salePriceCents: 1200 }),
    deal("Oliva Serie O", { brand: "Oliva", salePriceCents: 1300 }),
    deal("Padron 1926", { brand: "Padron", salePriceCents: 2500 }),
    deal("Mystery", { salePriceCents: 900 }),
  ], NOW);
  assert.deepEqual(listBrands(db, NOW), [{ name: "Oliva", count: 3 }, { name: "Padron", count: 1 }]);
  assert.equal(searchDeals(db, { now: NOW, brand: "oliva" }).length, 3);
  assert.equal(searchDeals(db, { now: NOW, brand: "Padron", q: "1926" }).length, 1);
  assert.equal(searchDeals(db, { now: NOW, brand: "Nobody" }).length, 0);
});

test("brand spelling ties prefer mixed case", () => {
  const db = setup();
  upsertDeals(db, 1, "R", [deal("A", { brand: "OLIVA", salePriceCents: 1 + 500 }), deal("B", { brand: "Oliva", salePriceCents: 2 + 500 }), deal("C", { brand: "oliva", salePriceCents: 3 + 500 })], NOW);
  assert.deepEqual(listBrands(db, NOW), [{ name: "Oliva", count: 3 }]);
});
