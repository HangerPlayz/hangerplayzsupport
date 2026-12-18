/* HangerPlayz API: public read endpoints, payment claims, admin endpoints, webhook.
   Rules this file enforces:
   - Only payments with status 'verified' are ever shown publicly.
   - Only the server (admin action or signed gateway webhook) can set 'verified'.
   - Messages are public only when approved AND their payment is verified.            */
const crypto = require("crypto");
const CFG = require("./config");
const A = require("./auth");
const { getSetting, setSetting, audit, tx } = require("./db");
const U = require("../js/utils.js"); // same validation code the browser uses

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const HANDLED = Symbol("handled");
const D = CFG.DEFAULTS;

/* ---------------- helpers ---------------- */
const nowIso = () => new Date().toISOString();
const BAD = /[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩﻿]/g; // control + invisible/bidi chars
const clean = (s, max) => String(s == null ? "" : s).normalize("NFKC").replace(BAD, " ").replace(/\s+/g, " ").trim().slice(0, max);
const RECEIPT_RE = /^HP-[A-Z2-9]{8}$/;
function receiptCode() {
  const a = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return "HP-" + Array.from(crypto.randomBytes(8), (b) => a[b % a.length]).join("");
}
const toInt = (v) => (typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v);
const rupees = (paise) => (paise == null ? null : paise / 100);
function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function limits(db) { const l = getSetting(db, "limits", null); return { min: l ? l.min : D.minAmount, max: l ? l.max : D.maxAmount }; }
function goals(db) { const g = getSetting(db, "milestones", null); return Array.isArray(g) && g.length ? g : D.milestones; }

function amountToPaise(raw, lim) {
  const r = U.validateAmount(String(raw == null ? "" : raw), lim);
  if (!r.ok) throw new HttpError(400, r.error || "Please enter the amount you paid.");
  return Math.round(r.value * 100);
}

/* ---------------- public queries ---------------- */
function qLeaderboard(db) {
  return db.prepare(`
    SELECT p.supporter_key AS k,
      (SELECT x.display_name FROM payments x WHERE x.supporter_key = p.supporter_key AND x.status = 'verified' ORDER BY x.verified_at DESC, x.id DESC LIMIT 1) AS name,
      SUM(p.verified_amount_paise) AS total, COUNT(*) AS n, MIN(p.verified_at) AS first_at,
      (SELECT m.body FROM messages m JOIN payments x ON x.id = m.payment_id
        WHERE x.supporter_key = p.supporter_key AND x.status = 'verified' AND m.status = 'approved'
        ORDER BY x.verified_at DESC LIMIT 1) AS message
    FROM payments p WHERE p.status = 'verified'
    GROUP BY p.supporter_key ORDER BY total DESC, first_at ASC LIMIT 25`).all()
    .map((r, i) => ({ rank: i + 1, name: r.name, total: r.total / 100, donations: r.n, message: r.message || "" }));
}
function qRecent(db) {
  return db.prepare(`
    SELECT p.display_name AS name, p.verified_amount_paise AS a, p.verified_at AS date,
      (SELECT m.body FROM messages m WHERE m.payment_id = p.id AND m.status = 'approved') AS message
    FROM payments p WHERE p.status = 'verified' ORDER BY p.verified_at DESC, p.id DESC LIMIT 10`).all()
    .map((r) => ({ name: r.name, amount: r.a / 100, date: r.date, message: r.message || "" }));
}
function qWall(db) {
  return db.prepare(`
    SELECT p.display_name AS name, m.body AS message, p.verified_at AS date
    FROM messages m JOIN payments p ON p.id = m.payment_id
    WHERE m.status = 'approved' AND p.status = 'verified' ORDER BY p.verified_at DESC, m.id DESC LIMIT 60`).all();
}
function qMilestones(db) {
  const r = db.prepare("SELECT COUNT(DISTINCT supporter_key) AS c, COALESCE(SUM(verified_amount_paise),0) AS t FROM payments WHERE status = 'verified'").get();
  const out = { verifiedSupporters: r.c, goals: goals(db) };
  if (getSetting(db, "showTotal", false)) out.totalRaised = r.t / 100;
  return out;
}
function qUpdates(db) {
  return db.prepare("SELECT tag, title, body, published_at AS date FROM updates WHERE visible = 1 ORDER BY published_at DESC, id DESC LIMIT 6").all();
}
function qConfig(db) {
  const lim = limits(db), ann = getSetting(db, "announcement", null);
  return {
    socials: getSetting(db, "socials", null),
    milestones: goals(db),
    payment: { minAmount: lim.min, maxAmount: lim.max },
    announcement: ann && ann.enabled && ann.text ? { text: ann.text } : null,
    showTotal: !!getSetting(db, "showTotal", false),
  };
}

/* ---------------- settings validation ---------------- */
function validateSettings(b) {
  const out = {};
  if (b.milestones !== undefined) {
    if (!Array.isArray(b.milestones) || b.milestones.length < 1 || b.milestones.length > 12) throw new HttpError(400, "Milestones: provide 1 to 12 numbers.");
    const nums = [...new Set(b.milestones.map((n) => Number(n)))].sort((x, y) => x - y);
    if (nums.some((n) => !Number.isInteger(n) || n < 1 || n > 1000000)) throw new HttpError(400, "Milestones must be whole numbers between 1 and 1,000,000.");
    out.milestones = nums;
  }
  if (b.socials !== undefined) {
    if (!Array.isArray(b.socials) || b.socials.length > 12) throw new HttpError(400, "Social links: at most 12 entries.");
    out.socials = b.socials.map((s) => {
      const id = clean(s.id, 20).toLowerCase().replace(/[^a-z0-9-]/g, "");
      const name = clean(s.name, 30);
      if (!id || !name) throw new HttpError(400, "Each social link needs an id and a name.");
      let url = String(s.url || "").trim();
      if (url) {
        let u; try { u = new URL(url); } catch { throw new HttpError(400, `Invalid URL for ${name}.`); }
        if (!/^https?:$/.test(u.protocol) || url.length > 300) throw new HttpError(400, `${name}: only http(s) links are allowed.`);
        url = u.toString();
      }
      return { id, name, handle: clean(s.handle, 40), blurb: clean(s.blurb, 60), url };
    });
  }
  if (b.announcement !== undefined) out.announcement = { enabled: !!b.announcement.enabled, text: clean(b.announcement.text, 200) };
  if (b.limits !== undefined) {
    const min = Number(b.limits.min), max = Number(b.limits.max);
    if (!(min >= 1 && max > min && max <= 1000000)) throw new HttpError(400, "Limits: need 1 ≤ min < max ≤ 1,000,000.");
    out.limits = { min, max };
  }
  if (b.showTotal !== undefined) out.showTotal = !!b.showTotal;
  return out;
}

/* ---------------- API factory ---------------- */
function createApi(db) {
  const L = {
    claim: new A.Limiter(CFG.CLAIM_LIMIT, 3600e3), login: new A.Limiter(8, 900e3),
    read: new A.Limiter(300, 60e3), status: new A.Limiter(40, 60e3), webhook: new A.Limiter(600, 60e3),
  };
  setInterval(() => { Object.values(L).forEach((l) => l.sweep()); A.purgeExpired(db); }, 600e3).unref();
  const routes = [];
  function add(method, path, fn, opts = {}) {
    const keys = [];
    const re = new RegExp("^" + path.replace(/:([a-z]+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "/?$");
    routes.push({ method, re, keys, fn, ...opts });
  }
  const getPay = (id) => db.prepare("SELECT * FROM payments WHERE id = ?").get(id);
  const need = (p) => { if (!p) throw new HttpError(404, "Not found."); return p; };

  /* ===== public ===== */
  add("GET", "/api/health", () => ({ ok: true }));
  add("GET", "/api/config", () => qConfig(db), { limit: L.read });
  add("GET", "/api/leaderboard", () => qLeaderboard(db), { limit: L.read });
  add("GET", "/api/recent", () => qRecent(db), { limit: L.read });
  add("GET", "/api/wall", () => qWall(db), { limit: L.read });
  add("GET", "/api/milestones", () => qMilestones(db), { limit: L.read });
  add("GET", "/api/updates", () => qUpdates(db), { limit: L.read });

  /* Supporter submits proof of payment (UPI reference). Creates a PENDING record only. */
  add("POST", "/api/claims", (ctx) => {
    const b = ctx.body || {}, lim = limits(db);
    const anonymous = b.anonymous === true;
    const name = clean(b.name, 40);
    if (!anonymous && name.length < 2) throw new HttpError(400, "Please enter your name (2+ characters), or choose to stay anonymous.");
    const paise = amountToPaise(b.amount, lim);
    const utr = String(b.utr == null ? "" : b.utr).replace(/\s+/g, "");
    if (!/^\d{12}$/.test(utr)) throw new HttpError(400, "The UPI reference (UTR) must be exactly 12 digits. Find it in your UPI app's transaction details.");
    const message = clean(b.message, 240);
    if (db.prepare("SELECT COUNT(*) AS c FROM payments WHERE status = 'pending'").get().c >= 1000) throw new HttpError(503, "Too many pending submissions right now. Please try again later.");

    const receipt = receiptCode();
    try {
      tx(db, () => {
        const info = db.prepare(`INSERT INTO payments(receipt, source, supporter_key, display_name, real_name, anonymous, amount_paise, utr, status, created_at)
          VALUES(?, 'claim', ?, ?, ?, ?, ?, ?, 'pending', ?)`)
          .run(receipt, anonymous ? "anon:" + receipt : name.toLowerCase(), anonymous ? "Anonymous" : name, name, anonymous ? 1 : 0, paise, utr, nowIso());
        if (message) db.prepare("INSERT INTO messages(payment_id, body) VALUES(?, ?)").run(info.lastInsertRowid, message);
      });
    } catch (e) {
      if (/UNIQUE constraint failed: payments\.utr/.test(e.message)) throw new HttpError(409, "That transaction ID was already submitted. If it was you, use “Check status” with your receipt code.");
      throw e;
    }
    return { receipt, status: "pending", amount: paise / 100 };
  }, { limit: L.claim });

  add("GET", "/api/claims/:receipt", (ctx) => {
    const code = String(ctx.params.receipt || "").toUpperCase();
    if (!RECEIPT_RE.test(code)) throw new HttpError(400, "That doesn't look like a receipt code (format HP-XXXXXXXX).");
    const p = db.prepare("SELECT p.*, m.status AS mstatus FROM payments p LEFT JOIN messages m ON m.payment_id = p.id WHERE p.receipt = ?").get(code);
    if (!p) throw new HttpError(404, "No payment found for that receipt code.");
    return {
      receipt: p.receipt, status: p.status, amount: p.amount_paise / 100, verifiedAmount: rupees(p.verified_amount_paise),
      createdAt: p.created_at, verifiedAt: p.verified_at, messageStatus: p.mstatus || null,
      reason: p.status === "rejected" ? p.note : "",
    };
  }, { limit: L.status });

  /* Optional automatic verification: Razorpay-signed webhook (see BACKEND.md). */
  add("POST", "/api/webhooks/razorpay", (ctx) => {
    if (!CFG.RAZORPAY_WEBHOOK_SECRET) throw new HttpError(404, "Not found.");
    const expected = crypto.createHmac("sha256", CFG.RAZORPAY_WEBHOOK_SECRET).update(ctx.raw).digest("hex");
    if (!safeEqual(ctx.req.headers["x-razorpay-signature"] || "", expected)) throw new HttpError(400, "Invalid signature.");
    let evt; try { evt = JSON.parse(ctx.raw.toString("utf8")); } catch { throw new HttpError(400, "Bad JSON."); }
    const e = evt && evt.payload && evt.payload.payment && evt.payload.payment.entity;
    if (evt.event !== "payment.captured" || !e || e.status !== "captured" || e.currency !== "INR" || !Number.isInteger(e.amount) || e.amount < 100) return { ok: true, ignored: true };
    if (db.prepare("SELECT 1 FROM payments WHERE gateway_id = ?").get(String(e.id))) return { ok: true, duplicate: true };
    const rrn = String((e.acquirer_data && e.acquirer_data.rrn) || "").replace(/\D/g, "");
    const claim = rrn.length === 12 ? db.prepare("SELECT * FROM payments WHERE utr = ?").get(rrn) : null;
    return tx(db, () => {
      if (claim) {
        if (claim.status === "verified") return { ok: true, duplicate: true };
        if (claim.amount_paise !== e.amount) {
          db.prepare("UPDATE payments SET note = ? WHERE id = ?").run(`Gateway saw ₹${e.amount / 100} for this reference but the claim says ₹${claim.amount_paise / 100}. Check manually.`, claim.id);
          return { ok: true, flagged: true };
        }
        db.prepare("UPDATE payments SET status='verified', verified_amount_paise=?, verified_at=?, reviewed_by='gateway', gateway_id=?, note='' WHERE id=?").run(e.amount, nowIso(), String(e.id), claim.id);
        audit(db, "gateway.verify", `claim ${claim.receipt} via ${e.id}`);
        return { ok: true, verified: claim.receipt };
      }
      const notes = e.notes && typeof e.notes === "object" ? e.notes : {};
      const name = clean(notes.name, 40), anonymous = !name, receipt = receiptCode();
      const info = db.prepare(`INSERT INTO payments(receipt, source, supporter_key, display_name, real_name, anonymous, amount_paise, verified_amount_paise, utr, gateway_id, status, created_at, verified_at, reviewed_by)
        VALUES(?, 'gateway', ?, ?, ?, ?, ?, ?, ?, ?, 'verified', ?, ?, 'gateway')`)
        .run(receipt, anonymous ? "anon:" + receipt : name.toLowerCase(), anonymous ? "Anonymous" : name, name, anonymous ? 1 : 0, e.amount, e.amount, rrn.length === 12 ? rrn : null, String(e.id), nowIso(), nowIso());
      const msg = clean(notes.message, 240);
      if (msg) db.prepare("INSERT INTO messages(payment_id, body) VALUES(?, ?)").run(info.lastInsertRowid, msg);
      audit(db, "gateway.payment", `${receipt} ₹${e.amount / 100} via ${e.id}`);
      return { ok: true, created: receipt };
    });
  }, { raw: true, limit: L.webhook });

  /* ===== admin auth ===== */
  add("POST", "/api/admin/login", async (ctx) => {
    if (!A.verifyPassword(String((ctx.body || {}).password || ""), getSetting(db, "admin_hash", ""))) {
      await new Promise((r) => setTimeout(r, 500)); // slow down guessing
      audit(db, "login.failed", ctx.ip);
      throw new HttpError(401, "Incorrect password.");
    }
    const s = A.createSession(db, CFG.SESSION_HOURS);
    ctx.res.setHeader("Set-Cookie", A.cookieHeader(s.token, s.maxAge, ctx.secure));
    audit(db, "login.ok", ctx.ip);
    return { ok: true, csrf: s.csrf };
  }, { limit: L.login });
  add("POST", "/api/admin/logout", (ctx) => {
    A.destroySession(db, ctx.req);
    ctx.res.setHeader("Set-Cookie", A.cookieHeader("", 0, ctx.secure));
    return { ok: true };
  });
  add("GET", "/api/admin/session", (ctx) => { // never errors: lets the login page ask "am I signed in?" quietly
    const s = A.getSession(db, ctx.req);
    return s ? { authenticated: true, csrf: s.csrf } : { authenticated: false };
  });
  add("GET", "/api/admin/me", (ctx) => ({ authenticated: true, csrf: ctx.session.csrf }), { admin: true });
  add("POST", "/api/admin/password", (ctx) => {
    const b = ctx.body || {};
    if (!A.verifyPassword(String(b.current || ""), getSetting(db, "admin_hash", ""))) throw new HttpError(403, "Current password is incorrect.");
    const next = String(b.next || "");
    if (next.length < 10 || next.length > 200) throw new HttpError(400, "New password must be at least 10 characters.");
    setSetting(db, "admin_hash", A.hashPassword(next));
    A.clearOtherSessions(db, ctx.session.tokenHash);
    audit(db, "password.changed", "");
    return { ok: true };
  }, { admin: true });

  /* ===== admin: overview ===== */
  add("GET", "/api/admin/stats", (ctx) => {
    const v = db.prepare("SELECT COUNT(*) AS n, COUNT(DISTINCT supporter_key) AS s, COALESCE(SUM(verified_amount_paise),0) AS t FROM payments WHERE status='verified'").get();
    const pendingPayments = db.prepare("SELECT COUNT(*) AS c FROM payments WHERE status='pending'").get().c;
    const pendingMessages = db.prepare("SELECT COUNT(*) AS c FROM messages m JOIN payments p ON p.id=m.payment_id WHERE m.status='pending' AND p.status != 'rejected'").get().c;
    const tz = Math.max(-840, Math.min(840, parseInt(ctx.url.searchParams.get("tz"), 10) || 0)); // minutes, as Date.getTimezoneOffset()
    const since = new Date(Date.now() - 15 * 86400e3).toISOString();
    const rows = db.prepare("SELECT verified_amount_paise AS a, verified_at AS at FROM payments WHERE status='verified' AND verified_at >= ?").all(since);
    const dayKey = (ms) => new Date(ms - tz * 60e3).toISOString().slice(0, 10);
    const days = [];
    for (let i = 13; i >= 0; i--) days.push({ day: dayKey(Date.now() - i * 86400e3), total: 0, count: 0 });
    rows.forEach((r) => { const d = days.find((x) => x.day === dayKey(new Date(r.at).getTime())); if (d) { d.total += r.a / 100; d.count++; } });
    return { verifiedPayments: v.n, verifiedSupporters: v.s, verifiedTotal: v.t / 100, pendingPayments, pendingMessages, goals: goals(db), days, showTotal: !!getSetting(db, "showTotal", false) };
  }, { admin: true });
  add("GET", "/api/admin/audit", () => db.prepare("SELECT at, action, detail FROM audit ORDER BY id DESC LIMIT 40").all(), { admin: true });

  /* ===== admin: payments ===== */
  const payRow = (r) => ({
    id: r.id, receipt: r.receipt, source: r.source, name: r.display_name, realName: r.real_name, anonymous: !!r.anonymous,
    amount: r.amount_paise / 100, verifiedAmount: rupees(r.verified_amount_paise), utr: r.utr, status: r.status, note: r.note,
    createdAt: r.created_at, verifiedAt: r.verified_at, message: r.mbody ? { id: r.mid, body: r.mbody, status: r.mstatus } : null,
  });
  add("GET", "/api/admin/payments", (ctx) => {
    const sp = ctx.url.searchParams, status = sp.get("status") || "all", q = clean(sp.get("q"), 60);
    const where = [], args = [];
    if (["pending", "verified", "rejected"].includes(status)) { where.push("p.status = ?"); args.push(status); }
    if (q) { where.push("(p.display_name LIKE ? OR p.real_name LIKE ? OR p.receipt LIKE ? OR p.utr LIKE ?)"); args.push(...Array(4).fill(`%${q}%`)); }
    const limit = Math.min(200, parseInt(sp.get("limit"), 10) || 100), offset = Math.max(0, parseInt(sp.get("offset"), 10) || 0);
    const rows = db.prepare(`SELECT p.*, m.id AS mid, m.body AS mbody, m.status AS mstatus FROM payments p LEFT JOIN messages m ON m.payment_id = p.id
      ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY CASE p.status WHEN 'pending' THEN 0 ELSE 1 END, p.created_at DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
    return rows.map(payRow);
  }, { admin: true });

  add("POST", "/api/admin/payments", (ctx) => { // manual entry (cash, other channels): verified immediately
    const b = ctx.body || {};
    const anonymous = b.anonymous === true, name = clean(b.name, 40);
    if (!anonymous && name.length < 2) throw new HttpError(400, "Enter a name (2+ characters) or tick anonymous.");
    const paise = amountToPaise(b.amount, { min: 0.01, max: 10000000 });
    const message = clean(b.message, 240), receipt = receiptCode(), t = nowIso();
    const id = tx(db, () => {
      const info = db.prepare(`INSERT INTO payments(receipt, source, supporter_key, display_name, real_name, anonymous, amount_paise, verified_amount_paise, status, note, created_at, verified_at, reviewed_by)
        VALUES(?, 'manual', ?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?, 'admin')`)
        .run(receipt, anonymous ? "anon:" + receipt : name.toLowerCase(), anonymous ? "Anonymous" : name, name, anonymous ? 1 : 0, paise, paise, clean(b.note, 200), t, t);
      if (message) db.prepare("INSERT INTO messages(payment_id, body, status, reviewed_at) VALUES(?, ?, 'approved', ?)").run(info.lastInsertRowid, message, t);
      return info.lastInsertRowid;
    });
    audit(db, "payment.manual", `${receipt} ₹${paise / 100}`);
    return { ok: true, id, receipt };
  }, { admin: true });

  add("POST", "/api/admin/payments/:id/verify", (ctx) => {
    const p = need(getPay(toInt(ctx.params.id)));
    const b = ctx.body || {};
    const paise = b.amount == null || b.amount === "" ? p.amount_paise : amountToPaise(b.amount, { min: 0.01, max: 10000000 });
    db.prepare("UPDATE payments SET status='verified', verified_amount_paise=?, verified_at=?, reviewed_by='admin', note='' WHERE id=?").run(paise, nowIso(), p.id);
    audit(db, "payment.verify", `${p.receipt} ₹${paise / 100}`);
    return { ok: true };
  }, { admin: true });
  add("POST", "/api/admin/payments/:id/reject", (ctx) => {
    const p = need(getPay(toInt(ctx.params.id)));
    db.prepare("UPDATE payments SET status='rejected', verified_amount_paise=NULL, verified_at=NULL, reviewed_by='admin', note=? WHERE id=?").run(clean((ctx.body || {}).note, 200), p.id);
    audit(db, "payment.reject", p.receipt);
    return { ok: true };
  }, { admin: true });
  add("POST", "/api/admin/payments/:id/reopen", (ctx) => {
    const p = need(getPay(toInt(ctx.params.id)));
    db.prepare("UPDATE payments SET status='pending', verified_amount_paise=NULL, verified_at=NULL, note='' WHERE id=?").run(p.id);
    audit(db, "payment.reopen", p.receipt);
    return { ok: true };
  }, { admin: true });
  add("DELETE", "/api/admin/payments/:id", (ctx) => {
    const p = need(getPay(toInt(ctx.params.id)));
    db.prepare("DELETE FROM payments WHERE id = ?").run(p.id);
    audit(db, "payment.delete", p.receipt);
    return { ok: true };
  }, { admin: true });

  add("GET", "/api/admin/export.csv", (ctx) => {
    const cell = (v) => { let s = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const rows = db.prepare("SELECT * FROM payments ORDER BY id").all();
    const head = ["id", "receipt", "status", "source", "name_typed", "name_shown", "claimed_inr", "verified_inr", "utr", "created_at", "verified_at", "note"];
    const lines = [head.join(",")].concat(rows.map((r) => [r.id, r.receipt, r.status, r.source, r.real_name, r.display_name, r.amount_paise / 100, rupees(r.verified_amount_paise), r.utr, r.created_at, r.verified_at, r.note].map(cell).join(",")));
    ctx.res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="hangerplayz-payments.csv"', "Cache-Control": "no-store" });
    ctx.res.end("﻿" + lines.join("\r\n"));
    return HANDLED;
  }, { admin: true });

  /* ===== admin: messages ===== */
  add("GET", "/api/admin/messages", (ctx) => {
    const status = ctx.url.searchParams.get("status") || "pending";
    const rows = db.prepare(`SELECT m.id, m.body, m.status, p.display_name, p.real_name, p.status AS pstatus, p.receipt, p.amount_paise, p.created_at
      FROM messages m JOIN payments p ON p.id = m.payment_id ${["pending", "approved", "rejected"].includes(status) ? "WHERE m.status = ?" : "WHERE ? = ?"}
      ORDER BY p.created_at DESC LIMIT 200`).all(...(["pending", "approved", "rejected"].includes(status) ? [status] : ["a", "a"]));
    return rows.map((r) => ({ id: r.id, body: r.body, status: r.status, name: r.display_name, realName: r.real_name, paymentStatus: r.pstatus, receipt: r.receipt, amount: r.amount_paise / 100, createdAt: r.created_at }));
  }, { admin: true });
  add("POST", "/api/admin/messages/:id", (ctx) => {
    const status = (ctx.body || {}).status;
    if (!["pending", "approved", "rejected"].includes(status)) throw new HttpError(400, "Invalid status.");
    const r = db.prepare("UPDATE messages SET status = ?, reviewed_at = ? WHERE id = ?").run(status, nowIso(), toInt(ctx.params.id));
    if (!r.changes) throw new HttpError(404, "Not found.");
    audit(db, "message." + status, "#" + ctx.params.id);
    return { ok: true };
  }, { admin: true });

  /* ===== admin: settings & updates ===== */
  add("GET", "/api/admin/settings", () => {
    const lim = limits(db), ann = getSetting(db, "announcement", { enabled: false, text: "" });
    return { milestones: goals(db), socials: getSetting(db, "socials", null), announcement: ann, limits: lim, showTotal: !!getSetting(db, "showTotal", false) };
  }, { admin: true });
  add("PUT", "/api/admin/settings", (ctx) => {
    const v = validateSettings(ctx.body || {});
    tx(db, () => Object.keys(v).forEach((k) => setSetting(db, k, v[k])));
    audit(db, "settings.update", Object.keys(v).join(","));
    return { ok: true, saved: Object.keys(v) };
  }, { admin: true });

  const updRow = (b) => {
    const title = clean(b.title, 100), tag = clean(b.tag || "News", 20);
    if (!title) throw new HttpError(400, "Title is required.");
    return { tag, title, body: clean(b.body, 400), visible: b.visible === false ? 0 : 1 };
  };
  add("GET", "/api/admin/updates", () => db.prepare("SELECT id, tag, title, body, visible, published_at AS date FROM updates ORDER BY published_at DESC, id DESC").all(), { admin: true });
  add("POST", "/api/admin/updates", (ctx) => {
    const u = updRow(ctx.body || {});
    const info = db.prepare("INSERT INTO updates(tag, title, body, visible, published_at) VALUES(?,?,?,?,?)").run(u.tag, u.title, u.body, u.visible, nowIso());
    audit(db, "update.create", u.title);
    return { ok: true, id: info.lastInsertRowid };
  }, { admin: true });
  add("PUT", "/api/admin/updates/:id", (ctx) => {
    const u = updRow(ctx.body || {});
    const r = db.prepare("UPDATE updates SET tag=?, title=?, body=?, visible=? WHERE id=?").run(u.tag, u.title, u.body, u.visible, toInt(ctx.params.id));
    if (!r.changes) throw new HttpError(404, "Not found.");
    audit(db, "update.edit", u.title);
    return { ok: true };
  }, { admin: true });
  add("DELETE", "/api/admin/updates/:id", (ctx) => {
    const r = db.prepare("DELETE FROM updates WHERE id = ?").run(toInt(ctx.params.id));
    if (!r.changes) throw new HttpError(404, "Not found.");
    audit(db, "update.delete", "#" + ctx.params.id);
    return { ok: true };
  }, { admin: true });

  /* ===== dispatcher ===== */
  async function dispatch(ctx) {
    const path = ctx.url.pathname;
    let pathMatched = false;
    for (const r of routes) {
      const m = r.re.exec(path);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== ctx.req.method) continue;
      try {
        if (r.limit && !r.limit.take(ctx.ip)) { ctx.res.setHeader("Retry-After", String(r.limit.retryAfter(ctx.ip))); throw new HttpError(429, "Too many requests. Please wait a moment and try again."); }
        ctx.params = {}; r.keys.forEach((k, i) => (ctx.params[k] = decodeURIComponent(m[i + 1])));
        if (r.admin) {
          ctx.session = A.getSession(db, ctx.req);
          if (!ctx.session) throw new HttpError(401, "Please sign in.");
          if (ctx.req.method !== "GET" && !safeEqual(ctx.req.headers["x-hp-csrf"] || "", ctx.session.csrf)) throw new HttpError(403, "Security check failed. Reload the page and try again.");
        }
        if (ctx.req.method !== "GET" && ctx.req.method !== "DELETE" && !r.raw && ctx.raw && ctx.raw.length) {
          if (!/^application\/json/i.test(ctx.req.headers["content-type"] || "")) throw new HttpError(415, "Content-Type must be application/json.");
          try { ctx.body = JSON.parse(ctx.raw.toString("utf8")); } catch { throw new HttpError(400, "Invalid JSON."); }
        }
        const out = await r.fn(ctx);
        return out === HANDLED ? { handled: true } : { status: 200, body: out };
      } catch (e) {
        if (e instanceof HttpError) return { status: e.status, body: { error: e.message } };
        console.error("[api error]", ctx.req.method, path, e);
        return { status: 500, body: { error: "Something went wrong on the server." } };
      }
    }
    return pathMatched ? { status: 405, body: { error: "Method not allowed." } } : { status: 404, body: { error: "Not found." } };
  }
  return { dispatch, HttpError };
}

module.exports = { createApi, HttpError, clean };
