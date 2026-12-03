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
}

const prettyDate = (d: string) =>
  new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * When a deal ends, as best we know. A date comes from the email itself (printed in text or in an
 * image). Without one, we only say when we last saw it advertised; we never invent an end date.
 */
export function describeEnd(d: EndFields, now: Date = new Date(), tz: string = appTimeZone(), staleAfterDays = 14, estimate: EndEstimate | null = null): EndInfo {
  const today = localDate(now, tz);
  const quoted = d.ends_text ? ` “${d.ends_text}”` : "";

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

  if (estimate && age <= staleAfterDays) {
    const left = dayDiff(today, estimate.date);
    const basis = estimate.cue || !estimate.stats
      ? `Estimate from “${estimate.cue}” in the email; it gave no end date`
      : `Estimate from ${estimate.stats.n} past ${estimate.stats.scope === "retailer" ? estimate.retailer : "retailer"} deals (typically ~${estimate.stats.days} day${estimate.stats.days === 1 ? "" : "s"}); the email gave no end date`;
    if (left < 0) return { label: "Probably over", detail: `${basis}. Last advertised ${prettyDate(lastSeen)}`, tone: "ended" };
    const label = left === 0 ? "Likely ends today" : left === 1 ? "Likely ends tomorrow" : `Likely ends ~${prettyDate(estimate.date)}`;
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
