/** Optional in-app polling: set POLL_EVERY_MINUTES to check the inbox while the server runs. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const minutes = Number(process.env.POLL_EVERY_MINUTES ?? 0);
  if (!(minutes >= 1)) return;

  const { describePoll, runLivePoll } = await import("./ingest/live");
  const tick = async () => {
    try {
      console.log(`[poll] ${describePoll(await runLivePoll())}`);
    } catch (err) {
      console.error("[poll] failed:", err instanceof Error ? err.message : err);
    }
  };
  setTimeout(tick, 10_000);
  setInterval(tick, minutes * 60_000).unref();
}
