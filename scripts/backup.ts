import { getDb } from "../src/db";
import { backupDatabase, backupDir, snapshotDatabase } from "../src/ops/backup";

const dir = backupDir();
const db = getDb();

if (process.argv.includes("--snapshot")) {
  // A timestamped copy taken before an update (see snapshotDatabase).
  const keep = Number(process.env.SNAPSHOT_KEEP) > 0 ? Number(process.env.SNAPSHOT_KEEP) : 10;
  const r = snapshotDatabase(db, dir, { keep });
  console.log(`Wrote ${r.made}`);
  if (r.removed.length) console.log(`Removed old snapshots: ${r.removed.join(", ")}`);
} else {
  const r = backupDatabase(db, dir, { keep: Number(process.env.BACKUP_KEEP) > 0 ? Number(process.env.BACKUP_KEEP) : 7 });
  console.log(r.made ? `Wrote ${r.made}` : `Today's backup already exists in ${dir}`);
  if (r.removed.length) console.log(`Removed old: ${r.removed.join(", ")}`);
}
