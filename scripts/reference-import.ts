import fs from "node:fs";
import { getDb } from "../src/db";
import { importReferenceCsv } from "../src/reference/csv";

const file = process.argv[2];
if (!file) {
  console.error("Usage: npm run reference:import -- path/to/cigars.csv\nColumns: brand, line and/or vitola, wrapper (header row required).");
  process.exit(1);
}
const r = importReferenceCsv(getDb(), fs.readFileSync(file, "utf8"), new Date());
console.log(`Imported ${r.imported} cigars; ${r.appliedToDeals} current deals updated.`);
for (const p of r.problems.slice(0, 20)) console.log(`  skipped: ${p}`);
if (r.problems.length > 20) console.log(`  ...and ${r.problems.length - 20} more`);
