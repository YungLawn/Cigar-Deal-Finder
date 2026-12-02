import { getDb } from "../src/db";
import { backupDatabase, backupDir } from "../src/ops/backup";

const dir = backupDir();
const r = backupDatabase(getDb(), dir, { keep: Number(process.env.BACKUP_KEEP) > 0 ? Number(process.env.BACKUP_KEEP) : 7 });
console.log(r.made ? `Wrote ${r.made}` : `Today's backup already exists in ${dir}`);
if (r.removed.length) console.log(`Removed old: ${r.removed.join(", ")}`);
