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
