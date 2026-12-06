import type { DatabaseSync } from "node:sqlite";
import { addDays, dayDiff, localDate, appTimeZone } from "../lib/dates";
import { MAILS_SINCE_SQL, STALE_AFTER_DAYS } from "./store";
import { DROPPED_AFTER_MAILS, DROPPED_MIN_MAILS } from "../lib/ends";

/** How long a retailer's deals typically run, learned from the deals we have seen. */
export interface RunStats {
  /** Typical (median) length in days, from the first email to the end. */
  days: number;
  /** The middle half of past runs: a quarter were shorter than `low`, a quarter longer than `high`. */
  low: number;
  high: number;
  /** Number of past deals this is based on. */
  n: number;
  /** "stated": deals whose emails gave an end date. "history": also deals that simply stopped appearing. */
  basis: "stated" | "history";
  scope: "retailer" | "all";
}

export interface EndStats {
  byRetailer: Map<string, RunStats>;
  overall: RunStats | null;
  /** For display: what each retailer's numbers are based on. */
  rows: { retailer: string; stated: number; stopped: number; days: number | null }[];
}

export const MIN_STATED = 3;
export const MIN_TOTAL = 5;
const MAX_DAYS = 60;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/** Nearest-rank quartiles: small samples give real past run lengths, never in-between values. */
const spread = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return { low: s[Math.floor((s.length - 1) * 0.25)], high: s[Math.ceil((s.length - 1) * 0.75)] };
};

function summarize(stated: number[], stopped: number[], scope: RunStats["scope"]): RunStats | null {
  if (stated.length >= MIN_STATED) return { days: median(stated), ...spread(stated), n: stated.length, basis: "stated", scope };
  const all = [...stated, ...stopped];
  if (all.length >= MIN_TOTAL) return { days: median(all), ...spread(all), n: all.length, basis: "history", scope };
  return null;
}

/**
 * Learn typical run lengths. Two kinds of evidence, both from deals we already stored:
 *  - stated: the email gave an end date, so length = end date - first day we saw it.
 *  - stopped: no end date was given, and the deal hasn't been advertised for 14+ days or has dropped
 *    out of the shop's last few emails, so length = first to last day advertised (a floor: it ended no
 *    earlier than that).
 * Estimates improve on their own as more mail arrives; nothing is sent to or trained on any model.
 */
const statsCache = new WeakMap<DatabaseSync, { key: string; stats: EndStats }>();

/** Recomputed only when deals were added or touched (or the day changes); most page loads reuse it. */
export function loadEndStats(db: DatabaseSync, now: Date = new Date(), tz: string = appTimeZone()): EndStats {
  const v = db.prepare("SELECT COUNT(*) AS n, MAX(id) AS id, MAX(last_seen_at) AS seen, COUNT(expires_at) AS nx, TOTAL(julianday(expires_at)) AS sx, (SELECT COUNT(*) FROM messages WHERE status = 'extracted') AS mails FROM deals").get() as { n: number; id: number | null; seen: string | null; nx: number; sx: number; mails: number };
  // nx/sx change when an end date is added or edited on an existing deal, which touches none of the other columns.
  // mails: a new email can show that a deal has dropped out of a shop's list.
  const key = `${tz}|${localDate(now, tz)}|${v.n}|${v.id}|${v.seen}|${v.nx}|${v.sx}|${v.mails}`;
  const hit = statsCache.get(db);
  if (hit?.key === key) return hit.stats;
  const stats = computeEndStats(db, now, tz);
  statsCache.set(db, { key, stats });
  return stats;
}

function computeEndStats(db: DatabaseSync, now: Date, tz: string): EndStats {
  const staleIso = new Date(now.getTime() - STALE_AFTER_DAYS * 86_400_000).toISOString();
  // Only deals with a stated end, or ones that have stopped appearing, say anything about run length.
  const rows = db
    .prepare(
      `SELECT retailer, first_seen_at, last_seen_at, expires_at, mail_count, ${MAILS_SINCE_SQL} AS mails_since FROM deals
       WHERE expires_at IS NOT NULL OR last_seen_at < ? OR mail_count >= ?`,
    )
    .all(staleIso, DROPPED_MIN_MAILS) as unknown as {
    retailer: string;
    first_seen_at: string;
    last_seen_at: string;
    expires_at: string | null;
    mail_count: number;
    mails_since: number;
  }[];
  const staleBefore = now.getTime() - STALE_AFTER_DAYS * 86_400_000;

  const stated = new Map<string, number[]>();
  const stopped = new Map<string, number[]>();
  const push = (m: Map<string, number[]>, k: string, v: number) => m.set(k, [...(m.get(k) ?? []), v]);

  for (const r of rows) {
    const first = localDate(new Date(r.first_seen_at), tz);
    if (r.expires_at) {
      const d = dayDiff(first, r.expires_at);
      if (d >= 0 && d <= MAX_DAYS) push(stated, r.retailer, d);
    } else if (Date.parse(r.last_seen_at) < staleBefore || (r.mail_count >= DROPPED_MIN_MAILS && r.mails_since >= DROPPED_AFTER_MAILS)) {
      // Stopped: not advertised for STALE_AFTER_DAYS, or dropped out of a shop's running list of deals
      // (a much tighter reading: it ended between its last email and the next few).
      const d = dayDiff(first, localDate(new Date(r.last_seen_at), tz));
      if (d >= 0 && d <= MAX_DAYS) push(stopped, r.retailer, d);
    }
  }

  const retailers = new Set([...stated.keys(), ...stopped.keys()]);
  const byRetailer = new Map<string, RunStats>();
  const out: EndStats["rows"] = [];
  for (const r of retailers) {
    const s = summarize(stated.get(r) ?? [], stopped.get(r) ?? [], "retailer");
    if (s) byRetailer.set(r, s);
    out.push({ retailer: r, stated: stated.get(r)?.length ?? 0, stopped: stopped.get(r)?.length ?? 0, days: s?.days ?? null });
  }
  const overall = summarize([...stated.values()].flat(), [...stopped.values()].flat(), "all");
  return { byRetailer, overall, rows: out.sort((a, b) => a.retailer.localeCompare(b.retailer)) };
}

export interface AccuracyRow {
  retailer: string;
  /** Deals with a known end date that were checked. */
  checked: number;
  /** How many ended inside the window the other deals would have given. */
  inWindow: number;
  /** Median distance, in days, between the typical-run guess and the real end. */
  typicalMiss: number;
  /** Guesses that were too early (said over while it ran) and too late. */
  early: number;
  late: number;
}

/**
 * How good the estimates are, measured on deals whose end date is known (stated in the email or set by
 * an admin): each one is estimated from the retailer's other known deals only, as if its own end date
 * had been missing, and compared with what really happened.
 */
export function estimateAccuracy(db: DatabaseSync, tz: string = appTimeZone()): AccuracyRow[] {
  // Scored only on end dates an admin set from the shop's page: those are deals whose email gave no
  // end date, which is exactly when an estimate is shown. Shops that state their end dates in every
  // email never need an estimate, so scoring them says nothing about what people see.
  const rows = db.prepare("SELECT retailer, first_seen_at, expires_at, end_set_at FROM deals WHERE expires_at IS NOT NULL").all() as unknown as {
    retailer: string;
    first_seen_at: string;
    expires_at: string;
    end_set_at: string | null;
  }[];
  const runs = new Map<string, { days: number; fromPage: boolean }[]>();
  for (const r of rows) {
    const d = dayDiff(localDate(new Date(r.first_seen_at), tz), r.expires_at);
    if (d >= 0 && d <= MAX_DAYS) runs.set(r.retailer, [...(runs.get(r.retailer) ?? []), { days: d, fromPage: r.end_set_at !== null }]);
  }
  const out: AccuracyRow[] = [];
  for (const [retailer, xs] of runs) {
    let checked = 0, inWindow = 0, early = 0, late = 0;
    const misses: number[] = [];
    xs.forEach((x, i) => {
      if (!x.fromPage) return;
      // Estimated from the shop's other known deals, as if this one's date were missing.
      const others = xs.filter((_, j) => j !== i).map((o) => o.days);
      const s = summarize(others, [], "retailer");
      if (!s || s.basis !== "stated") return;
      checked++;
      if (x.days >= Math.min(s.low, s.days) && x.days <= Math.max(s.high, s.days)) inWindow++;
      misses.push(Math.abs(s.days - x.days));
      if (s.days < x.days) early++;
      else if (s.days > x.days) late++;
    });
    if (checked > 0) out.push({ retailer, checked, inWindow, typicalMiss: median(misses), early, late });
  }
  return out.sort((a, b) => a.retailer.localeCompare(b.retailer));
}

export interface EndEstimate {
  /** YYYY-MM-DD: the most likely last day. */
  date: string;
  /** YYYY-MM-DD: the likely window, from the retailer's middle half of past runs. Equal to `date` for wording-based estimates. */
  earliest: string;
  latest: string;
  /** What the retailer's past deals say; null when the estimate rests on the email's own wording alone. */
  stats: RunStats | null;
  retailer: string;
  /** The phrase in the email that set the date ("24 hour sale", "Cyber Monday"); it beats the retailer's average. */
  cue?: string;
}

/**
 * A sale that states its own length says so in its wording: "24 hour sale", "today only", "flash sale".
 * When an email gave no end date but used words like these, they are a better guide than the retailer's
 * average run. Returns the last day those words imply, or null if there are none. Only explicit lengths
 * count: a holiday name ("Cyber Monday clearance") or "weekend" says what the sale is called, not when it
 * stops, and retailers routinely extend those. Shipping wording ("ships within 24 hours") doesn't count either.
 */
export function cueEnd(
  d: { first_seen_at: string; last_seen_at?: string; title?: string; conditions?: string | null; ends_text?: string | null },
  tz: string = appTimeZone(),
): { date: string; phrase: string } | null {
  const text = `${d.title ?? ""} ${d.conditions ?? ""} ${d.ends_text ?? ""}`;
  if (!text.trim()) return null;
  const first = localDate(new Date(d.first_seen_at), tz);
  // "Last call" is said in a later email about a deal already running, so it counts from that email.
  const latest = d.last_seen_at ? localDate(new Date(d.last_seen_at), tz) : first;

  const hours = /\b(24|48|72)[- ]?hours?[- ]?(sale|flash|only|deal|event|blowout|special)\b/i.exec(text) ?? /\b(?:for|next|only)\s+(?:the\s+next\s+)?(24|48|72)\s+hours\b/i.exec(text);
  if (hours) return { date: addDays(first, Number(hours[1]) / 24), phrase: hours[0].trim() };
  const today = /\b(today only|one[- ]day (?:only|sale)|1[- ]day (?:only|sale)|ends tonight)\b/i.exec(text);
  if (today) return { date: first, phrase: today[0] };
  const flash = /\bflash sale\b/i.exec(text);
  if (flash) return { date: addDays(first, 1), phrase: flash[0] };
  const lastDay = /\b(last day|final day|ends today|today is the last day)\b/i.exec(text);
  if (lastDay) return { date: latest, phrase: lastDay[0] };
  const soon = /\b(last call|last chance|final hours|(?:only\s+)?(?:about\s+)?(?:a|one|1)\s+day\s+left|ends tomorrow|closes tomorrow(?:\s+morning)?)\b/i.exec(text);
  if (soon) return { date: addDays(latest, 1), phrase: soon[0] };
  const month = monthlyEnd(text, first);
  if (month) return month;
  return null;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * A monthly offer ("Sampler of the Month", "monthly special", "this month only", "all month") runs to the
 * end of its month. A month named alongside it ("December Selection 2026") says which month; otherwise
 * it's the month the deal was first seen. A named month is only used when it is that month or the next
 * (a sampler announced on Nov 28 for December), so a stray month name can't push the date far out.
 */
function monthlyEnd(text: string, first: string): { date: string; phrase: string } | null {
  const m = /\b(?:(?:sampler|cigar|deal|special|box|pick|selection|club|stick)s?\s+of\s+the\s+month|monthly\s+(?:sampler|deal|special|selection|pick|box)s?|this\s+month\s+only|all\s+month(?:\s+long)?)\b/i.exec(text);
  if (!m) return null;
  const firstMonth = first.slice(0, 7);
  const next = (ym: string) => {
    const [y, mo] = ym.split("-").map(Number);
    return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
  };
  let ym = firstMonth;
  // Capitalised month names only, so "you may like" isn't May.
  const named = new RegExp(`\\b(${MONTHS.join("|")})\\b(?:[^.\\n]{0,20}?\\b(20\\d\\d)\\b)?`).exec(text);
  if (named) {
    const mo = String(MONTHS.indexOf(named[1]) + 1).padStart(2, "0");
    const y = Number(named[2] ?? first.slice(0, 4));
    let cand = `${y}-${mo}`;
    if (!named[2] && cand < firstMonth) cand = `${y + 1}-${mo}`;
    if (cand === firstMonth || cand === next(firstMonth)) ym = cand;
  }
  const [y, mo] = ym.split("-").map(Number);
  return { date: new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10), phrase: m[0] };
}

/** Best guess at the last day of a deal whose email gave no end date; null until there's enough history. */
export function estimateEnd(
  d: { retailer: string; first_seen_at: string; last_seen_at: string; expires_at: string | null; title?: string; conditions?: string | null; ends_text?: string | null },
  stats: EndStats,
  tz: string = appTimeZone(),
): EndEstimate | null {
  if (d.expires_at) return null;
  // Only the shop's own history. Other shops' deals (mostly from shops that state their end dates)
  // say little about a shop that never does, so such a shop gets no number until it has its own.
  const s = stats.byRetailer.get(d.retailer) ?? null;
  const lastSeen = localDate(new Date(d.last_seen_at), tz);
  // The email's own wording about a short sale beats the retailer's average.
  const cue = cueEnd(d, tz);
  if (cue) {
    const date = cue.date > lastSeen ? cue.date : lastSeen;
    return { date, earliest: date, latest: date, stats: s, retailer: d.retailer, cue: cue.phrase };
  }
  if (!s) return null;
  const first = localDate(new Date(d.first_seen_at), tz);
  // It was still being advertised on lastSeen, so it can't have ended earlier than that.
  const notBefore = (days: number) => {
    const x = addDays(first, days);
    return x > lastSeen ? x : lastSeen;
  };
  return { date: notBefore(s.days), earliest: notBefore(Math.min(s.low, s.days)), latest: notBefore(Math.max(s.high, s.days)), stats: s, retailer: d.retailer };
}
