/**
 * Canonical vitola (shape/size name) and wrapper for filtering. Only names that are actually
 * printed in the deal's title or fields are matched; nothing is guessed from the brand.
 * Order matters: more specific names come first ("double robusto" before "robusto").
 */
const VITOLAS: [string, RegExp][] = [
  ["Double Robusto", /\bdouble\s+robusto\b/],
  ["Short Robusto", /\bshort\s+robusto\b/],
  ["Robusto", /\brobusto\b/],
  ["Gordo", /\b(toro\s+)?gordo\b|\bgran\s+gordo\b/],
  ["Toro", /\btoro\b/],
  ["Double Corona", /\bdouble\s+corona\b/],
  ["Corona Gorda", /\bcorona\s+gorda\b/],
  ["Petit Corona", /\bpet(it|ite)\s+corona\b/],
  ["Corona", /\bcorona\b/],
  ["Churchill", /\bchurchill\b/],
  ["Lancero", /\blancero\b/],
  ["Torpedo", /\btorpedo\b/],
  ["Belicoso", /\bbelicoso\b/],
  ["Perfecto", /\bperfecto\b/],
  ["Panatela", /\bpanatela\b/],
  ["Lonsdale", /\blonsdale\b/],
  ["Rothschild", /\brothschild\b/],
  ["Gigante", /\bgigante\b/],
  ["Cigarillo", /\bcigarillos?\b/],
];

/** "Natural" and "Shade" also appear in ordinary text, so they only count from the wrapper field. */
const WRAPPERS_STRONG: [string, RegExp][] = [
  ["Connecticut", /\bconnecticut\b/],
  ["Maduro", /\bmaduro\b/],
  ["Habano", /\bhabano\b/],
  ["Corojo", /\bcorojo\b/],
  ["Sumatra", /\bsumatra\b/],
  ["Candela", /\bcandela\b/],
  ["Cameroon", /\bcameroon\b/],
  ["Broadleaf", /\bbroadleaf\b/],
  ["Oscuro", /\boscuro\b/],
  ["Criollo", /\bcriollo\b/],
  ["Rosado", /\brosado\b/],
];
const WRAPPERS_WEAK: [string, RegExp][] = [
  ["Natural", /\bnatural\b/],
  ["Connecticut", /\bshade\b/],
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z\s]+/g, " ");
const first = (list: [string, RegExp][], text: string) => list.find(([, re]) => re.test(text))?.[0] ?? null;

export function vitolaGroup(vitola: string | null | undefined, title: string): string | null {
  return first(VITOLAS, norm(vitola ?? "")) ?? first(VITOLAS, norm(title));
}

export function wrapperGroup(wrapper: string | null | undefined, title: string): string | null {
  const w = norm(wrapper ?? "");
  return first(WRAPPERS_STRONG, w) ?? first(WRAPPERS_WEAK, w) ?? first(WRAPPERS_STRONG, norm(title));
}
