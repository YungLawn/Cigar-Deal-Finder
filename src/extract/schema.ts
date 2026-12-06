import { isSignupOffer, isSubscription, perCigarPriceReliable } from "./subscription";
export type DealKind = "cigar" | "sampler" | "accessory" | "promo" | "other";
const KINDS: DealKind[] = ["cigar", "sampler", "accessory", "promo", "other"];

export interface ExtractedDeal {
  title: string;
  brand?: string;
  line?: string;
  vitola?: string;
  wrapper?: string;
  kind: DealKind;
  packLabel?: string;
  packSize?: number;
  /** Total charged for the quantity in packLabel. Absent for deals that state only a discount. */
  salePriceCents?: number;
  originalPriceCents?: number;
  unitPriceCents?: number;
  discountPct?: number;
  promoCode?: string;
  conditions?: string;
  /** YYYY-MM-DD */
  expiresAt?: string;
  /** The email's own words about when it ends, e.g. "closes tomorrow morning". */
  endsText?: string;
  url?: string;
  /** N of the [IMGN] the deal was read from, when it came from an image. */
  imageIndex?: number;
  /** Set by the extractor from imageIndex; never comes from the model. */
  imageUrl?: string;
}

export const DEAL_TOOL_NAME = "record_deals";

/** What we ask the model to return. Everything it sends back is re-validated below. */
export const DEAL_TOOL = {
  name: DEAL_TOOL_NAME,
  description:
    "Record every offer in the email that states a price or a discount for a product, a product group or the whole store. Call this exactly once. Use an empty list if there are none.",
  input_schema: {
    type: "object" as const,
    properties: {
      deals: {
        type: "array",
        maxItems: 60,
        items: {
          type: "object",
          properties: {
            title: { type: "string", description: "The product as advertised, e.g. 'Oliva Serie V Double Robusto Box of 24'." },
            brand: { type: "string", description: "Brand, e.g. 'Oliva'. Omit if unclear." },
            line: { type: "string", description: "Product line, e.g. 'Serie V'. Omit if unclear." },
            vitola: { type: "string", description: "Size name or dimensions, e.g. 'Double Robusto' or '5x54'. Omit if unclear." },
            wrapper: { type: "string", description: "Wrapper type only if printed, e.g. 'Maduro', 'Connecticut', 'Habano'. Never guess from the brand. Omit if not stated." },
            kind: { type: "string", enum: KINDS, description: "promo = a store-wide or category-wide discount or coupon (e.g. '25% off orders of $99+')." },
            pack_label: { type: "string", description: "Quantity as advertised: 'box of 24', '5-pack', 'bundle of 20', 'each'." },
            pack_size: { type: "integer", description: "Number of cigars the sale_price covers." },
            sale_price: { type: "number", description: "USD price charged for the whole quantity in pack_label, exactly as stated. Omit when the email states only a discount. A minimum order amount is not a price." },
            original_price: { type: "number", description: "Crossed-out / 'was' / MSRP price for the same quantity. Only if shown." },
            discount_percent: { type: "integer", description: "Percent off, only if the email states it for this offer." },
            promo_code: { type: "string", description: "Coupon code needed to get this price, if any." },
            conditions: { type: "string", description: "Short conditions, e.g. 'free shipping over $99', 'new customers only'." },
            expires_on: { type: "string", description: "YYYY-MM-DD, only if the email states when the deal ends." },
            ends_text: { type: "string", description: "The email's own words about when the deal ends, copied closely, e.g. 'closes tomorrow morning' or 'ends Sunday at midnight'. Omit if none." },
            link_index: { type: "integer", description: "N from the [LN] marker next to this product or its button." },
            image_index: { type: "integer", description: "N from the [IMGN] label of the image this offer was read from. Omit when it came from the text." },
          },
          required: ["title", "kind"],
        },
      },
    },
    required: ["deals"],
  },
};

const MAX_DEALS = 60;
const DAY = 86_400_000;

const clean = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : undefined;
};
const money = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? Math.round(v * 100) : undefined;
const int = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : undefined;

export interface ValidationContext {
  /** Number of links the cleaned email had; link_index 1..linkCount is valid. */
  links: string[];
  emailDate: Date;
  /** Number of images in the email; image_index 1..imageCount is valid. */
  imageCount?: number;
}

/**
 * Never trust the model's output, and never trust the email behind it. Every field is
 * checked and clamped; anything implausible is dropped rather than stored. URLs are not
 * accepted from the model at all: it can only point at a numbered link from the email.
 */
export function validateDeals(raw: unknown, ctx: ValidationContext): { deals: ExtractedDeal[]; problems: string[] } {
  const list = (raw as { deals?: unknown } | null)?.deals;
  if (!Array.isArray(list)) throw new Error("The model's answer did not contain a deals list.");

  const deals: ExtractedDeal[] = [];
  const problems: string[] = [];
  if (list.length > MAX_DEALS) problems.push(`Ignored ${list.length - MAX_DEALS} deals beyond the first ${MAX_DEALS}.`);

  for (const [i, item] of list.slice(0, MAX_DEALS).entries()) {
    const o = (item ?? {}) as Record<string, unknown>;
    const title = clean(o.title, 200);
    const salePriceCents = money(o.sale_price, 0.5, 5000);
    const statedPct = int(o.discount_percent, 1, 95);
    // A deal needs a price or a discount. A price that was given but is implausible is dropped,
    // not quietly turned into a discount-only deal.
    const priceGiven = o.sale_price !== undefined && o.sale_price !== null;
    if (!title || (salePriceCents === undefined && (priceGiven || statedPct === undefined))) {
      problems.push(`Dropped deal #${i + 1}: missing title or a usable price or discount.`);
      continue;
    }

    // "Everything under $35" is a price ceiling for a whole event, not a product's price.
    if (salePriceCents !== undefined && !clean(o.brand, 60) && int(o.pack_size, 1, 500) === undefined && /\b(under|below|less than|up to)\s+\$\s?\d/i.test(title)) {
      problems.push(`Dropped deal #${i + 1}: looks like a price ceiling, not a product ("${title.slice(0, 60)}").`);
      continue;
    }

    // Cigar clubs, monthly boxes and other subscriptions are plans, not deals.
    if (isSubscription(title, clean(o.conditions, 200))) {
      problems.push(`Dropped deal #${i + 1}: a subscription or club, not a deal ("${title.slice(0, 60)}").`);
      continue;
    }

    // Welcome, first-order, subscriber and military offers are the inbox's own sign-up perks, not deals.
    if (isSignupOffer(title, clean(o.conditions, 200), salePriceCents !== undefined, clean(o.promo_code, 40))) {
      problems.push(`Dropped deal #${i + 1}: a sign-up or standing offer, not a deal ("${title.slice(0, 60)}").`);
      continue;
    }

    const kindGiven = KINDS.includes(o.kind as DealKind) ? (o.kind as DealKind) : "other";
    // A pack size that can't give a real price per cigar (a box of unknown size, a "starting at" price)
    // is dropped, so no misleading "each" price is shown or used for sorting and Compare.
    const packSizeGiven = int(o.pack_size, 1, 500);
    const packSize = perCigarPriceReliable({ title, kind: kindGiven, packLabel: clean(o.pack_label, 40), packSize: packSizeGiven, conditions: clean(o.conditions, 200), brand: clean(o.brand, 60) }) ? packSizeGiven : undefined;
    const original = money(o.original_price, 0.5, 100_000);
    const originalPriceCents =
      salePriceCents !== undefined && original !== undefined && original > salePriceCents && original <= salePriceCents * 20 ? original : undefined;

    let discountPct: number | undefined;
    if (originalPriceCents !== undefined && salePriceCents !== undefined) discountPct = Math.round((1 - salePriceCents / originalPriceCents) * 100);
    else discountPct = statedPct;

    let expiresAt: string | undefined;
    const exp = clean(o.expires_on, 10);
    if (exp && /^\d{4}-\d{2}-\d{2}$/.test(exp)) {
      const t = Date.parse(`${exp}T00:00:00Z`);
      if (Number.isFinite(t) && t >= ctx.emailDate.getTime() - 2 * DAY && t <= ctx.emailDate.getTime() + 180 * DAY) expiresAt = exp;
    }

    const linkIndex = int(o.link_index, 1, ctx.links.length);
    const imageIndex = int(o.image_index, 1, ctx.imageCount ?? 0);
    const code = clean(o.promo_code, 30);
    const kind = kindGiven;

    deals.push({
      title,
      kind,
      ...(salePriceCents !== undefined && { salePriceCents }),
      ...(clean(o.brand, 60) && { brand: clean(o.brand, 60) }),
      ...(clean(o.line, 80) && { line: clean(o.line, 80) }),
      ...(clean(o.vitola, 60) && { vitola: clean(o.vitola, 60) }),
      ...(clean(o.wrapper, 40) && { wrapper: clean(o.wrapper, 40) }),
      ...(clean(o.ends_text, 80) && { endsText: clean(o.ends_text, 80) }),
      ...(clean(o.pack_label, 40) && { packLabel: clean(o.pack_label, 40) }),
      ...(packSize !== undefined && { packSize }),
      ...(packSize !== undefined && salePriceCents !== undefined && { unitPriceCents: Math.round(salePriceCents / packSize) }),
      ...(originalPriceCents !== undefined && { originalPriceCents }),
      ...(discountPct !== undefined && { discountPct }),
      ...(code && /^[A-Za-z0-9_-]{2,30}$/.test(code) && { promoCode: code }),
      ...(clean(o.conditions, 200) && { conditions: clean(o.conditions, 200) }),
      ...(expiresAt && { expiresAt }),
      ...(linkIndex !== undefined && { url: ctx.links[linkIndex - 1] }),
      ...(imageIndex !== undefined && { imageIndex }),
    });
  }
  return { deals, problems };
}
