import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { upgradeDeals } from "../deals/maintenance";
import { backfillProductKeys } from "../deals/product";
import { usernameFromEmail } from "../auth/username";
import { isSignupOffer, isSubscription, perCigarPriceReliable } from "../extract/subscription";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Who we accept promo email from. New senders start as 'pending' and nothing from
-- them is read until an admin approves them.
CREATE TABLE IF NOT EXISTS senders (
  id            INTEGER PRIMARY KEY,
  domain        TEXT NOT NULL UNIQUE,
  retailer      TEXT,
  status        TEXT NOT NULL CHECK (status IN ('approved','pending','blocked')),
  first_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id            INTEGER PRIMARY KEY,
  message_id    TEXT NOT NULL UNIQUE,
  uid           INTEGER,
  sender_domain TEXT NOT NULL,
  from_addr     TEXT NOT NULL,
  subject       TEXT NOT NULL,
  received_at   TEXT NOT NULL,
  auth_ok       INTEGER NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('new','extracted','skipped','failed','quarantined')),
  detail        TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0,
  text_body     TEXT,
  links_json    TEXT,
  processed_at  TEXT,
  images_json   TEXT,
  content_hash  TEXT,
  clean_version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_messages_status ON messages(status);

CREATE TABLE IF NOT EXISTS deals (
  id                   INTEGER PRIMARY KEY,
  retailer             TEXT NOT NULL,
  message_id           INTEGER NOT NULL REFERENCES messages(id),
  title                TEXT NOT NULL,
  brand                TEXT,
  line                 TEXT,
  vitola               TEXT,
  kind                 TEXT NOT NULL CHECK (kind IN ('cigar','sampler','accessory','promo','other')),
  pack_label           TEXT,
  pack_size            INTEGER,
  sale_price_cents     INTEGER,
  original_price_cents INTEGER,
  unit_price_cents     INTEGER,
  discount_pct         INTEGER,
  promo_code           TEXT,
  conditions           TEXT,
  expires_at           TEXT,
  url                  TEXT,
  search_text          TEXT NOT NULL,
  dedupe_key           TEXT NOT NULL UNIQUE,
  first_seen_at        TEXT NOT NULL,
  last_seen_at         TEXT NOT NULL,
  mail_count           INTEGER NOT NULL DEFAULT 1,
  wrapper              TEXT,
  vitola_group         TEXT,
  wrapper_group        TEXT,
  ends_text            TEXT,
  attrs_source         TEXT,
  image_url            TEXT,
  link_status          TEXT,
  link_checked_at      TEXT,
  link_url             TEXT,
  link_final_url       TEXT,
  link_title           TEXT,
  link_note            TEXT,
  product_key          TEXT,
  hidden               INTEGER NOT NULL DEFAULT 0,
  ended_on             TEXT,
  end_set_at           TEXT
);

-- Banner images the model has already read, so a repeated banner is never paid for twice.
CREATE TABLE IF NOT EXISTS image_reads (
  url           TEXT PRIMARY KEY,
  first_read_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL
);

-- Model usage per day (UTC), shown on the Senders page.
CREATE TABLE IF NOT EXISTS api_usage (
  day           TEXT PRIMARY KEY,
  calls         INTEGER NOT NULL DEFAULT 0,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  images        INTEGER NOT NULL DEFAULT 0,
  saved_calls   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_admin      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  email_mode    TEXT NOT NULL DEFAULT 'instant' CHECK (email_mode IN ('instant','daily','off')),
  last_digest_on TEXT,
  terms_accepted_at TEXT
);

-- Only a hash of the session token is stored, so a leaked database can't be replayed.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS watches (
  id                   INTEGER PRIMARY KEY,
  user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label                TEXT NOT NULL,
  query                TEXT NOT NULL,
  max_unit_price_cents INTEGER,
  min_discount_pct     INTEGER,
  active               INTEGER NOT NULL DEFAULT 1,
  created_at           TEXT NOT NULL
);

-- What we know about individual cigars (wrapper, size name), filled lazily the first time a
-- new cigar shows up in a deal, or imported from a CSV. Not used for brand-wide deals.
CREATE TABLE IF NOT EXISTS cigar_reference (
  id            INTEGER PRIMARY KEY,
  ref_key       TEXT NOT NULL UNIQUE,
  brand         TEXT NOT NULL,
  line          TEXT,
  vitola        TEXT,
  wrapper       TEXT,
  wrapper_group TEXT,
  vitola_group  TEXT,
  status        TEXT NOT NULL CHECK (status IN ('found','not_found')),
  source        TEXT NOT NULL,
  source_url    TEXT,
  checked_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_failures (
  email TEXT NOT NULL,
  at    INTEGER NOT NULL,
  ip    TEXT
);
CREATE INDEX IF NOT EXISTS idx_login_failures ON login_failures(email, at);

-- A friend's report that a deal was read wrongly; the admin reviews these.
CREATE TABLE IF NOT EXISTS deal_flags (
  id          INTEGER PRIMARY KEY,
  deal_id     INTEGER NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reason      TEXT NOT NULL,
  note        TEXT,
  created_at  TEXT NOT NULL,
  resolved_at TEXT,
  resolution  TEXT
);
CREATE INDEX IF NOT EXISTS idx_flags_deal ON deal_flags(deal_id);
CREATE INDEX IF NOT EXISTS idx_flags_open ON deal_flags(resolved_at);

CREATE TABLE IF NOT EXISTS alerts (
  id         INTEGER PRIMARY KEY,
  watch_id   INTEGER NOT NULL REFERENCES watches(id) ON DELETE CASCADE,
  deal_id    INTEGER NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  read_at    TEXT,
  emailed_at TEXT,
  UNIQUE (watch_id, deal_id)
);
CREATE INDEX IF NOT EXISTS idx_alerts_watch ON alerts(watch_id, read_at);
CREATE INDEX IF NOT EXISTS idx_alerts_deal ON alerts(deal_id);
CREATE INDEX IF NOT EXISTS idx_watches_user ON watches(user_id);
CREATE INDEX IF NOT EXISTS idx_messages_domain ON messages(sender_domain, status);
`;

const DEAL_COLUMNS = [
  "id", "retailer", "message_id", "title", "brand", "line", "vitola", "kind", "pack_label", "pack_size", "sale_price_cents",
  "original_price_cents", "unit_price_cents", "discount_pct", "promo_code", "conditions", "expires_at", "url", "search_text",
  "dedupe_key", "first_seen_at", "last_seen_at", "mail_count", "wrapper", "vitola_group", "wrapper_group", "ends_text", "attrs_source", "image_url",
  "link_status", "link_checked_at", "link_url", "link_final_url", "link_title", "link_note", "product_key", "hidden", "ended_on", "end_set_at",
];

const DEAL_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_deals_seen ON deals(last_seen_at);
CREATE INDEX IF NOT EXISTS idx_deals_retailer ON deals(retailer);
CREATE INDEX IF NOT EXISTS idx_deals_expires ON deals(expires_at);
CREATE INDEX IF NOT EXISTS idx_deals_vitola ON deals(vitola_group);
CREATE INDEX IF NOT EXISTS idx_deals_wrapper ON deals(wrapper_group);
CREATE INDEX IF NOT EXISTS idx_deals_brand ON deals(brand COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_deals_image ON deals(image_url);
CREATE INDEX IF NOT EXISTS idx_deals_linkstatus ON deals(link_status);
CREATE INDEX IF NOT EXISTS idx_deals_product ON deals(product_key);
`;

const columnsOf = (db: DatabaseSync, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

/** People who signed up before usernames existed get one taken from their email, so they can sign in with it right away. */
function backfillUsernames(db: DatabaseSync): void {
  const missing = db.prepare("SELECT id, email FROM users WHERE username IS NULL OR username = '' ORDER BY id").all() as { id: number; email: string }[];
  const exists = db.prepare("SELECT 1 FROM users WHERE username = ? COLLATE NOCASE");
  for (const u of missing) {
    db.prepare("UPDATE users SET username = ? WHERE id = ?").run(usernameFromEmail(u.email, (c) => !!exists.get(c)), u.id);
  }
}

/**
 * Brings a database made by an older version up to date. Columns are added in place; the deals
 * table is rebuilt once because SQLite can't relax NOT NULL or a CHECK on an existing column
 * (deals may now have no price, and a new "promo" kind exists).
 */
function migrate(db: DatabaseSync): void {
  const msgCols = columnsOf(db, "messages");
  const lfCols = (db.prepare("PRAGMA table_info(login_failures)").all() as { name: string }[]).map((c) => c.name);
  if (!lfCols.includes("ip")) db.exec("ALTER TABLE login_failures ADD COLUMN ip TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS idx_login_failures_ip ON login_failures(ip, at)");
  if (!msgCols.includes("images_json")) db.exec("ALTER TABLE messages ADD COLUMN images_json TEXT");
  if (!msgCols.includes("content_hash")) db.exec("ALTER TABLE messages ADD COLUMN content_hash TEXT");
  if (!msgCols.includes("clean_version")) db.exec("ALTER TABLE messages ADD COLUMN clean_version INTEGER NOT NULL DEFAULT 1");
  db.exec("CREATE INDEX IF NOT EXISTS idx_messages_hash ON messages(content_hash)");

  const dealCols = columnsOf(db, "deals");
  for (const col of ["wrapper", "vitola_group", "wrapper_group", "ends_text", "attrs_source", "image_url", "link_status", "link_checked_at", "link_url", "link_final_url", "link_title", "link_note", "product_key", "ended_on", "end_set_at"]) {
    if (!dealCols.includes(col)) db.exec(`ALTER TABLE deals ADD COLUMN ${col} TEXT`);
  }
  if (!dealCols.includes("hidden")) db.exec("ALTER TABLE deals ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0");
  const userCols = columnsOf(db, "users");
  if (!userCols.includes("email_mode")) db.exec("ALTER TABLE users ADD COLUMN email_mode TEXT NOT NULL DEFAULT 'instant' CHECK (email_mode IN ('instant','daily','off'))");
  if (!userCols.includes("last_digest_on")) db.exec("ALTER TABLE users ADD COLUMN last_digest_on TEXT");
  if (!userCols.includes("terms_accepted_at")) db.exec("ALTER TABLE users ADD COLUMN terms_accepted_at TEXT");
  if (!userCols.includes("username")) db.exec("ALTER TABLE users ADD COLUMN username TEXT");
  backfillUsernames(db);
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username COLLATE NOCASE)");
  const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'deals'").get() as { sql: string }).sql;
  if (!sql.includes("'promo'") || /sale_price_cents\s+INTEGER\s+NOT NULL/i.test(sql)) rebuildDeals(db);
  db.exec(DEAL_INDEXES);
  const apiCols = columnsOf(db, "api_usage");
  if (!apiCols.includes("saved_calls")) db.exec("ALTER TABLE api_usage ADD COLUMN saved_calls INTEGER NOT NULL DEFAULT 0");
  upgradeDeals(db);
  backfillProductKeys(db);
  backfillFirstSeenFromMail(db);
  removeSubscriptionDeals(db);
  removeSignupOffers(db);
  clearUnreliablePackSizes(db);
}

/**
 * Deals used to be dated by when the app read their email, which can be hours after it was sent (the
 * next morning for an evening email). Once, move each deal's first-seen time back to when its first
 * email was sent, so run lengths learned from older deals aren't a day short.
 */
/** Once: deals saved before subscriptions were left out (cigar clubs, monthly plans) are removed. */
function removeSubscriptionDeals(db: DatabaseSync): void {
  if (getState(db, "subscription_rule") === "1") return;
  const rows = db.prepare("SELECT id, title, conditions FROM deals").all() as { id: number; title: string; conditions: string | null }[];
  const drop = db.prepare("DELETE FROM deals WHERE id = ?");
  for (const r of rows) if (isSubscription(r.title, r.conditions)) drop.run(r.id);
  setState(db, "subscription_rule", "1");
}

/** Once: sign-up and standing offers saved before they were left out (welcome codes, military discounts) are removed. */
function removeSignupOffers(db: DatabaseSync): void {
  // "2": the rule also covers one-time personal codes (v1.13.1), so it runs once more.
  if (getState(db, "signup_rule") === "2") return;
  const rows = db.prepare("SELECT id, title, conditions, sale_price_cents, promo_code FROM deals").all() as {
    id: number; title: string; conditions: string | null; sale_price_cents: number | null; promo_code: string | null;
  }[];
  const drop = db.prepare("DELETE FROM deals WHERE id = ?");
  for (const r of rows) if (isSignupOffer(r.title, r.conditions, r.sale_price_cents !== null, r.promo_code)) drop.run(r.id);
  setState(db, "signup_rule", "2");
}

/** Once: pack sizes that gave a misleading price per cigar (a box of unknown size, a "starting at" price) are cleared. */
function clearUnreliablePackSizes(db: DatabaseSync): void {
  if (getState(db, "unit_rule") === "1") return;
  const rows = db.prepare("SELECT id, title, kind, pack_label, pack_size, conditions, brand FROM deals WHERE pack_size IS NOT NULL OR unit_price_cents IS NOT NULL").all() as {
    id: number; title: string; kind: string; pack_label: string | null; pack_size: number | null; conditions: string | null; brand: string | null;
  }[];
  const clear = db.prepare("UPDATE deals SET pack_size = NULL, unit_price_cents = NULL WHERE id = ?");
  for (const r of rows) {
    if (!perCigarPriceReliable({ title: r.title, kind: r.kind, packLabel: r.pack_label, packSize: r.pack_size, conditions: r.conditions, brand: r.brand })) clear.run(r.id);
  }
  setState(db, "unit_rule", "1");
}

function backfillFirstSeenFromMail(db: DatabaseSync): void {
  if (getState(db, "first_seen_from_mail") === "1") return;
  db.exec(`UPDATE deals SET first_seen_at = (SELECT m.received_at FROM messages m WHERE m.id = deals.message_id)
    WHERE EXISTS (SELECT 1 FROM messages m WHERE m.id = deals.message_id AND m.received_at LIKE '____-__-__T%' AND m.received_at < deals.first_seen_at)`);
  setState(db, "first_seen_from_mail", "1");
}

function rebuildDeals(db: DatabaseSync): void {
  const ddl = (SCHEMA.match(/CREATE TABLE IF NOT EXISTS deals \([\s\S]*?\n\);/) as RegExpMatchArray)[0].replace("CREATE TABLE IF NOT EXISTS deals (", "CREATE TABLE deals_new (");
  const cols = DEAL_COLUMNS.join(", ");
  // Foreign keys must be off while the parent table is swapped; alerts keeps pointing at "deals".
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec("DROP TABLE IF EXISTS deals_new");
      db.exec(ddl);
      db.exec(`INSERT INTO deals_new (${cols}) SELECT ${cols} FROM deals`);
      db.exec("DROP TABLE deals");
      db.exec("ALTER TABLE deals_new RENAME TO deals");
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

export function openDb(file: string): DatabaseSync {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  // synchronous=NORMAL is safe with WAL (a crash can lose the last moments, never corrupt) and avoids a disk sync per commit.
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000;");
  if (file !== ":memory:") {
    // The database holds password hashes and email contents: owner-only where the OS supports it.
    for (const f of [file, `${file}-wal`, `${file}-shm`]) {
      try {
        fs.chmodSync(f, 0o600);
      } catch {
        /* not present yet, or the platform has no file modes */
      }
    }
  }
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

export const openMemoryDb = () => openDb(":memory:");

const g = globalThis as unknown as { __ccDb?: DatabaseSync };

/** The app's database, one connection per process (survives dev hot reloads). */
export function getDb(): DatabaseSync {
  return (g.__ccDb ??= openDb(process.env.DB_PATH ?? path.join(process.cwd(), "data", "app.db")));
}

/** Run fn inside a write transaction; roll back if it throws. */
export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function getState(db: DatabaseSync, key: string): string | null {
  const row = db.prepare("SELECT value FROM state WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setState(db: DatabaseSync, key: string, value: string): void {
  db.prepare("INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}
