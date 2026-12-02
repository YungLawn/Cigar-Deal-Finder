import { getDb } from "../src/db";
import { createSmtpSender } from "../src/alerts/email";
import { runHousekeeping } from "../src/ops/maintenance";
import { describePoll, runLivePoll } from "../src/ingest/live";

async function main() {
  let failure: unknown = null;
  try {
    console.log(describePoll(await runLivePoll()));
  } catch (err) {
    failure = err;
  }
  const notes = await runHousekeeping(getDb(), createSmtpSender(), { lastError: failure ? (failure instanceof Error ? failure.message : String(failure)) : null });
  if (notes.length) console.log(notes.join("; "));
  if (failure) throw failure;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
