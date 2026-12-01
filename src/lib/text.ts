const STOPWORDS = new Set(["cigar", "cigars", "the"]);

/**
 * Lowercase word tokens. Sizes are normalized so `5" x 54`, `5 x 54` and `5x54` all
 * become "5x54", and "5.5" keeps its dot. "cigar(s)" and "the" are dropped.
 */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[“”"'’]/g, "")
    .replace(/(\d)\s*[x×]\s*(\d)/g, "$1x$2")
    .replace(/[^a-z0-9.]+/g, " ")
    .split(" ")
    .map((t) => t.replace(/^\.+|\.+$/g, ""))
    .filter((t) => t && !STOPWORDS.has(t));
}

/** True when every query token appears in the haystack. An empty query matches everything. */
export function matchesAll(queryTokens: string[], haystack: string): boolean {
  const have = new Set(tokenize(haystack));
  return queryTokens.every((t) => have.has(t));
}

/** Strips a plural "s" so "packs" and "pack" compare equal. */
export const stem = (t: string) => (t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t);

/** Words that say what kind of thing it is, not which thing; ignored when comparing titles. */
const GENERIC = new Set(["cigar", "deal", "sale", "special", "offer", "save", "off", "pack", "box", "sampler", "each", "only", "free", "shipping", "new", "best", "the", "and", "for", "with", "of", "a", "up", "to"]);

/** The distinctive words of a title: stemmed, without generic words or "up to 82% off" phrasing. */
export function coreTokens(title: string): Set<string> {
  const plain = title.replace(/\b(up to\s*)?\d+(\.\d+)?\s*%(\s*off)?/gi, " ");
  return new Set(tokenize(plain).map(stem).filter((t) => !GENERIC.has(t)));
}
