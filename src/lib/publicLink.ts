/**
 * Links shown to people are never the raw links from the emails. Newsletter links usually carry a
 * tracking code that identifies the subscriber (the inbox that received the email), so showing them
 * as they arrived would hand that code to anyone who can read the page.
 *
 * What is shown instead:
 *  1. Where the link actually leads. The link checker follows the email link's redirects once, on
 *     the server, and remembers the destination; that address no longer contains the newsletter
 *     tracker's wrapper.
 *  2. With campaign, tracking and personal-looking parameters removed.
 * The stored email link is left untouched (the link checker still needs it).
 */

/** Parameter names that only track clicks or identify a recipient. Matched on the lower-cased name. */
const TRACKING_NAMES = new Set([
  "fbclid", "gclid", "gclsrc", "dclid", "msclkid", "yclid", "twclid", "ttclid", "igshid", "wbraid", "gbraid",
  "mc_cid", "mc_eid", "mkt_tok", "_hsenc", "_hsmi", "hsctatracking", "_kx", "_ke", "trk", "trkid", "trkcampaign",
  "rtid", "sid", "s_cid", "s_kwcid", "oly_enc_id", "oly_anon_id", "vero_id", "vero_conv", "cmpid", "cid", "eid", "rid", "uid", "userid", "user_id",
  "email", "e", "em", "emailid", "email_id", "email_address", "recipient", "recipient_id", "subscriber", "subscriber_id", "subid", "contact", "contact_id", "contactid",
  "customer_id", "customerid", "member_id", "token", "sig", "signature", "hash",
]);
/** Name prefixes of the same kind (utm_source, sp_*, klaviyo*, ...). */
const TRACKING_PREFIXES = ["utm_", "mc_", "sp_", "ss_", "oly_", "vero_", "_hs", "klaviyo", "ga_", "pk_", "cm_", "elq", "mtm_", "piwik_", "sc_", "wt."];
/** Names that say what the value is (trk_contact, track_id, click-id, subscriber, ...), wherever the word sits. */
const TRACKING_WORD = /(^|[_.-])(trk|track|tracking|clickid|click|contact|subscriber|recipient|msg|sid|uid|uuid|cid|eid|email)([_.-]|$)/i;
/** A long code made only of letters and digits (not words joined by hyphens) is opaque, not a shop option. */
const OPAQUE = /^(?=.*[0-9])(?=.*[A-Za-z])[A-Za-z0-9]{20,}$|^[A-Za-z0-9_%-]{40,}$/;

function isTracking(name: string, value: string): boolean {
  const n = name.toLowerCase();
  if (TRACKING_NAMES.has(n)) return true;
  if (TRACKING_PREFIXES.some((p) => n.startsWith(p)) || TRACKING_WORD.test(n)) return true;
  if (value.includes("@") || /%40/.test(value)) return true; // an email address
  return OPAQUE.test(value);
}

/**
 * The address with tracking removed, or null when it isn't an ordinary web link. Credentials in the
 * address and the "#fragment" are dropped; every other parameter (a coupon, a product option) stays.
 */
export function cleanUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  u.username = "";
  u.password = "";
  u.hash = "";
  for (const name of [...new Set(u.searchParams.keys())]) {
    if (u.searchParams.getAll(name).some((v) => isTracking(name, v))) u.searchParams.delete(name);
  }
  return u.toString();
}

export interface LinkSource {
  url: string | null;
  link_status?: string | null;
  link_final_url?: string | null;
  /** The email link that the check was run on. When a later email gives the deal a different link, the old result is stale. */
  link_url?: string | null;
}

/**
 * The address to show for a deal. The checked destination is used when there is one. Until then
 * the email link would have to be shown as it is, so visitors who aren't signed in get no link yet
 * (the check runs soon after a deal arrives) and signed-in people get it with tracking removed.
 */
export function publicLink(d: LinkSource, signedIn: boolean): string | null {
  // A deal seen again in a newer email keeps its old check result until the next check; that result
  // describes the earlier link (often a sale that has since ended), so it isn't shown for the new one.
  const current = d.link_url === undefined || d.link_url === d.url;
  const dest = current && d.link_status && d.link_status !== "unreachable" ? cleanUrl(d.link_final_url) : null;
  if (dest) return dest;
  return signedIn ? cleanUrl(d.url) : null;
}
