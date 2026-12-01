import type { ImageRef, ToolInputFn } from "./claude";
import { buildUserMessage, SYSTEM_PROMPT } from "./prompt";
import { validateDeals, type ExtractedDeal } from "./schema";
import { inferLink } from "./links";

export interface ExtractInput {
  retailer: string;
  subject: string;
  date: Date;
  text: string;
  links: string[];
  /** Images to show the model, each with its [IMGn] number. Leave out images already read from an earlier email. */
  images?: ImageRef[];
}

export interface ExtractResult {
  deals: ExtractedDeal[];
  problems: string[];
  /** Set when the model was not called (nothing worth extracting). */
  skipped?: string;
}

/** A dollar amount or a percentage anywhere in the text. */
export const hasOffer = (text: string) => /\$\s?\d|\d\s?%|\bpercent\b/i.test(text);
const TRANSACTIONAL_SUBJECT = /\b(password|verify|verification|receipt|order (confirmation|#|number)|has shipped|shipping confirmation|invoice)\b/i;

export async function extractDeals(callModel: ToolInputFn, input: ExtractInput): Promise<ExtractResult> {
  const images = input.images ?? [];
  // No dollar amounts, no percentages and no images to read means no deals; don't pay for a model call.
  if (images.length === 0 && !hasOffer(input.text)) return { deals: [], problems: [], skipped: "no prices in the email" };
  if (TRANSACTIONAL_SUBJECT.test(input.subject) && !hasOffer(input.text)) return { deals: [], problems: [], skipped: "not a promotion" };

  const raw = await callModel(SYSTEM_PROMPT, buildUserMessage(input), images);
  const maxImage = Math.max(0, ...images.map((i) => i.n));
  const { deals, problems } = validateDeals(raw, { links: input.links, emailDate: input.date, imageCount: maxImage });
  for (const d of deals) {
    if (d.imageIndex !== undefined) d.imageUrl = images.find((i) => i.n === d.imageIndex)?.url;
    // The model often forgets to name a link even when the email has one right there.
    if (!d.url) d.url = inferLink({ text: input.text, links: input.links, title: d.title, imageIndex: d.imageIndex });
  }
  return { deals, problems };
}
