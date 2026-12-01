import { describePoll, runLivePoll } from "../src/ingest/live";

async function main() {
  const r = await runLivePoll();
  console.log(describePoll(r));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
