/* Password hashing, admin sessions and small in-memory rate limiter. */
const crypto = require("crypto");

/* ---------- passwords (scrypt) ---------- */
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}
function verifyPassword(pw, stored) {
  try {
    const [alg, saltHex, keyHex] = String(stored).split("$");
    if (alg !== "scrypt") return false;
    const key = crypto.scryptSync(String(pw), Buffer.from(saltHex, "hex"), 64, { N: 16384, r: 8, p: 1 });
    const want = Buffer.from(keyHex, "hex");
    return key.length === want.length && crypto.timingSafeEqual(key, want);
  } catch { return false; }
}
function randomPassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  return Array.from(crypto.randomBytes(18), (b) => alphabet[b % alphabet.length]).join("");
}

/* ---------- sessions ---------- */
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const COOKIE = "hp_session";

function createSession(db, hours) {
  const token = crypto.randomBytes(32).toString("base64url");
  const csrf = crypto.randomBytes(24).toString("base64url");
  const now = Date.now();
  db.prepare("INSERT INTO sessions(token_hash, csrf, created_at, expires_at) VALUES(?,?,?,?)")
    .run(sha(token), csrf, new Date(now).toISOString(), new Date(now + hours * 3600e3).toISOString());
  return { token, csrf, maxAge: hours * 3600 };
}
function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || "").split(";").forEach((p) => {
    const i = p.indexOf("="); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function getSession(db, req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) return null;
  const row = db.prepare("SELECT csrf, expires_at FROM sessions WHERE token_hash = ?").get(sha(token));
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) { destroySession(db, req); return null; }
  return { csrf: row.csrf, tokenHash: sha(token) };
}
function destroySession(db, req) {
  const token = parseCookies(req)[COOKIE];
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha(token));
}
function purgeExpired(db) { db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(new Date().toISOString()); }
function clearOtherSessions(db, keepHash) { db.prepare("DELETE FROM sessions WHERE token_hash != ?").run(keepHash || ""); }
function cookieHeader(value, maxAge, secure) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

/* ---------- rate limiter (fixed window, per key) ---------- */
class Limiter {
  constructor(max, windowMs) { this.max = max; this.windowMs = windowMs; this.hits = new Map(); }
  take(key) {
    const now = Date.now(); let e = this.hits.get(key);
    if (!e || e.reset < now) { e = { n: 0, reset: now + this.windowMs }; this.hits.set(key, e); }
    e.n++;
    return e.n <= this.max;
  }
  retryAfter(key) { const e = this.hits.get(key); return e ? Math.max(1, Math.ceil((e.reset - Date.now()) / 1000)) : 1; }
  sweep() { const now = Date.now(); for (const [k, e] of this.hits) if (e.reset < now) this.hits.delete(k); }
}

module.exports = { hashPassword, verifyPassword, randomPassword, createSession, getSession, destroySession, purgeExpired, clearOtherSessions, cookieHeader, Limiter, COOKIE };
