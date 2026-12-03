import type { DatabaseSync } from "node:sqlite";
import type { SendFn } from "../alerts/email";
import { backupDatabase, backupDir } from "./backup";
import { alertIfModelHalted, alertIfUnhealthy } from "./health";

/** Housekeeping that runs after every inbox check, whether or not the check worked. Never throws. */
export async function runHousekeeping(
  db: DatabaseSync,
  send: SendFn | null,
  opts: { lastError?: string | null; env?: NodeJS.ProcessEnv; now?: Date } = {},
): Promise<string[]> {
  const env = opts.env ?? process.env;
  const notes: string[] = [];
  if (env.BACKUPS !== "off") {
    try {
      const r = backupDatabase(db, backupDir(env), { now: opts.now, keep: Number(env.BACKUP_KEEP) > 0 ? Number(env.BACKUP_KEEP) : 7 });
      if (r.made) notes.push(`backup written`);
    } catch (e) {
      notes.push(`backup failed: ${e instanceof Error ? e.message : e}`);
    }
  }
  try {
    if (await alertIfUnhealthy(db, send, { now: opts.now, lastError: opts.lastError })) notes.push("inbox-health email sent");
  } catch (e) {
    notes.push(`health check failed: ${e instanceof Error ? e.message : e}`);
  }
  try {
    if (await alertIfModelHalted(db, send, { now: opts.now })) notes.push("deals-not-read email sent");
  } catch (e) {
    notes.push(`model check failed: ${e instanceof Error ? e.message : e}`);
  }
  return notes;
}
