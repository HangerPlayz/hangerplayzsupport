#!/usr/bin/env node
/* HangerPlayz server: serves the website AND the API from one process.
   Usage:  node server/server.js            (start)
           node server/server.js --reset-admin-password   (print a fresh admin password)   */
const http = require("http");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const CFG = require("./config");
const DB = require("./db");
const A = require("./auth");
const { createApi } = require("./api");

const db = DB.open(CFG.DATA_DIR);

/* ---------- admin password bootstrap ---------- */
function setAdminPassword(pw) { DB.setSetting(db, "admin_hash", A.hashPassword(pw)); db.exec("DELETE FROM sessions"); }
if (process.argv.includes("--reset-admin-password")) {
  const pw = A.randomPassword(); setAdminPassword(pw); DB.audit(db, "password.reset", "cli");
  console.log("\n  New admin password:  " + pw + "\n  (sign in at /admin.html, then change it in Settings)\n");
  process.exit(0);
}
if (!DB.getSetting(db, "admin_hash", "")) {
  const pw = CFG.ADMIN_PASSWORD || A.randomPassword();
  setAdminPassword(pw);
  console.log("\n  ┌─ First run ─────────────────────────────────────────────┐");
  if (CFG.ADMIN_PASSWORD) console.log("  │ Admin password set from the ADMIN_PASSWORD variable.");
  else console.log("  │ Admin password (shown once):  " + pw + "\n  │ Lost it? run:  node server/server.js --reset-admin-password");
  console.log("  └──────────────────────────────────────────────────────────┘\n");
}

const api = createApi(db);

/* ---------- static files (whitelist: never expose server/, data/, tests/, dotfiles) ---------- */
const PUBLIC_DIRS = ["css", "js", "assets"];
const PUBLIC_FILES = ["index.html", "admin.html"];
const TYPES = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".json": "application/json", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp", ".jpg": "image/jpeg",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2", ".mp3": "audio/mpeg", ".txt": "text/plain; charset=utf-8",
};
const COMPRESSIBLE = /^(text\/|application\/json|image\/svg)/;

function securityHeaders(res, secure) {
  res.setHeader("Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; " +
    "img-src 'self' data:; connect-src 'self'; media-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (secure) res.setHeader("Strict-Transport-Security", "max-age=15552000");
}

function serveStatic(req, res, pathname) {
  if (pathname === "/") pathname = "/index.html";
  if (pathname === "/admin") pathname = "/admin.html";
  let rel;
  try { rel = decodeURIComponent(pathname).replace(/^\/+/, ""); } catch { return notFound(res); }
  const top = rel.split("/")[0];
  if (!(PUBLIC_FILES.includes(rel) || (PUBLIC_DIRS.includes(top) && rel.includes("/")))) return notFound(res);
  const file = path.resolve(CFG.ROOT, rel);
  if (!file.startsWith(CFG.ROOT + path.sep) || path.basename(file).startsWith(".")) return notFound(res);
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return notFound(res);
    const type = TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
    const etag = `W/"${st.size}-${Math.floor(st.mtimeMs)}"`;
    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", type.startsWith("text/html") ? "no-cache" : "public, max-age=300");
    res.setHeader("Content-Type", type);
    if (req.headers["if-none-match"] === etag) { res.writeHead(304); return res.end(); }
    const wantGzip = COMPRESSIBLE.test(type) && /\bgzip\b/.test(req.headers["accept-encoding"] || "");
    if (wantGzip) { res.setHeader("Content-Encoding", "gzip"); res.setHeader("Vary", "Accept-Encoding"); }
    else res.setHeader("Content-Length", st.size);
    res.writeHead(200);
    if (req.method === "HEAD") return res.end();
    const stream = fs.createReadStream(file);
    stream.on("error", () => res.destroy());
    (wantGzip ? stream.pipe(zlib.createGzip()) : stream).pipe(res);
  });
}
function notFound(res) {
  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); res.end("Not found");
}

/* ---------- request handling ---------- */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error("Payload too large"), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
function clientIp(req) {
  if (CFG.TRUST_PROXY) { const f = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim(); if (f) return f; }
  return req.socket.remoteAddress || "unknown";
}
function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(data) });
  res.end(data);
}

const server = http.createServer(async (req, res) => {
  const secure = !!req.socket.encrypted || (CFG.TRUST_PROXY && req.headers["x-forwarded-proto"] === "https");
  securityHeaders(res, secure);
  let url;
  try { url = new URL(req.url, "http://localhost"); } catch { res.writeHead(400); return res.end(); }

  if (url.pathname.startsWith("/api/")) {
    // CORS: only for the public endpoints, and only if CORS_ORIGIN is configured. Admin stays same-origin.
    const isAdmin = url.pathname.startsWith("/api/admin/");
    if (CFG.CORS_ORIGIN && !isAdmin) {
      res.setHeader("Access-Control-Allow-Origin", CFG.CORS_ORIGIN);
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Vary", "Origin");
      if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
    }
    try {
      const raw = ["POST", "PUT", "PATCH"].includes(req.method) ? await readBody(req, 64 * 1024) : Buffer.alloc(0);
      const ctx = { req, res, url, raw, body: null, ip: clientIp(req), secure, params: {}, session: null };
      const out = await api.dispatch(ctx);
      if (!out.handled) sendJson(res, out.status, out.body);
    } catch (e) {
      sendJson(res, e.status || 500, { error: e.status === 413 ? "Request too large." : "Server error." });
    }
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }
  serveStatic(req, res, url.pathname);
});

server.requestTimeout = 15000;
server.headersTimeout = 10000;
server.listen(CFG.PORT, CFG.HOST, () => {
  console.log(`HangerPlayz running → http://${CFG.HOST === "0.0.0.0" ? "localhost" : CFG.HOST}:${CFG.PORT}   (admin: /admin.html)`);
  if (CFG.RAZORPAY_WEBHOOK_SECRET) console.log("Razorpay webhook enabled at /api/webhooks/razorpay");
});
function shutdown() { server.close(() => { try { db.close(); } catch {} process.exit(0); }); setTimeout(() => process.exit(0), 3000).unref(); }
process.on("SIGINT", shutdown); process.on("SIGTERM", shutdown);
