import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import zlib from "node:zlib";
import type { AddressInfo } from "node:net";
import { openMemoryDb } from "../db";
import { upsertDeals, searchDeals } from "../deals/store";
import { fetchPage, isPrivateAddress } from "./fetch";
import { judgeLink, type DealForCheck } from "./judge";
import { checkLinks, resetLinkChecks } from "./check";

const NOW = new Date("2026-12-01T12:00:00Z");
let server: http.Server;
let base = "";
let hits: string[] = [];

const page = (title: string, extra = "") => `<html><head><title>${title}</title>${extra}</head><body><h1>${title}</h1></body></html>`;

before(async () => {
  server = http.createServer((req, res) => {
    hits.push(req.url ?? "");
    const url = req.url ?? "";
    const html = (body: string, status = 200) => (res.writeHead(status, { "content-type": "text/html" }), res.end(body));
    if (url === "/p/oliva-serie-v") return html(page("Oliva Serie V Melanio Robusto | Shop"));
    if (url === "/p/factory-smokes-sweet") return html(page("Factory Smokes Robusto Sweet by Drew Estate"));
    if (url === "/redir") return (res.writeHead(302, { location: "/p/oliva-serie-v" }), res.end());
    if (url === "/loop") return (res.writeHead(302, { location: "/loop" }), res.end());
    if (url === "/private") return (res.writeHead(302, { location: "http://169.254.169.254/latest" }), res.end());
    if (url === "/gone") return html("nope", 404);
    if (url === "/soft404") return html(page("Page Not Found"));
    if (url === "/wall") return html(page("Just a moment..."), 403);
    if (url === "/slow") return;
    if (url === "/bomb") {
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
      return res.end(zlib.gzipSync(Buffer.alloc(200_000_000, "a")));
    }
    if (url === "/drip") {
      res.writeHead(200, { "content-type": "text/html" });
      const t = setInterval(() => res.write("x"), 50);
      return void res.on("close", () => clearInterval(t));
    }
    if (url === "/json") return html(page("Shop", `<script type="application/ld+json">{"@type":"Product","name":"Arturo Fuente 8-5-8 Maduro","offers":{"@type":"Offer","price":"89.99"}}</script>`));
    if (url === "/cookie") return (res.writeHead(302, { location: "/needs-cookie", "set-cookie": "s=1; Path=/" }), res.end());
    if (url === "/needs-cookie") return html(req.headers.cookie?.includes("s=1") ? page("Oliva Serie V Melanio Robusto") : page("Error"));
    html(page("Home"));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const opts = { allowPrivate: true };
const deal = (title: string, over: Partial<DealForCheck> = {}): DealForCheck => ({ title, brand: null, line: null, kind: "cigar", sale_price_cents: 899, unit_price_cents: 899, ...over });

test("private and internal addresses are recognised", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.5", "172.20.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ["8.8.8.8", "151.101.1.1", "2606:4700::1111"]) assert.equal(isPrivateAddress(ip), false, ip);
});

test("the fetcher refuses internal targets by default", async () => {
  for (const u of ["http://127.0.0.1/", "http://localhost/", "http://[::1]/", "http://169.254.169.254/", "file:///etc/passwd", "http://a:b@example.com/", "http://example.com:8080/"]) {
    const r = await fetchPage(u, { timeoutMs: 3000 });
    assert.ok(r.error, u);
    assert.equal(r.status, 0);
  }
});

test("redirects are followed, loops stop, cookies survive a redirect", async () => {
  const r = await fetchPage(`${base}/redir`, opts);
  assert.equal(r.status, 200);
  assert.equal(r.finalUrl, `${base}/p/oliva-serie-v`);
  assert.equal(r.hops, 1);
  assert.match((await fetchPage(`${base}/loop`, opts)).error ?? "", /redirects/);
  assert.match((await fetchPage(`${base}/cookie`, opts)).html, /Oliva Serie V/);
});

test("a redirect into a private address is refused", async () => {
  const r = await fetchPage(`${base}/private`, { allowPrivate: false, timeoutMs: 3000 });
  assert.ok(r.error);
});

test("a hung server times out", async () => {
  const r = await fetchPage(`${base}/slow`, { ...opts, timeoutMs: 300 });
  assert.match(r.error ?? "", /timed out/);
});

test("a compressed page that expands enormously is cut off at the size limit", async () => {
  const r = await fetchPage(`${base}/bomb`, { ...opts, maxBytes: 100_000 });
  assert.equal(r.status, 200);
  assert.ok(r.html.length < 500_000, `kept ${r.html.length} bytes`);
});

test("a server that trickles bytes forever is cut off at the overall deadline", async () => {
  const t = Date.now();
  await fetchPage(`${base}/drip`, { ...opts, timeoutMs: 600 });
  assert.ok(Date.now() - t < 2000);
});

test("judge: matching page is ok, other product is a mismatch", async () => {
  assert.equal(judgeLink(deal("Oliva Serie V Melanio Robusto", { brand: "Oliva" }), await fetchPage(`${base}/p/oliva-serie-v`, opts)).status, "ok");
  const wrong = judgeLink(deal("Baccarat Rothschild Natural", { brand: "Baccarat" }), await fetchPage(`${base}/p/factory-smokes-sweet`, opts));
  assert.equal(wrong.status, "mismatch");
  assert.match(wrong.note, /Factory Smokes/);
});

test("judge: structured data counts, and a different price is mentioned", async () => {
  const v = judgeLink(deal("Arturo Fuente 8-5-8 Maduro", { brand: "Arturo Fuente", sale_price_cents: 1999, unit_price_cents: 1999 }), await fetchPage(`${base}/json`, opts));
  assert.equal(v.status, "ok");
  assert.match(v.note, /\$89\.99/);
});

test("judge: dead, soft-404, bot wall and unreachable are told apart", async () => {
  const d = deal("Oliva Serie V");
  assert.equal(judgeLink(d, await fetchPage(`${base}/gone`, opts)).status, "dead");
  assert.equal(judgeLink(d, await fetchPage(`${base}/soft404`, opts)).status, "dead");
  assert.equal(judgeLink(d, await fetchPage(`${base}/wall`, opts)).status, "blocked");
  assert.equal(judgeLink(d, await fetchPage(`${base}/slow`, { ...opts, timeoutMs: 200 })).status, "unreachable");
});

test("judge: campaign and discount-only links are never called a mismatch", async () => {
  const promo = judgeLink(deal("20% off your next order", { kind: "promo", sale_price_cents: null, unit_price_cents: null }), await fetchPage(`${base}/p/factory-smokes-sweet`, opts));
  assert.equal(promo.status, "unclear");
  const pct = judgeLink(deal("Working Man's 90+ Rated Five Packs", { sale_price_cents: null }), await fetchPage(`${base}/`, opts));
  assert.notEqual(pct.status, "mismatch");
});

function seedDeals() {
  const db = openMemoryDb();
  db.prepare("INSERT INTO messages (message_id, sender_domain, from_addr, subject, received_at, auth_ok, status) VALUES ('m1','s.example','a','s',?,1,'extracted')").run(NOW.toISOString());
  const id = Number((db.prepare("SELECT id FROM messages").get() as { id: number }).id);
  const mk = (title: string, url: string, cents: number) => ({ title, kind: "cigar" as const, salePriceCents: cents, unitPriceCents: cents, url, brand: title.split(" ")[0] });
  upsertDeals(db, id, "Shop", [
    mk("Oliva Serie V Melanio Robusto", `${base}/p/oliva-serie-v`, 899),
    mk("Baccarat Rothschild Natural", `${base}/p/factory-smokes-sweet`, 499),
    mk("Padron Anniversary 1964", `${base}/gone`, 1299),
  ], NOW);
  return db;
}

test("checkLinks records verdicts once, per link, and honours the cap and the retry policy", async () => {
  const db = seedDeals();
  hits = [];
  const opened = () => hits.filter((h) => h.startsWith("/p/") || h === "/gone").length;
  const fetchFn = (u: string) => fetchPage(u, opts);
  const r = await checkLinks(db, { fetchFn, now: NOW, hostDelayMs: 0 });
  assert.equal(r.checked, 3);
  assert.deepEqual(r.byStatus, { ok: 1, mismatch: 1, dead: 1 });
  const status = (t: string) => (db.prepare("SELECT link_status s FROM deals WHERE title = ?").get(t) as { s: string }).s;
  assert.equal(status("Baccarat Rothschild Natural"), "mismatch");
  assert.equal(opened(), 3);
  await checkLinks(db, { fetchFn, now: NOW, hostDelayMs: 0 });
  assert.equal(opened(), 3, "already-checked links are not opened again");

  assert.equal(searchDeals(db, { now: NOW, hideFlagged: true }).length, 1);
  assert.equal(searchDeals(db, { now: NOW }).length, 3);

  assert.equal(resetLinkChecks(db, NOW), 3);
  const capped = await checkLinks(db, { fetchFn, now: NOW, hostDelayMs: 0, max: 2 });
  assert.equal(capped.checked, 2);
});

test("a changed link is checked again, and unreachable ones are retried only after a while", async () => {
  const db = seedDeals();
  const fetchFn = (u: string) => fetchPage(u, opts);
  await checkLinks(db, { fetchFn, now: NOW, hostDelayMs: 0 });
  db.prepare("UPDATE deals SET url = ? WHERE title LIKE 'Padron%'").run(`${base}/p/oliva-serie-v`);
  hits = [];
  await checkLinks(db, { fetchFn, now: NOW, hostDelayMs: 0 });
  assert.equal(hits.length, 1);

  db.prepare("UPDATE deals SET link_status = 'unreachable', link_checked_at = ?").run(NOW.toISOString());
  hits = [];
  await checkLinks(db, { fetchFn, now: new Date(NOW.getTime() + 3_600_000), hostDelayMs: 0 });
  assert.equal(hits.length, 0, "too soon to retry");
  await checkLinks(db, { fetchFn, now: new Date(NOW.getTime() + 7 * 3_600_000), hostDelayMs: 0 });
  assert.ok(hits.length > 0);
});

test("requests to the same site are spaced out, and a crashing fetch is recorded, not thrown", async () => {
  const db = seedDeals();
  const waits: number[] = [];
  const r = await checkLinks(db, {
    now: NOW,
    hostDelayMs: 5000,
    sleep: async (ms) => void waits.push(ms),
    fetchFn: async () => {
      throw new Error("boom");
    },
  });
  assert.equal(r.byStatus.unreachable, 3);
  assert.ok(waits.length >= 2 && waits.every((w) => w > 0));
});

test("a second check started while one is running does nothing", async () => {
  const db = seedDeals();
  db.prepare("INSERT INTO state (key, value) VALUES ('link_lock', ?)").run(String(NOW.getTime()));
  const r = await checkLinks(db, { now: NOW, hostDelayMs: 0, fetchFn: () => assert.fail("must not fetch") });
  assert.equal(r.busy, true);
  assert.equal(r.checked, 0);
  // a lock left behind by a crash expires
  const later = new Date(NOW.getTime() + 6 * 60_000);
  assert.equal((await checkLinks(db, { now: later, hostDelayMs: 0, fetchFn: (u) => fetchPage(u, opts) })).checked, 3);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM state WHERE key = 'link_lock'").get()!.n, 0, "lock released");
});

test("different websites are checked side by side, one website at a time", async () => {
  const db = openMemoryDb();
  db.prepare("INSERT INTO messages (message_id, sender_domain, from_addr, subject, received_at, auth_ok, status) VALUES ('m1','s.example','a','s',?,1,'extracted')").run(NOW.toISOString());
  const mk = (i: number, host: string) => ({ title: `Padron Serie ${i}`, kind: "cigar" as const, salePriceCents: 1000 + i, unitPriceCents: 1000 + i, url: `https://${host}/p/${i}`, brand: "Padron" });
  upsertDeals(db, 1, "Shop", [mk(1, "a.example"), mk(2, "a.example"), mk(3, "b.example"), mk(4, "c.example")], NOW);
  let active = 0, peak = 0;
  const perHost = new Map<string, number>();
  let overlapped = false;
  const fetchFn = async (u: string) => {
    const host = new URL(u).hostname;
    perHost.set(host, (perHost.get(host) ?? 0) + 1);
    if (perHost.get(host)! > 1) overlapped = true;
    active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 40));
    active--;
    perHost.set(host, perHost.get(host)! - 1);
    return { status: 200, finalUrl: u, hops: 0, contentType: "text/html", html: page("Padron Serie") };
  };
  const r = await checkLinks(db, { now: NOW, hostDelayMs: 0, fetchFn });
  assert.equal(r.checked, 4);
  assert.equal(overlapped, false, "never two requests to one website at once");
  assert.equal(peak, 3, "the three websites run side by side");
});
