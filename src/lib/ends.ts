import { dayDiff, localDate, appTimeZone } from "./dates";
import type { EndEstimate } from "../deals/estimate";

export interface EndInfo {
  /** Short headline, e.g. "Ends tomorrow". */
  label: string;
  /** Extra context, e.g. the date or how recently we saw the deal. */
  detail: string;
  tone: "ended" | "urgent" | "soon" | "ok" | "estimate" | "unknown";
}

interface EndFields {
  expires_at: string | null;
  ends_text: string | null;
  first_seen_at: string;
  last_seen_at: string;
  mail_count: number;
  ended_on?: string | null;
  end_set_at?: string | null;
  mails_since?: number;
}

/** A deal seen in at least this many emails is one the shop keeps listing while it runs... */
export const DROPPED_MIN_MAILS = 3;
/** ...so missing from this many of the shop's later emails means it has most likely ended. */
export const DROPPED_AFTER_MAILS = 4;

const prettyDate = (d: string) =>
  new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));

const shortDate = (d: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
/** "Dec 4–7", or "Nov 30–Dec 3" across a month. */
const shortRange = (a: string, b: string) => (a.slice(0, 7) === b.slice(0, 7) ? `${shortDate(a)}–${Number(b.slice(8))}` : `${shortDate(a)}–${shortDate(b)}`);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * When a deal ends, as best we know. A date comes from the email itself (printed in text or in an
 * image). Without one, we only say when we last saw it advertised; we never invent an end date.
 */
export function describeEnd(d: EndFields, now: Date = new Date(), tz: string = appTimeZone(), staleAfterDays = 14, estimate: EndEstimate | null = null): EndInfo {
  const today = localDate(now, tz);
  // An end date an admin read off the shop's page is labelled as such, not with the email's wording.
  const quoted = d.end_set_at ? " · from the shop's page" : d.ends_text ? ` “${d.ends_text}”` : "";

  // An admin marked it over (its sale page was gone) before any stated end date passed.
  if (d.ended_on && !(d.expires_at && d.expires_at < d.ended_on)) {
    return { label: "Ended", detail: `Marked over ${prettyDate(d.ended_on)}; the exact end date is unknown`, tone: "ended" };
  }

  if (d.expires_at) {
    const left = dayDiff(today, d.expires_at);
    const date = prettyDate(d.expires_at);
    if (left < 0) return { label: `Ended ${plural(-left, "day")} ago`, detail: `${date}${quoted}`, tone: "ended" };
    if (left === 0) return { label: "Ends today", detail: `${date}${quoted}`, tone: "urgent" };
    if (left === 1) return { label: "Ends tomorrow", detail: `${date}${quoted}`, tone: "urgent" };
    return { label: `Ends in ${left} days`, detail: `${date}${quoted}`, tone: left <= 3 ? "soon" : "ok" };
  }

  const lastSeen = localDate(new Date(d.last_seen_at), tz);
  const age = dayDiff(lastSeen, today);

  // It was a regular in this shop's emails and has dropped out of the latest ones.
  if (d.mail_count >= DROPPED_MIN_MAILS && (d.mails_since ?? 0) >= DROPPED_AFTER_MAILS) {
    return { label: "Probably over", detail: `Was in ${d.mail_count} emails, but not in this shop's last ${d.mails_since}; last advertised ${prettyDate(lastSeen)}`, tone: "ended" };
  }

  if (estimate && age <= staleAfterDays) {
    const s = estimate.stats;
    const runs = s && s.low !== s.high ? `most ran ${s.low}–${s.high} days, typically ~${s.days}` : `typically ~${s?.days} day${s?.days === 1 ? "" : "s"}`;
    const basis = estimate.cue || !s
      ? `Estimate from “${estimate.cue}” in the email; it gave no end date`
      : `Estimate from ${s.n} past ${s.scope === "retailer" ? estimate.retailer : "retailer"} deals (${runs}); the email gave no end date`;
    // Past the latest likely day: over. Otherwise a single day when the window is one day, or the window.
    if (dayDiff(today, estimate.latest) < 0) return { label: "Probably over", detail: `${basis}. Last advertised ${prettyDate(lastSeen)}`, tone: "ended" };
    const single = (day: string) => {
      const left = dayDiff(today, day);
      return left <= 0 ? "Likely ends today" : left === 1 ? "Likely ends tomorrow" : `Likely ends ~${prettyDate(day)}`;
    };
    let label: string;
    if (estimate.earliest === estimate.latest) label = single(estimate.latest);
    else if (dayDiff(today, estimate.earliest) <= 0) label = estimate.latest === today ? "Likely ends today" : `Could end any day, likely by ${shortDate(estimate.latest)}`;
    else label = `Likely ends ${shortRange(estimate.earliest, estimate.latest)}`;
    return { label, detail: basis, tone: "estimate" };
  }
  const seen = d.mail_count > 1 ? `in ${d.mail_count} emails, most recently` : "in an email";
  if (age > staleAfterDays) {
    return { label: "Probably over", detail: `No end date stated; last advertised ${prettyDate(lastSeen)}`, tone: "ended" };
  }
  return {
    label: "End date not stated",
    detail: `${quoted ? quoted.trim() + " · " : ""}advertised ${seen} ${age === 0 ? "today" : age === 1 ? "yesterday" : `${age} days ago`}`,
    tone: "unknown",
  };
}
