/* Backend tests: spawn a real server on a temp database and exercise the HTTP API.
   Run: node --test tests/server.test.js                                                  */
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PASS = "test-admin-pass-123";
const procs = [];
function start(port, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hp-test-"));
  const p = spawn(process.execPath, [path.join(__dirname, "../server/server.js")], {
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DATA_DIR: dir, ADMIN_PASSWORD: PASS, ...env }, stdio: ["ignore", "pipe", "pipe"],
  });
  procs.push({ p, dir });
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("server did not start")), 8000);
    p.stdout.on("data", (d) => { if (String(d).includes("HangerPlayz running")) { clearTimeout(t); res("http://127.0.0.1:" + port); } });
    p.on("exit", (c) => rej(new Error("server exited " + c)));
  });
}
async function call(base, method, url, { body, cookie, csrf, raw, headers } = {}) {
  const h = { ...(headers || {}) };
  if (body !== undefined || raw !== undefined) h["Content-Type"] = h["Content-Type"] || "application/json";
  if (cookie) h.Cookie = cookie;
  if (csrf) h["X-HP-CSRF"] = csrf;
  const r = await fetch(base + url, { method, headers: h, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text, headers: r.headers };
}
let BASE, admin; // admin = {cookie, csrf}
const A = (m, u, b) => call(BASE, m, u, { body: b, cookie: admin.cookie, csrf: admin.csrf });
let utrCounter = 100000000000;
const utr = () => String(utrCounter++);
const claim = (o = {}) => call(BASE, "POST", "/api/claims", { body: { name: "Alice", amount: 100, utr: utr(), message: "", anonymous: false, ...o } });

before(async () => {
  BASE = await start(18101, { CLAIM_LIMIT_PER_HOUR: "500" });
  const r = await call(BASE, "POST", "/api/admin/login", { body: { password: PASS } });
  assert.equal(r.status, 200);
  admin = { cookie: r.headers.get("set-cookie").split(";")[0], csrf: r.json.csrf };
});
after(() => { procs.forEach(({ p, dir }) => { p.kill(); fs.rmSync(dir, { recursive: true, force: true }); }); });

test("public endpoints start empty and honest", async () => {
  assert.deepEqual((await call(BASE, "GET", "/api/leaderboard")).json, []);
  assert.deepEqual((await call(BASE, "GET", "/api/recent")).json, []);
  assert.deepEqual((await call(BASE, "GET", "/api/wall")).json, []);
  assert.deepEqual((await call(BASE, "GET", "/api/milestones")).json, { verifiedSupporters: 0, goals: [10, 25, 50, 100, 250, 500] });
  assert.deepEqual((await call(BASE, "GET", "/api/updates")).json, []);
});

test("claim validation rejects bad input", async () => {
  assert.equal((await claim({ utr: "123" })).status, 400);
  assert.equal((await claim({ utr: "12345678901a" })).status, 400);
  assert.equal((await claim({ amount: -5 })).status, 400);
  assert.equal((await claim({ amount: 0 })).status, 400);
  assert.equal((await claim({ amount: "abc" })).status, 400);
  assert.equal((await claim({ amount: 50001 })).status, 400);
  assert.equal((await claim({ amount: 1.234 })).status, 400);
  assert.equal((await claim({ name: "A" })).status, 400);
  assert.equal((await claim({ name: "", anonymous: false })).status, 400);
  const r = await call(BASE, "POST", "/api/claims", { raw: "name=x", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  assert.equal(r.status, 415, "form posts are refused (CSRF hardening)");
});

test("a claim is PENDING and never public until verified", async () => {
  const u = utr();
  const c = await claim({ name: "Pending Pat", amount: 250, utr: u, message: "hello from pat" });
  assert.equal(c.status, 200); assert.equal(c.json.status, "pending"); assert.match(c.json.receipt, /^HP-[A-Z2-9]{8}$/);
  assert.deepEqual((await call(BASE, "GET", "/api/leaderboard")).json, []);
  assert.deepEqual((await call(BASE, "GET", "/api/recent")).json, []);
  assert.deepEqual((await call(BASE, "GET", "/api/wall")).json, []);
  assert.equal((await call(BASE, "GET", "/api/milestones")).json.verifiedSupporters, 0);
  const s = await call(BASE, "GET", "/api/claims/" + c.json.receipt);
  assert.equal(s.json.status, "pending"); assert.equal(s.json.amount, 250);
  const dup = await claim({ utr: u });
  assert.equal(dup.status, 409, "duplicate UTR refused");
  assert.equal((await call(BASE, "GET", "/api/claims/HP-AAAAAAAA")).status, 404);
  assert.equal((await call(BASE, "GET", "/api/claims/bad")).status, 400);
});

test("admin endpoints require login, session cookie and CSRF header", async () => {
  assert.equal((await call(BASE, "GET", "/api/admin/payments")).status, 401);
  assert.equal((await call(BASE, "GET", "/api/admin/stats")).status, 401);
  assert.equal((await call(BASE, "POST", "/api/admin/payments/1/verify", { body: {} })).status, 401);
  assert.equal((await call(BASE, "POST", "/api/admin/payments/1/verify", { body: {}, cookie: admin.cookie })).status, 403, "missing CSRF header");
  assert.equal((await call(BASE, "POST", "/api/admin/payments/1/verify", { body: {}, cookie: admin.cookie, csrf: "wrong" })).status, 403);
  const bad = await call(BASE, "POST", "/api/admin/login", { body: { password: "nope" } });
  assert.equal(bad.status, 401);
  const ok = await call(BASE, "POST", "/api/admin/login", { body: { password: PASS } });
  const sc = ok.headers.get("set-cookie");
  assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/);
});

test("verification flow: verify -> leaderboard/recent/milestones update; wall needs approved message", async () => {
  const c = await claim({ name: "Bob", amount: 300, message: "love the mods" });
  const list = (await A("GET", "/api/admin/payments?status=pending")).json;
  const row = list.find((p) => p.receipt === c.json.receipt);
  assert.ok(row); assert.equal(row.message.status, "pending");
  assert.equal((await A("POST", `/api/admin/payments/${row.id}/verify`, { amount: 300 })).status, 200);
  const lb = (await call(BASE, "GET", "/api/leaderboard")).json;
  assert.equal(lb[0].name, "Bob"); assert.equal(lb[0].total, 300); assert.equal(lb[0].message, "", "unapproved message hidden");
  assert.equal((await call(BASE, "GET", "/api/recent")).json[0].name, "Bob");
  assert.equal((await call(BASE, "GET", "/api/milestones")).json.verifiedSupporters, 1);
  assert.deepEqual((await call(BASE, "GET", "/api/wall")).json, [], "message not approved yet");
  assert.equal((await call(BASE, "GET", "/api/claims/" + c.json.receipt)).json.status, "verified");
  await A("POST", `/api/admin/messages/${row.message.id}`, { status: "approved" });
  const wall = (await call(BASE, "GET", "/api/wall")).json;
  assert.equal(wall[0].message, "love the mods"); assert.equal(wall[0].name, "Bob");
  assert.equal((await call(BASE, "GET", "/api/leaderboard")).json[0].message, "love the mods");
  // un-verifying removes everything again
  await A("POST", `/api/admin/payments/${row.id}/reopen`);
  assert.deepEqual((await call(BASE, "GET", "/api/wall")).json, []);
  assert.deepEqual((await call(BASE, "GET", "/api/leaderboard")).json, []);
  await A("POST", `/api/admin/payments/${row.id}/verify`, {});
});

test("admin can verify with a corrected amount; reject hides and shows reason", async () => {
  const c = await claim({ name: "Carol", amount: 500 });
  const id = (await A("GET", "/api/admin/payments?q=" + c.json.receipt)).json[0].id;
  await A("POST", `/api/admin/payments/${id}/verify`, { amount: 450 });
  assert.equal((await call(BASE, "GET", "/api/claims/" + c.json.receipt)).json.verifiedAmount, 450);
  assert.equal((await call(BASE, "GET", "/api/leaderboard")).json.find((r) => r.name === "Carol").total, 450);
  const d = await claim({ name: "Dan", amount: 40 });
  const did = (await A("GET", "/api/admin/payments?q=" + d.json.receipt)).json[0].id;
  await A("POST", `/api/admin/payments/${did}/reject`, { note: "No matching transaction" });
  const s = (await call(BASE, "GET", "/api/claims/" + d.json.receipt)).json;
  assert.equal(s.status, "rejected"); assert.equal(s.reason, "No matching transaction");
  assert.ok(!(await call(BASE, "GET", "/api/leaderboard")).json.some((r) => r.name === "Dan"));
});

test("leaderboard groups the same supporter (case-insensitive), ranks by total, keeps anonymous separate", async () => {
  const mk = async (o) => { const c = await claim(o); const id = (await A("GET", "/api/admin/payments?q=" + c.json.receipt)).json[0].id; await A("POST", `/api/admin/payments/${id}/verify`, {}); };
  await mk({ name: "Zed", amount: 100 }); await mk({ name: "zed", amount: 200 });
  await mk({ name: "Yara", amount: 250 });
  await mk({ anonymous: true, name: "Secret Sam", amount: 900 }); await mk({ anonymous: true, name: "Other", amount: 10 });
  const lb = (await call(BASE, "GET", "/api/leaderboard")).json;
  const zed = lb.find((r) => r.name.toLowerCase() === "zed");
  assert.equal(zed.total, 300); assert.equal(zed.donations, 2);
  assert.equal(lb[0].name, "Anonymous"); assert.equal(lb[0].total, 900);
  assert.equal(lb.filter((r) => r.name === "Anonymous").length, 2, "each anonymous payment is its own row");
  assert.ok(!JSON.stringify(lb).includes("Secret Sam"), "real name of anonymous supporter never leaks");
  assert.ok(lb.every((r, i) => i === 0 || lb[i - 1].total >= r.total));
  assert.ok(!JSON.stringify(await call(BASE, "GET", "/api/recent")).includes("Secret Sam"));
  const adminRow = (await A("GET", "/api/admin/payments?q=Secret")).json[0];
  assert.equal(adminRow.realName, "Secret Sam", "admin can still see who it was");
  assert.ok(lb.every((r) => r.rank >= 1));
});

test("manual payment (cash/other) is verified immediately; delete removes it", async () => {
  const r = await A("POST", "/api/admin/payments", { name: "Cash Casey", amount: 77, message: "thanks!" });
  assert.equal(r.status, 200);
  assert.ok((await call(BASE, "GET", "/api/leaderboard")).json.some((x) => x.name === "Cash Casey"));
  assert.ok((await call(BASE, "GET", "/api/wall")).json.some((x) => x.name === "Cash Casey"), "admin-entered message is pre-approved");
  await A("DELETE", `/api/admin/payments/${r.json.id}`);
  assert.ok(!(await call(BASE, "GET", "/api/leaderboard")).json.some((x) => x.name === "Cash Casey"));
  assert.equal((await A("POST", "/api/admin/payments", { name: "X", amount: 5 })).status, 400);
});

test("stats endpoint reports real numbers", async () => {
  const s = (await A("GET", "/api/admin/stats?tz=-330")).json;
  assert.ok(s.verifiedPayments >= 5); assert.ok(s.pendingPayments >= 1); assert.equal(s.days.length, 14);
  assert.ok(Math.abs(s.days.reduce((a, d) => a + d.total, 0) - s.verifiedTotal) < 0.001, "daily chart adds up to total");
});

test("settings: milestones/socials/announcement/limits validated and published", async () => {
  assert.equal((await A("PUT", "/api/admin/settings", { milestones: [5, 3, 3, 20] })).status, 200);
  const m = (await call(BASE, "GET", "/api/milestones")).json;
  assert.deepEqual(m.goals, [3, 5, 20]);
  assert.equal((await A("PUT", "/api/admin/settings", { milestones: [0] })).status, 400);
  assert.equal((await A("PUT", "/api/admin/settings", { milestones: ["x"] })).status, 400);
  const bad = await A("PUT", "/api/admin/settings", { socials: [{ id: "x", name: "X", url: "javascript:alert(1)" }] });
  assert.equal(bad.status, 400, "javascript: URLs refused");
  assert.equal((await A("PUT", "/api/admin/settings", { socials: [{ id: "discord", name: "Discord", handle: "Join", blurb: "Chat", url: "https://discord.gg/abc" }] })).status, 200);
  assert.equal((await A("PUT", "/api/admin/settings", { announcement: { enabled: true, text: "New mod out!" } })).status, 200);
  assert.equal((await A("PUT", "/api/admin/settings", { limits: { min: 5, max: 1000 } })).status, 200);
  const cfg = (await call(BASE, "GET", "/api/config")).json;
  assert.equal(cfg.socials[0].url, "https://discord.gg/abc"); assert.equal(cfg.announcement.text, "New mod out!");
  assert.deepEqual(cfg.payment, { minAmount: 5, maxAmount: 1000 });
  assert.equal((await claim({ amount: 4 })).status, 400, "new minimum enforced by server");
  assert.equal((await claim({ amount: 1001 })).status, 400);
  assert.equal((await A("PUT", "/api/admin/settings", { limits: { min: 1, max: 50000 } })).status, 200);
  assert.equal((await A("PUT", "/api/admin/settings", { showTotal: true })).status, 200);
  assert.equal(typeof (await call(BASE, "GET", "/api/milestones")).json.totalRaised, "number");
  await A("PUT", "/api/admin/settings", { showTotal: false });
  assert.equal("totalRaised" in (await call(BASE, "GET", "/api/milestones")).json, false, "total hidden by default");
});

test("latest updates CRUD with visibility", async () => {
  const c = await A("POST", "/api/admin/updates", { tag: "Mod", title: "Shiny mod v1", body: "Out now" });
  assert.equal(c.status, 200);
  assert.equal((await call(BASE, "GET", "/api/updates")).json[0].title, "Shiny mod v1");
  await A("PUT", `/api/admin/updates/${c.json.id}`, { tag: "Mod", title: "Shiny mod v1", body: "Out now", visible: false });
  assert.deepEqual((await call(BASE, "GET", "/api/updates")).json, []);
  await A("DELETE", `/api/admin/updates/${c.json.id}`);
  assert.equal((await A("GET", "/api/admin/updates")).json.length, 0);
  assert.equal((await A("POST", "/api/admin/updates", { title: "" })).status, 400);
});

test("CSV export neutralises spreadsheet formulas", async () => {
  await claim({ name: "=HYPERLINK(\"http://x\")", amount: 10 });
  const r = await call(BASE, "GET", "/api/admin/export.csv", { cookie: admin.cookie });
  assert.equal(r.status, 200); assert.match(r.headers.get("content-type"), /text\/csv/);
  assert.ok(r.text.includes("\"'=HYPERLINK"), "leading = is neutralised");
  assert.equal((await call(BASE, "GET", "/api/admin/export.csv")).status, 401);
});

test("messages moderation list + invalid status", async () => {
  await claim({ name: "Mo", amount: 20, message: "pending message" });
  const pend = (await A("GET", "/api/admin/messages?status=pending")).json;
  assert.ok(pend.some((m) => m.body === "pending message"));
  assert.equal((await A("POST", `/api/admin/messages/${pend[0].id}`, { status: "bogus" })).status, 400);
  assert.equal((await A("POST", "/api/admin/messages/999999", { status: "approved" })).status, 404);
});

test("message text is stored as plain text, control/bidi chars stripped, length capped", async () => {
  const c = await claim({ name: "Xss", amount: 20, message: "<script>alert(1)</script>‮ evil " + "a".repeat(400) });
  const row = (await A("GET", "/api/admin/payments?q=" + c.json.receipt)).json[0];
  assert.ok(row.message.body.startsWith("<script>"), "kept verbatim (frontend renders with textContent)");
  assert.ok(!row.message.body.includes("‮")); assert.ok(row.message.body.length <= 240);
});

test("password change works and old sessions elsewhere are revoked", async () => {
  const other = await call(BASE, "POST", "/api/admin/login", { body: { password: PASS } });
  const otherCookie = other.headers.get("set-cookie").split(";")[0];
  assert.equal((await A("POST", "/api/admin/password", { current: "wrong", next: "another-long-pass-1" })).status, 403);
  assert.equal((await A("POST", "/api/admin/password", { current: PASS, next: "short" })).status, 400);
  assert.equal((await A("POST", "/api/admin/password", { current: PASS, next: "another-long-pass-1" })).status, 200);
  assert.equal((await call(BASE, "GET", "/api/admin/me", { cookie: otherCookie })).status, 401, "other session revoked");
  assert.equal((await call(BASE, "GET", "/api/admin/me", { cookie: admin.cookie })).status, 200, "this session kept");
  assert.equal((await call(BASE, "POST", "/api/admin/login", { body: { password: PASS } })).status, 401);
  assert.equal((await call(BASE, "POST", "/api/admin/login", { body: { password: "another-long-pass-1" } })).status, 200);
  const out = await A("POST", "/api/admin/logout");
  assert.equal(out.status, 200);
  assert.equal((await call(BASE, "GET", "/api/admin/me", { cookie: admin.cookie })).status, 401, "logout destroys session");
});

test("static serving is whitelisted; no source/db exposure; security headers present", async () => {
  for (const p of ["/server/server.js", "/server/db.js", "/data/hangerplayz.db", "/tests/server.test.js", "/package.json", "/.env.example", "/css/../server/db.js", "/%2e%2e/package.json"]) {
    const r = await call(BASE, "GET", p); assert.equal(r.status, 404, p + " must not be served");
  }
  const idx = await call(BASE, "GET", "/");
  assert.equal(idx.status, 200); assert.match(idx.text, /HangerPlayz/);
  assert.match(idx.headers.get("content-security-policy"), /script-src 'self'/);
  assert.equal(idx.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await call(BASE, "GET", "/assets/images/upi-qr.png")).status, 200);
});

test("QR image is served byte-identical to the original", async () => {
  const r = await fetch(BASE + "/assets/images/upi-qr.png");
  const got = Buffer.from(await r.arrayBuffer());
  const orig = fs.readFileSync(path.join(__dirname, "../assets/images/upi-qr.png"));
  assert.ok(got.equals(orig));
});

test("rate limits: payment submissions and logins", async () => {
  const b = await start(18102, { CLAIM_LIMIT_PER_HOUR: "3" });
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await call(b, "POST", "/api/claims", { body: { name: "Rate", amount: 10, utr: String(200000000000 + i) } })).status);
  assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  const logins = [];
  for (let i = 0; i < 10; i++) logins.push((await call(b, "POST", "/api/admin/login", { body: { password: "wrong" } })).status);
  assert.equal(logins.filter((s) => s === 429).length, 2, "after 8 attempts login is throttled");
});

test("Razorpay webhook: signature enforced, auto-verifies matching claim, idempotent, flags mismatches", async () => {
  const SECRET = "whsec_test_secret";
  const b = await start(18103, { RAZORPAY_WEBHOOK_SECRET: SECRET, CLAIM_LIMIT_PER_HOUR: "100" });
  const sign = (body) => crypto.createHmac("sha256", SECRET).update(body).digest("hex");
  const hook = (evt, sig) => { const raw = JSON.stringify(evt); return call(b, "POST", "/api/webhooks/razorpay", { raw, headers: { "x-razorpay-signature": sig === undefined ? sign(raw) : sig } }); };
  const evt = (id, amountPaise, rrn, notes) => ({ event: "payment.captured", payload: { payment: { entity: { id, amount: amountPaise, currency: "INR", status: "captured", method: "upi", notes: notes || {}, acquirer_data: { rrn } } } } });

  assert.equal((await hook(evt("pay_1", 10000, "111111111111"), "deadbeef")).status, 400, "bad signature refused");
  assert.equal((await call(b, "GET", "/api/leaderboard")).json.length, 0, "unsigned event had no effect");

  const c = await call(b, "POST", "/api/claims", { body: { name: "Gwen", amount: 100, utr: "111111111111", message: "hi" } });
  assert.equal((await call(b, "GET", "/api/claims/" + c.json.receipt)).json.status, "pending");
  const r1 = await hook(evt("pay_1", 10000, "111111111111"));
  assert.equal(r1.status, 200); assert.equal(r1.json.verified, c.json.receipt);
  assert.equal((await call(b, "GET", "/api/claims/" + c.json.receipt)).json.status, "verified");
  assert.equal((await call(b, "GET", "/api/leaderboard")).json[0].name, "Gwen");
  assert.equal((await hook(evt("pay_1", 10000, "111111111111"))).json.duplicate, true, "replay is idempotent");
  assert.equal((await call(b, "GET", "/api/leaderboard")).json[0].total, 100);

  const c2 = await call(b, "POST", "/api/claims", { body: { name: "Hal", amount: 500, utr: "222222222222" } });
  const r2 = await hook(evt("pay_2", 10000, "222222222222"));
  assert.equal(r2.json.flagged, true, "amount mismatch is not auto-verified");
  assert.equal((await call(b, "GET", "/api/claims/" + c2.json.receipt)).json.status, "pending");

  const r3 = await hook(evt("pay_3", 25000, "333333333333", { name: "Ira", message: "gateway msg" }));
  assert.ok(r3.json.created);
  const lb = (await call(b, "GET", "/api/leaderboard")).json;
  assert.equal(lb[0].name, "Ira"); assert.equal(lb[0].total, 250);
  assert.deepEqual((await call(b, "GET", "/api/wall")).json, [], "gateway messages still need moderation");
  assert.equal((await hook({ event: "payment.failed", payload: {} })).json.ignored, true);
  // not configured => endpoint does not exist
  assert.equal((await call(BASE, "POST", "/api/webhooks/razorpay", { raw: "{}" })).status, 404);
});
