import * as cheerio from "cheerio";
import { createHash } from "node:crypto";

export interface CleanedMail {
  /** Readable text with link markers like "[L3]" next to each link. */
  text: string;
  /** links[0] is [L1], links[1] is [L2], ... Only http(s) links. */
  links: string[];
  /**
   * Content images worth showing to a vision model, in document order. Many retailers put
   * their prices only inside banner images, so the text alone can contain no deals.
   * images[0] is [IMG1] in the text. Only http(s); logos, icons and tiny images are left out.
   */
  images: string[];
}

/**
 * Pictures a retailer's system draws per recipient and per request ("recommended for you" grids).
 * Their content changes from one fetch to the next, while the links beside them stay fixed, so what
 * a model sees in them never reliably matches the link next to it. They are not read.
 */
const PERSONALIZED_ALT = /recommended for you|you may also like|picked for you|just for you|based on your (browsing|history)/i;
const PERSONALIZED_SRC = /recs\.listrakbi\.com|\/composer\/image\//i;
export const isPersonalizedImage = (src: string, alt = "") => PERSONALIZED_SRC.test(src) || PERSONALIZED_ALT.test(alt);

export const MAX_TEXT_CHARS = 30_000;
export const MAX_IMAGES = 8;
/**
 * Bump when cleaning changes in a way that can surface deals the old version missed. The poller
 * then re-reads stored messages once (from the mailbox) and extracts them again.
 */
export const CLEAN_VERSION = 2;

const DECORATIVE_ALT = /logo|icon|facebook|instagram|twitter|youtube|tiktok|pinterest|linkedin|spacer|pixel|\bsms\b|membership|join (the|our) club|sign[- ]?up|download (our|the) app|app store|google play|text \w+ to \d{4,}/i;
const DECORATIVE_SRC = /spacer|pixel|beacon|\/open\b|track(ing)?\.gif/i;
const dimension = (v: string | undefined) => {
  const n = parseInt(v ?? "", 10);
  return Number.isFinite(n) ? n : null;
};

// Links that are never deals. Their label is kept in the text but they get no marker.
const SKIP_LINK = /unsubscribe|opt[- ]?out|manage (your )?(email|subscription|preferences)|email preferences|view (this )?(email )?in (your )?browser|privacy policy|terms (of|&)/i;

/**
 * Preheader tricks and other invisible text. `font-size:0` alone is NOT a sign of hidden content:
 * many templates (MJML among them) put it on the wrapper around their columns, so it only counts
 * on an element with no child elements. Treating wrappers as hidden once erased a whole product grid.
 */
function isHidden(style: string, childElements: number): boolean {
  const s = style.replace(/\s+/g, "").toLowerCase();
  if (/display:none|visibility:hidden|mso-hide:all|opacity:0(;|$)/.test(s)) return true;
  if (/max-height:0/.test(s) && /overflow:hidden/.test(s)) return true;
  return /font-size:0(px)?(;|$)/.test(s) && childElements === 0;
}

const FOOTER_START = /^(promotions that require|this email (was )?(sent|intended)|you are receiving|you['’]re receiving|unsubscribe to be removed|want less emails|©|all (registered )?marks)/i;
const NAV_LABEL = /^[A-Za-z&'’ -]{1,24} \[L\d+\]$/;
const ACTION_LABEL = /\b(shop|buy|view|see|get|order|claim|save|redeem|learn|more|now|deal|today)\b/i;

/**
 * Drops text that can't contain a deal so fewer tokens are sent to the model: the legal
 * footer, bare navigation links ("CIGARS [L8]"), and repeated lines. Link numbers are unaffected.
 */
export function trimNoise(text: string): string {
  const lines = text.split("\n");
  const footer = lines.findIndex((l, i) => i >= 5 && FOOTER_START.test(l));
  const body = footer === -1 ? lines : lines.slice(0, footer);
  const out: string[] = [];
  for (const l of body) {
    const t = l.trim();
    if (t && NAV_LABEL.test(t)) {
      const label = t.replace(/ \[L\d+\]$/, ""); // the marker's own digits don't count
      if (label.split(" ").length <= 3 && !/\d/.test(label) && !ACTION_LABEL.test(label)) continue;
    }
    if (PERSONALIZED_ALT.test(t) && t.length < 80) continue; // the label of a skipped recommendations grid
    if (t && out.length && out[out.length - 1] === t) continue;
    out.push(l);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Turn a newsletter into plain text for the extractor. Each link becomes a short marker
 * ("[L3]"); the model is only ever shown the marker, never the URL, so it can point at a
 * link but cannot invent or alter one. Hidden preheader text is dropped.
 */
export function cleanEmail(html: string | null | undefined, text: string | null | undefined): CleanedMail {
  const links: string[] = [];
  const images: string[] = [];
  const mark = (href: string): number | null => {
    if (!/^https?:\/\//i.test(href)) return null;
    links.push(href);
    return links.length;
  };

  let out = "";
  if (html) {
    const $ = cheerio.load(html);
    $("script,style,head,title,noscript,svg").remove();
    $("[hidden],[aria-hidden='true']").remove();
    $("[style]").each((_, el) => {
      if (isHidden($(el).attr("style") ?? "", $(el).children().length)) $(el).remove();
    });

    // Images first, so an image-only link gets its alt text as a label.
    $("img").each((_, el) => {
      const img = $(el);
      const alt = img.attr("alt")?.trim() ?? "";
      const src = (img.attr("src") ?? "").trim();
      const w = dimension(img.attr("width"));
      const h = dimension(img.attr("height"));
      const worthSeeing =
        /^https?:\/\//i.test(src) &&
        !DECORATIVE_ALT.test(alt) &&
        !DECORATIVE_SRC.test(src) &&
        !isPersonalizedImage(src, alt) &&
        (w === null || w >= 100) &&
        (h === null || h >= 40) &&
        !images.includes(src) &&
        images.length < MAX_IMAGES;
      const marker = worthSeeing ? `[IMG${images.push(src)}] ` : "";
      img.replaceWith($("<span></span>").text(alt || marker ? ` ${marker}${alt} ` : " "));
    });
    $("a[href]").each((_, el) => {
      const a = $(el);
      const href = (a.attr("href") ?? "").trim();
      const label = a.text().replace(/\s+/g, " ").trim();
      if (SKIP_LINK.test(label) || SKIP_LINK.test(href)) return void a.text(` ${label} `);
      const n = mark(href);
      a.text(n === null ? ` ${label} ` : ` ${label} [L${n}] `);
    });
    $("br").replaceWith("\n");
    $("p,div,tr,li,h1,h2,h3,h4,h5,h6,table,ul,ol,section,article").each((_, el) => void $(el).append("\n"));
    $("td,th").each((_, el) => void $(el).append(" "));
    out = $.root().text();
  } else if (text) {
    out = text.replace(/https?:\/\/[^\s<>"')\]]+/g, (url) => {
      const n = mark(url);
      return n === null ? url : `[L${n}]`;
    });
  }

  out = out
    .replace(/[ ​‌‍﻿]/g, " ")
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  out = trimNoise(out);
  if (out.length > MAX_TEXT_CHARS) out = `${out.slice(0, MAX_TEXT_CHARS)}\n[truncated]`;

  return { text: out, links, images };
}

/** Identifies the content of an email, so an identical resend is recognised without reading it again. */
export function contentHash(senderDomain: string, subject: string, cleaned: Pick<CleanedMail, "text" | "images">): string {
  return createHash("sha1").update(`${senderDomain.toLowerCase()}\n${subject}\n${cleaned.text}\n${cleaned.images.join("\n")}`).digest("hex");
}
