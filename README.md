<p align="center"><img src="docs/smoke-signal-icon.svg" width="96" alt="Smoke Signal icon: a small cigar with smoke curling into an S"></p>

# Smoke Signal

Smoke Signal collects cigar deals from retailers' promotional emails and turns them into one searchable list: what's on sale, at which shop, for how much per cigar, and how long the deal is likely to last. People can compare prices across shops, see a cigar's price history, and set watches that alert them when something they want goes on sale.

It runs as a private, invite-only app for a small group of friends.

## What it does
- **One list of current deals** from every subscribed retailer, with search and filters (shop, brand, type, size, wrapper, price per cigar, discount) and sorting by newest, cheapest per cigar, biggest discount or ending soonest.
- **Compare** the same cigar (brand, line and size) across shops, ranked by price per cigar.
- **Price history** for each cigar, with "lowest we've seen" and "↓ 12% since last time" badges.
- **When a deal ends:** the date the email states, or an estimate learned from that shop's past deals, labelled as an estimate.
- **Watches and alerts:** in-app and by email, instantly or as a daily digest.
- **Admin tools:** approve which senders are read, review reports from friends ("Looks wrong?"), record a deal's real end date from the shop's page, and see what the app has learned and how accurate its estimates have been.

## Why emails instead of scraping
The first version scraped a retailer's website. That was fragile and adversarial: pages change, shops block bots, and every site needs its own scraper. Retailers already *send* their deals, though, so Smoke Signal reads a dedicated inbox subscribed to their newsletters instead. Adding a shop is a matter of subscribing and approving the sender. The hard part moves from fighting websites to understanding messy marketing emails, which is a job a language model does well.

## How it works
One Next.js (App Router) application in TypeScript, running as a single Node process with everything in one SQLite file (Node's built-in `node:sqlite`): no separate database server or job queue. The only outside services are Gmail (reading the inbox, sending alerts) and the Claude API (reading the emails).

```
Retailer newsletters ─▶ Gmail inbox ─IMAP─▶ trust checks ─▶ cleanup ─▶ Claude API ─▶ validation ─▶ SQLite
                                                                                                      │
                  server-rendered web app ◀── search · compare · price history · watches · alerts ◀──┘
```

- **Intake (`src/mail`, `src/ingest`):** a poller reads the inbox every 30 minutes. Nothing from a sender is read until an admin approves it, and even then only if Gmail's own authentication check says the mail really came from that domain.
- **Extraction (`src/extract`):** each email is cleaned (hidden text, footers and tracking pixels removed, links numbered) and sent to Claude with its banner images, since many shops print their deals inside pictures. Claude returns structured deals; every field is validated in code and implausible rows are dropped.
- **Storage and matching (`src/db`, `src/deals`):** deals are de-duplicated across emails, and a normalised product key (brand, line, size) matches the same cigar across shops for Compare and price history.
- **Features (`src/app`, `src/alerts`, `src/links`):** server-rendered pages, watches and alerts, and a link checker that opens each deal's link once to confirm it leads to the right product.
- **Operations (`src/ops`):** daily backups, warning emails when the inbox or the model stops working, and cost limits.

## Problems worth solving

**Email is untrusted input.** Anyone can forge a From address, and an email's text can try to instruct a language model. So senders need approval *and* a passing Gmail authentication result; the email reaches the model only as data; the model never sees a URL (it can only point at a numbered link that was in the email, so it can't invent one); and everything it returns is range-checked before saving. Links shown to people are the checked destination with tracking parameters removed.

**Getting real deals out of marketing copy.** A newsletter mixes real offers with things that aren't deals for the people using the app: cigar-club subscriptions, the welcome codes a shop sends the inbox when it signs up (often single-use and tied to that address), and standing programs like a military discount. These are recognised and left out. Prices are only turned into a price per cigar when the email really says how many cigars the price buys, so "starting at $11.99" for a mixed sale reads "from $11.99" instead of a misleading per-cigar figure that would distort sorting and Compare.

**Knowing when a deal ends.** Some shops print an end date; others never do, and one shows a countdown only on its own site. The app uses a stated date when there is one, then the email's own wording ("24 hour sale", "last call", "Sampler of the Month"), then what that shop's past deals reveal: a likely window ("Likely ends Dec 4–7") from the middle half of its past run lengths. Deals that a shop keeps listing and then drops are counted as finished runs, and an admin can record a real end date from the shop's page. The Senders page re-checks the estimates against those real dates. A week of live data shaped these rules: runs are counted from when the email was *sent*, not read; shops with no history of their own get no estimate rather than a borrowed average; and guessed end dates are never stored, because they would teach the estimates wrong run lengths.

**Recognising the same deal twice.** Shops re-send and re-headline the same offer. Duplicates are merged when they open the same shop page with similar titles, carry the same coupon code for the same discount, or (for shops whose pages can't be checked) share a stated end date and matching titles. A merged deal keeps its first-seen date, so its run length stays right.

**Keeping the model bill small.** Most of the cost is the model reading emails, so the app avoids that wherever it can: identical resends, banner images already read, mail with no prices at all, and order or password mail cost nothing. Footers and repeated lines are removed before sending, the smallest model is the default, and there's a cap on model calls per check and a daily token budget. Failed calls are retried or stopped depending on the cause, and an empty account pauses reading without losing any email.

**Running unattended.** Warning emails go out if the inbox can't be read for a day or the deals in it can't be read for six hours, with a test button to confirm they arrive. The database is backed up daily, with an extra snapshot before every update.

**Security basics.** scrypt password hashing, hashed session tokens, per-account and per-address login limits, a Content-Security-Policy with a fresh nonce on every page, admin checks on the server for every admin action, and a link checker that only ever talks to public web addresses.

## How it was built
Smoke Signal was built by one developer, coming from traditional software development, working with Claude (Anthropic's AI) as a coding partner.

- **The developer owned the product.** What to build, what to cut and when to change direction were human decisions. Examples: switching from scraping to reading emails, keeping it invite-only, deciding which offers count as deals, and what the README should and shouldn't say.
- **Claude did most of the implementation:** the code, the tests, the diagnostics, and these docs, working in small, reviewed releases.
- **Real data drove the rules.** Screen recordings of a shop's deal pages showed how long its deals really run. Read-only diagnostic scripts (which print only the *shape* of data, never personal details) showed what the emails actually contain. A review of the live deal list after the first week produced most of the rules in v1.13.
- **Every change was tested before it shipped.** The 192 automated tests run against fake mail and a fake model, and page changes were checked in phone-sized screenshots.
- **Releases were small and frequent:** v1.0.0 to v1.13.1 in about a week, each with a changelog entry explaining what changed and why. See `CHANGELOG.md`.

## Stack
- **Framework:** Next.js (App Router), React and TypeScript, on Node.js.
- **Data:** SQLite through Node's built-in `node:sqlite`, in WAL mode. Page queries take a few milliseconds at 20,000 deals.
- **Services:** the Claude API for reading emails (Anthropic's web search for the optional wrapper lookups), and Gmail over IMAP and SMTP.
- **Testing:** 192 tests with Node's built-in test runner.
- **Fonts:** Pacifico and Lora, self-hosted (the app loads nothing from other sites), under the SIL Open Font License; see `src/app/fonts/NOTICE.txt`.
