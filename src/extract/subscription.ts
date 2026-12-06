/**
 * Subscriptions are not deals: a cigar club that ships "4 cigars per month", a monthly box you sign up
 * for, a membership or auto-ship plan. They are left out when an email is read, and removed once from
 * deals saved before this rule existed. A one-off product sold this month ("Sammy's Sampler of the
 * Month: December Selection") is still a deal, and so is a product that merely has "Club" in its name
 * ("Davidoff Club Cigarillos").
 */
const CLUB = /\b(?:cigars?|samplers?|tasting|monthly|month)\s+club\b/i;
const RECURRING = /\b(?:per|a|each|every)\s+month\b|\/\s?mo(?:nth)?\b|\bmonthly\s+(?:subscriptions?|plans?|memberships?|shipments?|deliver(?:y|ies)|box(?:es)?)\b/i;
const PLAN = /\bsubscri(?:be|ption)s?\b|\bmemberships?\b|\bauto-?ship|\bauto-?renew/i;

export function isSubscription(title: string, conditions?: string | null): boolean {
  const text = `${title} ${conditions ?? ""}`;
  return CLUB.test(text) || RECURRING.test(text) || PLAN.test(text);
}

/**
 * Sign-up and standing offers are not deals for the people using the app: welcome and first-order
 * codes sent to the deals inbox when it subscribed (often single-use, tied to that inbox), subscriber
 * and birthday offers, and permanent programs such as a military and first-responder discount. They
 * never really end, so they also can't be given an end date. A title that says so is enough; the
 * conditions only count for an offer with no product price, so a cigar on sale whose fine print
 * mentions new customers stays a deal.
 */
const SIGNUP =
  /\b(?:welcome\s+(?:offer|code|discount|gift|deal|coupon)s?|first\s+(?:order|purchase)|first[- ]time\s+(?:customer|buyer|order|shopper)s?|new\s+(?:customer|subscriber|member)s?|subscriber\s+(?:offer|discount|deal|exclusive)s?|for\s+signing\s+up|sign[- ]?up\s+(?:offer|discount|bonus|code)s?|military\s+(?:and|&|\/)\s+first\s+responders?|military\s+discount|first\s+responders?\s+discount|birthday\s+(?:offer|discount|gift|code)s?)\b/i;

export function isSignupOffer(title: string, conditions?: string | null, hasPrice = false, code?: string | null): boolean {
  if (SIGNUP.test(title)) return true;
  if ([code, title, conditions].some((t) => t && hasPersonalCode(t))) return true;
  return !hasPrice && !!conditions && SIGNUP.test(conditions);
}

/**
 * A one-time code made for the inbox that signed up ("M2SM-VSB4-IM5W", "LTWSEPU-A5HW-MHFD-KM7W-3CT2"):
 * three or more dash-separated groups, at least two of them mixing letters and digits. Shared codes
 * ("SHIP5", "WELCOME10", "CYBER-MON-DAY", "BF-2026") don't look like that.
 */
export function hasPersonalCode(text: string): boolean {
  for (const m of text.matchAll(/\b[A-Za-z0-9]{3,}(?:-[A-Za-z0-9]{3,}){2,}\b/g)) {
    const groups = m[0].split("-");
    if (groups.filter((g) => /[A-Za-z]/.test(g) && /\d/.test(g)).length >= 2) return true;
  }
  return false;
}

/** "Starting at $11.99", "as low as", "from $": the price is the cheapest item of a wider sale. */
export const FROM_PRICE = /\b(?:starting\s+(?:at|under|from)|as\s+low\s+as|prices?\s+start(?:ing)?|from\s+\$)/i;

/**
 * Whether a pack size can be trusted to turn the price into a price per cigar. Not for coupons,
 * shipping offers and accessories; not when the "pack" is a box, bundle, mazo or assortment of unknown
 * size (counted as 1); and not for an unbranded "starting at" price, which is the cheapest item of a
 * wider sale rather than one product.
 */
export function perCigarPriceReliable(d: { title: string; kind: string; packLabel?: string | null; packSize?: number | null; conditions?: string | null; brand?: string | null }): boolean {
  if (d.kind === "promo" || d.kind === "accessory") return false;
  if (/\bshipping\b/i.test(d.title) && d.kind !== "cigar" && d.kind !== "sampler") return false;
  const text = `${d.title} ${d.conditions ?? ""} ${d.packLabel ?? ""}`;
  const perStick = !!d.packLabel && /\b(each|single|stick|cigar|per)\b/i.test(d.packLabel);
  if (d.packSize === 1 && d.packLabel && !perStick) return false;
  // "Starting at $2.79 per stick" is still a price per stick (the cheapest one); "starting at $14.99 on
  // select packs, bundles and boxes" is not, even when it was labelled "each".
  if (!d.brand && FROM_PRICE.test(text)) {
    const saysPerStick = /\bper\s+(stick|cigar)\b|\/\s?stick\b/i.test(text);
    const mixedSale = /\b(packs|bundles|boxes|samplers|assortments)\b/i.test(text);
    if (!saysPerStick && (!perStick || mixedSale)) return false;
  }
  return true;
}
