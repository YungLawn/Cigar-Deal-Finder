import { test } from "node:test";
import assert from "node:assert/strict";
import { openMemoryDb, getState } from "../db";
import { runPoll } from "./run";
import { retryMessage } from "./process";
import { PermanentExtractionError } from "../extract/errors";
import { approveSender, blockSender } from "../mail/senders";
import { addWatch, unreadCount } from "../alerts/engine";
import { searchDeals } from "../deals/store";
import type { MailSource, RawMail } from "../mail/types";

const NOW = new Date("2026-11-30T12:00:00Z");
const GOOD_AUTH = ["mx.google.com; dkim=pass header.d=shop.example; dmarc=pass header.from=shop.example"];
// A DKIM signature by shop.example says nothing about mail claiming to be from evil.example.
const OTHER_DOMAINS_DKIM = ["mx.google.com; dkim=pass header.d=shop.example; spf=pass"];

let uid = 0;
const mail = (over: Partial<RawMail> = {}): RawMail => ({
  uid: ++uid,
  messageId: `<m${uid}@x>`,
  fromAddr: "deals@shop.example",
  fromDomain: "shop.example",
  subject: "Weekend sale",
  date: NOW,
  authResults: GOOD_AUTH,
  html: '<p>Oliva Serie V Box of 24 only $139.56 <a href="https://shop.example/oliva">Buy</a></p>',
  text: null,
  ...over,
});

const modelReturning = (calls: { n: number }) => async () => {
  calls.n++;
  return { deals: [{ title: "Oliva Serie V Box of 24", kind: "cigar", pack_size: 24, pack_label: "box of 24", sale_price: 139.56, original_price: 249.99, link_index: 1 }] };
};

function source(mails: RawMail[], validity = "1"): MailSource & { asked: number[] } {
  const s = {
    asked: [] as number[],
    async fetchSince(last: number) {
      s.asked.push(last);
      return { uidValidity: validity, mails: mails.filter((m) => m.uid > last) };
    },
  };
  return s;
}

function setup() {
  const db = openMemoryDb();
  db.prepare("INSERT INTO users (email, name, password_hash, created_at) VALUES ('u@x.com','U','h','t')").run();
  return db;
}

test("unknown sender waits; after approval its mail is extracted and alerts fire", async () => {
  const db = setup();
  addWatch(db, 1, { query: "oliva" }, NOW);
  const calls = { n: 0 };
  const src = source([mail()]);

  const r1 = await runPoll({ db, source: src, callModel: modelReturning(calls), now: NOW });
  assert.ok(!r1.busy);
  assert.equal(r1.process.waitingForApproval, 1);
  assert.equal(calls.n, 0, "no model call for unapproved senders");
  assert.equal(searchDeals(db, { now: NOW }).length, 0);

  approveSender(db, "shop.example", "Shop", NOW);
  const r2 = await runPoll({ db, source: src, callModel: modelReturning(calls), now: NOW });
  assert.ok(!r2.busy);
  assert.equal(r2.process.extracted, 1);
  assert.equal(r2.alerts, 1);
  assert.equal(unreadCount(db, 1), 1);
  const [deal] = searchDeals(db, { now: NOW });
  assert.equal(deal.retailer, "Shop");
  assert.equal(deal.url, "https://shop.example/oliva");
  assert.equal(deal.discount_pct, 44);

  // polling again fetches nothing new and doesn't re-extract
  const r3 = await runPoll({ db, source: src, callModel: modelReturning(calls), now: NOW });
  assert.ok(!r3.busy);
  assert.equal(r3.fetched, 0);
  assert.equal(calls.n, 1);
  assert.deepEqual(src.asked.slice(-1), [uid]);
});

test("blocked senders and failed authentication are quarantined without a model call", async () => {
  const db = setup();
  approveSender(db, "shop.example", "Shop", NOW);
  approveSender(db, "evil.example", "Evil", NOW);
  blockSender(db, "bad.example", NOW);
  const calls = { n: 0 };
  const src = source([
    mail({ authResults: [] }), // approved domain, but spoofable: no authentication
    mail({ fromDomain: "bad.example", fromAddr: "x@bad.example", authResults: ["mx.google.com; dmarc=pass header.from=bad.example"] }),
    mail({ fromDomain: "evil.example", fromAddr: "x@evil.example", authResults: OTHER_DOMAINS_DKIM }), // auth passes for a different domain
  ]);
  const r = await runPoll({ db, source: src, callModel: modelReturning(calls), now: NOW });
  assert.ok(!r.busy);
  assert.equal(r.process.quarantined, 3);
  assert.equal(calls.n, 0);
  const bodies = db.prepare("SELECT COUNT(*) n FROM messages WHERE text_body IS NOT NULL").get() as { n: number };
  assert.equal(bodies.n, 0, "quarantined bodies are dropped");
});

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

test("temporary model failures retry up to six times, then mark failed; admin can retry", async () => {
  const db = setup();
  approveSender(db, "shop.example", "Shop", NOW);
  const src = source([mail()]);
  const boom = async () => {
    throw new HttpError(529, "API overloaded");
  };
  const r1 = await runPoll({ db, source: src, callModel: boom, now: NOW });
  assert.ok(!r1.busy && r1.process.retrying === 1);
  for (let i = 0; i < 4; i++) await runPoll({ db, source: src, callModel: boom, now: NOW });
  const r6 = await runPoll({ db, source: src, callModel: boom, now: NOW });
  assert.ok(!r6.busy && r6.process.failed === 1);
  const row = db.prepare("SELECT id, status, detail, attempts FROM messages").get() as any;
  assert.deepEqual([row.status, row.detail, row.attempts], ["failed", "API overloaded", 6]);

  retryMessage(db, row.id);
  const calls = { n: 0 };
  const r7 = await runPoll({ db, source: src, callModel: modelReturning(calls), now: NOW });
  assert.ok(!r7.busy && r7.process.extracted === 1);
});

test("a cut-off answer is not retried; an odd answer gets one more try", async () => {
  const db = setup();
  approveSender(db, "shop.example", "Shop", NOW);
  const src = source([mail({ subject: "Huge sale" }), mail({ subject: "Odd one", html: '<p>Padron 1964 Torpedo only $17.50 <a href="https://shop.example/padron">Buy</a></p>' })]);
  let n = 0;
  const callModel = async () => {
    n++;
    if (n === 1) throw new PermanentExtractionError("The model's answer was cut off (too many deals in one email).");
    throw new Error("The model did not return a deals list.");
  };
  const r1 = await runPoll({ db, source: src, callModel, now: NOW });
  assert.ok(!r1.busy && r1.process.failed === 1 && r1.process.retrying === 1);
  const r2 = await runPoll({ db, source: src, callModel, now: NOW });
  assert.ok(!r2.busy && r2.process.failed === 1, "the odd one fails on its second try");
  assert.equal(n, 3, "three calls in total, not six");
});

test("an account problem stops the check, leaves every email untouched, and shows why", async () => {
  const db = setup();
  approveSender(db, "shop.example", "Shop", NOW);
  const src = source([mail(), mail({ subject: "Another" })]);
  let n = 0;
  const callModel = async () => {
    n++;
    throw new HttpError(400, "Your credit balance is too low to access the Anthropic API.");
  };
  const r = await runPoll({ db, source: src, callModel, now: NOW });
  assert.ok(!r.busy);
  assert.equal(n, 1, "stopped after the first call");
  assert.match(r.process.halted ?? "", /credit or billing/);
  assert.deepEqual(db.prepare("SELECT status, attempts FROM messages ORDER BY id").all().map((m: any) => [m.status, m.attempts]), [["new", 0], ["new", 0]]);
  assert.match(getState(db, "model_halt") ?? "", /credit or billing/);
  assert.equal(getState(db, "model_halt_since"), NOW.toISOString(), "when the trouble started");
  await runPoll({ db, source: src, callModel, now: new Date(NOW.getTime() + 3_600_000) });
  assert.equal(getState(db, "model_halt_since"), NOW.toISOString(), "a later failure keeps the start time");

  const calls = { n: 0 };
  const ok = await runPoll({ db, source: src, callModel: modelReturning(calls), now: NOW });
  assert.ok(!ok.busy && ok.process.extracted >= 1);
  assert.equal(getState(db, "model_halt"), null, "the notice clears once reading works again");
  assert.equal(getState(db, "model_halt_since"), null);
});

test("two temporary failures in a row stop the check instead of hammering the service", async () => {
  const db = setup();
  approveSender(db, "shop.example", "Shop", NOW);
  const src = source([mail({ subject: "One" }), mail({ subject: "Two" }), mail({ subject: "Three" })]);
  let n = 0;
  const callModel = async () => {
    n++;
    throw new HttpError(503, "unavailable");
  };
  const r = await runPoll({ db, source: src, callModel, now: NOW });
  assert.ok(!r.busy);
  assert.equal(n, 2);
  assert.match(r.process.halted ?? "", /temporarily unavailable/);
  assert.equal((db.prepare("SELECT attempts FROM messages ORDER BY id").all() as any[]).map((m) => m.attempts).join(), "1,1,0");
});

test("the daily token budget holds back new emails once it is used up", async () => {
  const db = setup();
  approveSender(db, "shop.example", "Shop", NOW);
  const src = source([mail({ subject: "One" }), mail({ subject: "Two" })]);
  db.prepare("INSERT INTO api_usage (day, calls, input_tokens, output_tokens) VALUES (?, 3, 90000, 10000)").run("2026-11-30");
  const calls = { n: 0 };
  const held = await runPoll({ db, source: src, callModel: modelReturning(calls), now: NOW, dailyTokenBudget: 100_000 });
  assert.ok(!held.busy);
  assert.equal(calls.n, 0, "no model calls over budget");
  assert.equal(held.process.deferred, 2);
  assert.equal(held.process.budgetReached, true);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM messages WHERE status = 'new'").get()!.n, 2);

  const next = new Date("2026-12-01T12:00:00Z");
  const fresh = await runPoll({ db, source: src, callModel: modelReturning(calls), now: next, dailyTokenBudget: 100_000 });
  assert.ok(!fresh.busy && fresh.process.extracted >= 1, "a new day starts a fresh budget");
});

test("emails without prices are skipped; a held lock makes the second poll back off", async () => {
  const db = setup();
  approveSender(db, "shop.example", "Shop", NOW);
  const calls = { n: 0 };
  const src = source([mail({ html: "<p>Our new store hours</p>" })]);
  const r = await runPoll({ db, source: src, callModel: modelReturning(calls), now: NOW });
  assert.ok(!r.busy && r.process.skipped === 1);
  assert.equal(calls.n, 0);

  db.prepare("INSERT INTO state (key, value) VALUES ('poll_lock', ?)").run(String(NOW.getTime() - 60_000));
  assert.deepEqual(await runPoll({ db, source: src, callModel: modelReturning(calls), now: NOW }), { busy: true });
  // a stale lock (crashed run) is taken over
  db.prepare("UPDATE state SET value = ? WHERE key = 'poll_lock'").run(String(NOW.getTime() - 3_600_000));
  assert.equal((await runPoll({ db, source: src, callModel: modelReturning(calls), now: NOW })).busy, false);
  assert.equal(getState(db, "poll_lock"), null);
});

test("a changed UIDVALIDITY restarts from the beginning without duplicating messages", async () => {
  const db = setup();
  approveSender(db, "shop.example", "Shop", NOW);
  const mails = [mail(), mail()];
  const calls = { n: 0 };
  await runPoll({ db, source: source(mails, "1"), callModel: modelReturning(calls), now: NOW });
  const rebuilt = source(mails.map((m, i) => ({ ...m, uid: i + 1 })), "2");
  await runPoll({ db, source: rebuilt, callModel: modelReturning(calls), now: NOW });
  assert.deepEqual(rebuilt.asked, [mails[1].uid, 0]);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM messages").get() as any).n, 2);
  assert.equal(getState(db, "imap_uidvalidity"), "2");
});

test("older messages get their images filled in when seen again, and 'skipped' mail can be re-read", async () => {
  const { rereadSkipped } = await import("./process");
  const db = setup();
  approveSender(db, "shop.example", "Shop", NOW);
  const m = mail({ html: '<p>Big sale</p><a href="https://shop.example/x"><img src="https://cdn.shop.example/banner.jpg" alt="Jas Sum Kral"></a>' });
  const src = source([m]);

  // An older version stored the message without an image list and skipped it.
  db.prepare("INSERT INTO messages (message_id, uid, sender_domain, from_addr, subject, received_at, auth_ok, status, detail, text_body, links_json) VALUES (?,?,?,?,?,?,1,'skipped','no deals found','Big sale','[]')")
    .run(m.messageId, m.uid, m.fromDomain, m.fromAddr, m.subject, NOW.toISOString());

  assert.equal(rereadSkipped(db), 1);
  let seenImages: string[] | undefined;
  const model = async (_s: string, _u: string, images?: { n: number; url: string }[]) => {
    seenImages = images?.map((i) => i.url);
    return { deals: [{ title: "Jas Sum Kral", kind: "cigar", sale_price: 2.95, pack_size: 1 }] };
  };
  const r = await runPoll({ db, source: src, callModel: model, now: NOW });
  assert.ok(!r.busy);
  assert.deepEqual(seenImages, ["https://cdn.shop.example/banner.jpg"]);
  assert.equal(r.process.extracted, 1);
  assert.equal(searchDeals(db, { q: "jas sum kral", now: NOW }).length, 1);
});

test("cost guard: at most N model calls per poll; the rest wait for the next poll", async () => {
  const db = setup();
  approveSender(db, "shop.example", "Shop", NOW);
  const mails = [mail(), mail({ html: "<p>Cohiba Robusto $50 </p>" }), mail({ html: "<p>Padron Toro $15 </p>" })];
  const calls = { n: 0 };
  const src = source(mails);
  const r1 = await runPoll({ db, source: src, callModel: modelReturning(calls), maxModelCalls: 2, now: NOW });
  assert.ok(!r1.busy);
  assert.equal(calls.n, 2);
  assert.equal(r1.process.deferred, 1);
  const r2 = await runPoll({ db, source: src, callModel: modelReturning(calls), maxModelCalls: 2, now: NOW });
  assert.ok(!r2.busy);
  assert.equal(calls.n, 3);
  assert.equal(r2.process.deferred, 0);
});
