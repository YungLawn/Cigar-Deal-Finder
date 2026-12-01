import type { DatabaseSync } from "node:sqlite";
import { vitolaGroup, wrapperGroup } from "../deals/attributes";
import { saveReference, applyReferences } from "./store";

/** Minimal CSV reader: quoted fields, "" escapes, CRLF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (field += '"'), i++;
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") (row.push(field), (field = ""));
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return rows;
}

export interface ImportResult {
  imported: number;
  problems: string[];
  appliedToDeals: number;
}

/**
 * Import cigars from a CSV with a header row containing: brand, wrapper, and line and/or vitola.
 * Use this to load data from any source you are licensed to use.
 */
export function importReferenceCsv(db: DatabaseSync, text: string, now: Date): ImportResult {
  const [header, ...rows] = parseCsv(text);
  const out: ImportResult = { imported: 0, problems: [], appliedToDeals: 0 };
  if (!header) return { ...out, problems: ["The file is empty."] };
  const col = (name: string) => header.findIndex((h) => h.trim().toLowerCase() === name);
  const [b, l, v, w] = [col("brand"), col("line"), col("vitola"), col("wrapper")];
  if (b < 0 || w < 0 || (l < 0 && v < 0)) return { ...out, problems: ["The header row needs: brand, wrapper, and line and/or vitola."] };

  rows.forEach((r, i) => {
    const brand = r[b]?.trim();
    const line = l >= 0 ? r[l]?.trim() : "";
    const vitola = v >= 0 ? r[v]?.trim() : "";
    const wrapper = r[w]?.trim();
    const n = i + 2;
    if (!brand || (!line && !vitola) || !wrapper) return out.problems.push(`Row ${n}: needs a brand, a line or vitola, and a wrapper.`);
    if (!wrapperGroup(wrapper, "")) return out.problems.push(`Row ${n}: "${wrapper}" is not a recognized wrapper type.`);
    const vg = vitola ? vitolaGroup(vitola, "") : null;
    if (vitola && !vg) return out.problems.push(`Row ${n}: "${vitola}" is not a recognized vitola name.`);
    saveReference(db, { brand, line: line || null, vitola: vg, wrapper, source: "import" }, now);
    out.imported++;
  });
  out.appliedToDeals = applyReferences(db, now);
  return out;
}
