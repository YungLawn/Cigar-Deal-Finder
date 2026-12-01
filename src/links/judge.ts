import { coreTokens, stem, tokenize } from "../lib/text";
import type { PageResult } from "./fetch";
import { inspectPage } from "./inspect";

export type LinkStatus = "ok" | "mismatch" | "dead" | "blocked" | "unclear" | "unreachable";

export interface LinkVerdict {
  status: LinkStatus;
  /** One plain sentence about the result, shown on hover and in the review list. */
  note: string;
  /** The page's own title, for showing what the link actually opens. */
  pageTitle: string | null;
  finalUrl: string | null;
}

export interface DealForCheck {
  title: string;
  brand: string | null;
  line: string | null;
  kind: string;
  sale_price_cents: number | null;
  unit_price_cents: number | null;
}

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/**
 * Decides whether a link goes where the deal says, using only what the page itself says: its
 * title, heading, structured product data and the words in its address. No model is involved, so a
 * check costs nothing. A match is "ok"; a page that is clearly about something else is "mismatch";
 * anything that can't be confirmed is "unclear" rather than a guess. Campaign and store-wide offers
 * are only expected to open; a single named product is expected to open its own page.
 */
export function judgeLink(deal: DealForCheck, res: PageResult): LinkVerdict {
  const at = res.finalUrl.slice(0, 500);
  if (res.error) return { status: "unreachable", note: `Could not open the link (${res.error}).`, pageTitle: null, finalUrl: null };
  if (res.status === 404 || res.status === 410) return { status: "dead", note: `The link is broken (HTTP ${res.status}).`, pageTitle: null, finalUrl: at };
  if (res.status >= 500) return { status: "unreachable", note: `The store's server errored (HTTP ${res.status}).`, pageTitle: null, finalUrl: at };
  if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 400) {
    return { status: "blocked", note: `The store didn't let the checker in (HTTP ${res.status}), so this link couldn't be verified.`, pageTitle: null, finalUrl: at };
  }
  if (!/html|xml|text/i.test(res.contentType || "text/html")) {
    return { status: "unclear", note: `The link opens a ${res.contentType.split(";")[0] || "non-page"} file.`, pageTitle: null, finalUrl: at };
  }

  const facts = inspectPage(res.html, res.finalUrl);
  const pageTitle = facts.ogTitle || facts.title || facts.h1 || facts.names[0] || null;
  if (facts.botWall) return { status: "blocked", note: "The store showed a bot check, so this link couldn't be verified.", pageTitle: null, finalUrl: at };
  if (facts.notFound) return { status: "dead", note: "The link opens a “page not found” page.", pageTitle, finalUrl: at };

  const want = coreTokens(`${deal.title} ${deal.brand ?? ""} ${deal.line ?? ""}`);
  const haystack = new Set(tokenize(`${facts.title} ${facts.h1} ${facts.ogTitle} ${facts.names.join(" ")} ${facts.slug}`).map(stem));
  const hits = [...want].filter((t) => haystack.has(t)).length;
  const score = want.size ? hits / want.size : 0;
  const brandTokens = coreTokens(deal.brand ?? "");
  const brandFound = brandTokens.size === 0 || [...brandTokens].every((t) => haystack.has(t));
  const hasIdentity = haystack.size > 0;

  const priceNote = (() => {
    if (!facts.prices.length) return "";
    const targets = [deal.sale_price_cents, deal.unit_price_cents].filter((n): n is number => n !== null);
    if (targets.some((t) => facts.prices.some((p) => Math.abs(p - t) <= t * 0.15))) return "";
    return ` The page lists ${usd(Math.min(...facts.prices))}.`;
  })();

  const matches = score >= 0.5 && hits >= Math.min(2, want.size) && brandFound;
  if (matches) return { status: "ok", note: `Opens “${pageTitle ?? facts.slug}”, which matches.${priceNote}`, pageTitle, finalUrl: at };

  const strict = deal.sale_price_cents !== null && deal.kind !== "promo" && (brandTokens.size > 0 || want.size >= 2);
  if (strict && hasIdentity && score < 0.34) {
    return { status: "mismatch", note: `Opens “${pageTitle ?? facts.slug}”, which doesn't look like this deal.${priceNote}`, pageTitle, finalUrl: at };
  }
  return {
    status: "unclear",
    note: pageTitle ? `Opens “${pageTitle}”; couldn't confirm it matches${strict ? "" : " (a sale or campaign link)"}.${priceNote}` : "The page has no readable title, so it couldn't be confirmed.",
    pageTitle,
    finalUrl: at,
  };
}
