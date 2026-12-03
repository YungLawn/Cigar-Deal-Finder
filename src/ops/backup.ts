import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { getState, setState } from "../db";
import { localDate } from "../lib/dates";

const NAME = /^app-(\d{4}-\d{2}-\d{2})\.db$/;

export interface BackupResult {
  made: string | null;
  removed: string[];
}

/** Where backups go: BACKUP_DIR, or a "backups" folder beside the database file. */
export function backupDir(env: Record<string, string | undefined> = process.env): string {
  if (env.BACKUP_DIR) return env.BACKUP_DIR;
  const dbFile = env.DB_PATH ?? path.join(process.cwd(), "data", "app.db");
  return path.join(path.dirname(dbFile), "backups");
}

/**
 * Writes one consistent copy of the database per calendar day (VACUUM INTO is safe while the app
 * is running) and keeps the newest `keep`. Does nothing if today's copy already exists.
 */
export function backupDatabase(db: DatabaseSync, dir: string, opts: { now?: Date; keep?: number } = {}): BackupResult {
  const now = opts.now ?? new Date();
  const keep = Math.max(1, opts.keep ?? 7);
  const day = localDate(now);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `app-${day}.db`);
  let made: string | null = null;
  if (!fs.existsSync(file)) {
    const tmp = `${file}.partial`;
    fs.rmSync(tmp, { force: true });
    try {
      db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
      fs.renameSync(tmp, file);
      made = file;
      setState(db, "last_backup_at", now.toISOString());
      db.prepare("DELETE FROM state WHERE key = 'backup_error'").run();
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      const msg = e instanceof Error ? e.message : String(e);
      setState(db, "backup_error", `${now.toISOString()}|${msg}`);
      throw e;
    }
  }
  const files = fs.readdirSync(dir).filter((f) => NAME.test(f)).sort();
  const removed = files.slice(0, Math.max(0, files.length - keep));
  for (const f of removed) fs.rmSync(path.join(dir, f), { force: true });
  return { made, removed };
}

const SNAPSHOT = /^pre-deploy-\d{4}-\d{2}-\d{2}-\d{6}\.db$/;

/**
 * An extra, timestamped copy taken right before an update, so there is always a snapshot from
 * just before any change to the database layout. Kept apart from the daily copies (different file
 * names, its own count), and the newest `keep` are retained. VACUUM INTO is safe while the app runs.
 */
export function snapshotDatabase(db: DatabaseSync, dir: string, opts: { now?: Date; keep?: number } = {}): { made: string; removed: string[] } {
  const now = opts.now ?? new Date();
  const keep = Math.max(1, opts.keep ?? 10);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-"); // 20261203-114500
  const name = `pre-deploy-${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}-${stamp.slice(9)}.db`;
  const file = path.join(dir, name);
  const tmp = `${file}.partial`;
  fs.rmSync(tmp, { force: true });
  try {
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  const files = fs.readdirSync(dir).filter((f) => SNAPSHOT.test(f)).sort();
  const removed = files.slice(0, Math.max(0, files.length - keep));
  for (const f of removed) fs.rmSync(path.join(dir, f), { force: true });
  return { made: file, removed };
}

export function lastBackup(db: DatabaseSync): { at: string | null; error: string | null } {
  return { at: getState(db, "last_backup_at"), error: getState(db, "backup_error")?.split("|").slice(1).join("|") ?? null };
}
