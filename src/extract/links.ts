import { coreTokens, stem, tokenize } from "../lib/text";

export interface LinkQuery {
  /** The cleaned email text, with [Ln] link markers and [IMGn] image markers. */
  text: string;
  links: string[];
  title: string;
  /** The image the deal was read from, when known. */
  imageIndex?: number;
}

const MARKERS = /\[(?:L|IMG)\d+\]/g;
const firstLink = (s: string): number | undefined => {
  const m = /\[L(\d+)\]/.exec(s);
  return m ? Number(m[1]) : undefined;
};

/**
 * Finds the link an email attaches to a deal when the model didn't name one. Never invents a
 * URL: it only picks one of the email's own numbered links, by reading the email the way a person
 * would. First choice is the line that mentions the product (or the button just below it); next is
 * the link on the same line as the image the deal was read from.
 */
export function inferLink(q: LinkQuery): string | undefined {
  const lines = q.text.split("\n");
  const pick = (n: number | undefined) => (n !== undefined && n >= 1 && n <= q.links.length ? q.links[n - 1] : undefined);
  /** The first link on line i, else on one of the next few non-empty lines (a "SHOP NOW" button). */
  const linkNear = (i: number, reach: number): number | undefined => {
    const own = firstLink(lines[i]);
    if (own !== undefined) return own;
    let seen = 0;
    for (let j = i + 1; j < lines.length && seen < reach; j++) {
      if (!lines[j].trim()) continue;
      seen++;
      const n = firstLink(lines[j]);
      if (n !== undefined) return n;
    }
    return undefined;
  };

  const want = coreTokens(q.title);
  if (want.size > 0) {
    let best = -1;
    let bestScore = 0;
    lines.forEach((line, i) => {
      const have = new Set(tokenize(line.replace(MARKERS, " ")).map(stem));
      const hits = [...want].filter((t) => have.has(t)).length;
      const score = hits / want.size;
      if (hits >= Math.min(2, want.size) && score >= 0.5 && score > bestScore) (best = i), (bestScore = score);
    });
    if (best >= 0) {
      const url = pick(linkNear(best, 3));
      if (url) return url;
    }
  }

  if (q.imageIndex !== undefined) {
    const i = lines.findIndex((l) => l.includes(`[IMG${q.imageIndex}]`));
    if (i >= 0) return pick(linkNear(i, 2));
  }
  return undefined;
}
