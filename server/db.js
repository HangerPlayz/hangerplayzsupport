/* SQLite storage (built-in node:sqlite, Node 22.13+). No npm packages needed. */
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt TEXT NOT NULL UNIQUE,                 -- public receipt code the supporter keeps
  source TEXT NOT NULL CHECK (source IN ('claim','gateway','manual')),
  supporter_key TEXT NOT NULL,                  -- groups payments of the same supporter
  display_name TEXT NOT NULL,                   -- what the public sees ("Anonymous" if hidden)
  real_name TEXT NOT NULL DEFAULT '',           -- what they typed (admin-only)
  anonymous INTEGER NOT NULL DEFAULT 0,
  amount_paise INTEGER NOT NULL,                -- amount the supporter says they paid
  verified_amount_paise INTEGER,                -- amount confirmed by admin / gateway
  utr TEXT UNIQUE,                              -- 12-digit UPI reference (NULL for manual entries)
  gateway_id TEXT UNIQUE,                       -- e.g. Razorpay payment id (idempotency)
  status TEXT NOT NULL CHECK (status IN ('pending','verified','rejected')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  verified_at TEXT,
  reviewed_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status, verified_at);
CREATE INDEX IF NOT EXISTS idx_payments_key ON payments(supporter_key);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_id INTEGER NOT NULL UNIQUE REFERENCES payments(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reviewed_at TEXT
);

CREATE TABLE IF NOT EXISTS updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tag TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  visible INTEGER NOT NULL DEFAULT 1,
  published_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT ''
);
`;

function open(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "hangerplayz.db"));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
  db.exec(SCHEMA);
  return db;
}

function getSetting(db, key, fallback) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return fallback; }
}
function setSetting(db, key, value) {
  db.prepare("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, JSON.stringify(value));
}
function audit(db, action, detail) {
  db.prepare("INSERT INTO audit(at, action, detail) VALUES(?, ?, ?)").run(new Date().toISOString(), action, String(detail || "").slice(0, 300));
}
function tx(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; }
}

module.exports = { open, getSetting, setSetting, audit, tx };
