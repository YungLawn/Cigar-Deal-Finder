import * as cheerio from "cheerio";

export interface PageFacts {
  title: string;
  h1: string;
  ogTitle: string;
  /** Product names from the page's structured data. */
  names: string[];
  /** Prices from the page's structured data, in cents. */
  prices: number[];
  /** The readable words of the address, e.g. "factory smokes robusto sweet". */
  slug: string;
  botWall: boolean;
  notFound: boolean;
}

const BOT_WALL = /just a moment|attention required|access denied|captcha|are you (a )?(robot|human)|verify you are (a )?human|unusual traffic|request blocked|pardon our interruption/i;
const NOT_FOUND = /page not found|404|no longer (available|exists)|does(n't| not) exist|can(')?t be found|not be found|oops!? .*wrong/i;

const clean = (s: string | undefined, max = 200) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

function walk(node: unknown, out: { names: string[]; prices: number[] }, depth = 0): void {
  if (!node || typeof node !== "object" || depth > 6) return;
  if (Array.isArray(node)) return void node.slice(0, 50).forEach((n) => walk(n, out, depth + 1));
  const o = node as Record<string, unknown>;
  const type = ([] as unknown[]).concat(o["@type"] ?? []).map(String);
  if (type.includes("Product") && typeof o.name === "string") out.names.push(clean(o.name));
  if (type.some((t) => t === "Offer" || t === "AggregateOffer")) {
    for (const k of ["price", "lowPrice"]) {
      const n = Number(o[k]);
      if (Number.isFinite(n) && n > 0 && n < 100_000) out.prices.push(Math.round(n * 100));
    }
  }
  for (const v of Object.values(o)) walk(v, out, depth + 1);
}

export function inspectPage(html: string, finalUrl: string): PageFacts {
  const $ = cheerio.load(html.slice(0, 400_000));
  const names: string[] = [];
  const prices: number[] = [];
  $('script[type="application/ld+json"]').slice(0, 10).each((_, el) => {
    try {
      const out = { names, prices };
      walk(JSON.parse($(el).text()), out);
    } catch {
      /* ignore malformed structured data */
    }
  });
  const title = clean($("title").first().text());
  const h1 = clean($("h1").first().text());
  let slug = "";
  try {
    slug = new URL(finalUrl).pathname
      .replace(/\.(html?|php|aspx?)$/i, "")
      .split("/")
      .filter((seg) => !/^\d+$/.test(seg))
      .join(" ")
      .replace(/[^a-zA-Z0-9]+/g, " ")
      .trim()
      .toLowerCase();
  } catch {
    /* no slug */
  }
  const head = `${title} ${h1}`;
  return {
    title,
    h1,
    ogTitle: clean($('meta[property="og:title"]').attr("content")),
    names: names.slice(0, 10),
    prices: prices.slice(0, 20),
    slug,
    botWall: BOT_WALL.test(title) || (html.length < 6000 && BOT_WALL.test($.root().text())),
    notFound: NOT_FOUND.test(title) || (h1.length > 0 && NOT_FOUND.test(h1) && head.length < 200),
  };
}
