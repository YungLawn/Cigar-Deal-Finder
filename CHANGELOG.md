# Changelog

## 1.0.0 — Smoke Signal (2026-12-01)

First stable version, and the new name (previously "Cheap Cigars").

**What it does**
- Reads a dedicated Gmail inbox of retailer promotional emails over IMAP, trusting only approved senders whose mail passes Gmail's authentication checks.
- Extracts deals with the Claude API: priced deals, percent-only deals and store-wide promos, reading text and banner images; one deal per offer.
- Search and filter by text, retailer, brand, type, vitola, wrapper, price each, discount, ending soon; sort; show ended.
- Wrapper lookup from a growing cigar reference table (web lookup optional) and CSV import.
- Estimated end dates learned from each retailer's own history.
- Watches with in-app alerts and email digests.
- Duplicate detection (exact and fuzzy, including a headline percentage vs. the same product's price).
- Deal links: each email's own link per deal, filled in from the email layout when the model leaves it out; personalised recommendation grids are ignored.
- Automatic link checking: each new link is opened once and compared with the deal; mismatches and broken links are flagged, with a filter and a review panel.
- Cost controls: skip identical resends, remember banner images, trim boilerplate, per-check caps, usage panel.

**Hardening in this release**
- Login: password hashing no longer blocks the server, attempts are counted before checking, concurrent checks are capped.
- Link checker: size limit counts decompressed bytes (compressed-bomb protection); one overall deadline per request; only one run at a time.
- Per-request Content-Security-Policy with script nonces; HSTS and Secure cookies switch on automatically for an https `APP_BASE_URL`.
- Database file made owner-only; sessions and old banner memory pruned.

**Performance in this release**
- Home page: end-length statistics were taking ~2.4 s at 20,000 deals; now ~130 ms when recomputed and ~1 ms when cached.
- Logged-in user looked up once per request; SQLite tuned for WAL; link checks run across websites in parallel.

**Known limits**
- Personalised "recommended for you" products in emails can't be tracked.
- The live web-lookup adapter and the live Gmail/Claude connections are not verified against real services in automated tests.
- Login lockout is per email, not per IP.
- Some stores block automated visits; their links show as "couldn't be confirmed".
