/* Browser end-to-end test against a REAL server on a throw-away database.
   It drives two browsers like real people: a supporter on the public site and the owner in /admin.html,
   and checks that the public pages change by themselves (no reload) after the owner acts.
   Run:  npm i playwright-core   (once)   then   CHROME_PATH=/path/to/chrome node tests/e2e.js          */
const { spawn } = require("node:child_process");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { chromium } = require(process.env.PW_MODULE || "playwright-core");

const ROOT = path.resolve(__dirname, ".."), PORT = 8791, BASE = `http://127.0.0.1:${PORT}`;
const PASS1 = "Test-Admin-Pass-123", PASS2 = "Another-Strong-Pass-456";
const SHOTS = path.join(__dirname, "shots"); fs.mkdirSync(SHOTS, { recursive: true });
let pass = 0, fail = 0; const errors = [];
const ok = (name, cond, extra) => { cond ? pass++ : fail++; console.log((cond ? "PASS " : "FAIL ") + name + (!cond && extra !== undefined ? "  -> " + extra : "")); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let srv;
(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hp-e2e-"));
  srv = spawn(process.execPath, [path.join(ROOT, "server/server.js")], {
    env: { ...process.env, PORT: String(PORT), HOST: "127.0.0.1", DATA_DIR: dataDir, ADMIN_PASSWORD: PASS1, CLAIM_LIMIT_PER_HOUR: "100" }, stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + "/api/health")).ok) break; } catch {} await sleep(150); }

  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox"] });
  async function ctxPage(opts, fastPoll) {
    const ctx = await browser.newContext(opts);
    await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    if (fastPoll) await ctx.route("**/js/config.js", async (r) => { const resp = await r.fetch(); r.fulfill({ response: resp, body: (await resp.text()).replace("pollMs: 20000", "pollMs: 2500") }); });
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE }).catch(() => {});
    const page = await ctx.newPage();
    page.on("console", (m) => { if (m.type() === "error" && !/fonts|ERR_FAILED|ERR_BLOCKED|status of (400|401|409)/.test(m.text() + (m.location().url || ""))) errors.push(m.location().url + " " + m.text()); });
    page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
    return { ctx, page };
  }
  const waitText = (page, sel, re, timeout = 25000) => page.waitForFunction(([s, r]) => new RegExp(r).test((document.querySelector(s) || {}).textContent || ""), [sel, re.source], { timeout }).then(() => true, () => false);
  const txt = async (page, sel) => ((await page.textContent(sel)) || "").replace(/\s+/g, " ").trim();
  const fastPollSanity = fs.readFileSync(path.join(ROOT, "js/config.js"), "utf8").match(/pollMs:\s*(\d+)/);
  ok("default live refresh interval is 30s or faster", fastPollSanity && Number(fastPollSanity[1]) <= 30000, fastPollSanity && fastPollSanity[1]);

  /* ======================= PUBLIC SITE ======================= */
  const { ctx: pubCtx, page: pub } = await ctxPage({ viewport: { width: 1366, height: 820 } }, true);
  await pub.goto(BASE + "/"); await pub.waitForTimeout(2600);
  ok("loader finished", (await pub.$("#loader")) === null);
  ok("hero uses the supplied 3D render", await pub.$eval(".hv-img", (i) => i.complete && i.naturalWidth > 0 && /hero-render/.test(i.src)));
  ok("server online => leaderboard shows honest empty state", /No verified supporters yet/.test(await txt(pub, "#leaderboardBody")));
  ok("recent empty text", /Be the first to support HangerPlayz!/.test(await txt(pub, "#recentBody")));
  ok("wall empty state", /No messages yet/.test(await txt(pub, "#wallBody")));
  ok("milestones start at 0 verified", /^0 verified supporters/.test(await txt(pub, ".ms-count")));
  const soc = await pub.$$eval("#socialGrid a", (a) => a.map((x) => ({ h: x.href, t: x.target, r: x.rel })));
  const want = ["https://modrinth.com/user/HangerPlayz", "https://www.instagram.com/hangerplayz/reels/", "https://youtube.com/@HangerPlayz", "https://www.curseforge.com/members/hangerplayz/projects", "https://discord.gg/zSv4Dt5w7F"];
  ok("5 live social links incl. Discord & CurseForge, exact URLs", want.every((u) => soc.some((s) => s.h === u)), JSON.stringify(soc.map((s) => s.h)));
  ok("social links open safely", soc.every((s) => s.t === "_blank" && /noopener/.test(s.r) && /noreferrer/.test(s.r)));
  ok("QR image byte-identical on the server", Buffer.compare(Buffer.from(await (await fetch(BASE + "/assets/images/upi-qr.png")).arrayBuffer()), fs.readFileSync(path.join(ROOT, "assets/images/upi-qr.png"))) === 0);

  // smooth scrolling is animated, not an instant jump
  await pub.evaluate(() => scrollTo(0, 0)); await pub.waitForTimeout(200);
  await pub.click('#navLinks a[data-nav="milestones"]');
  await pub.waitForTimeout(350); const y1 = await pub.evaluate(() => scrollY);
  await pub.waitForTimeout(350); const y2 = await pub.evaluate(() => scrollY);
  await pub.waitForTimeout(1800); const yEnd = await pub.evaluate(() => scrollY);
  ok(`nav click scrolls smoothly (${Math.round(y1)} -> ${Math.round(y2)} -> ${Math.round(yEnd)})`, y1 > 0 && y1 < yEnd && y2 > y1 && y2 < yEnd + 1);
  ok("lands on the milestones section", Math.abs(await pub.evaluate(() => document.getElementById("milestones").getBoundingClientRect().top)) < 140);
  await pub.click('#navLinks a[data-nav="home"]'); await pub.waitForTimeout(2200);
  ok("back to top via nav", (await pub.evaluate(() => scrollY)) < 5);

  // Quick Help animation + content
  await pub.click("#chatFab"); await pub.waitForTimeout(90);
  const anim = await pub.$eval("#chatWindow", (w) => { const c = getComputedStyle(w); return { name: c.animationName, dur: c.animationDuration }; });
  ok("Quick Help opens with an animation", anim.name !== "none" && parseFloat(anim.dur) > 0.2, JSON.stringify(anim));
  await pub.waitForTimeout(900);
  const delays = await pub.$$eval("#chatBody .chip", (c) => c.slice(0, 5).map((x) => getComputedStyle(x).animationDelay));
  ok("topic chips cascade (staggered delays)", new Set(delays).size >= 4, delays.join(","));
  ok("14 help topics", (await pub.$$("#chatBody .chip")).length === 14);
  await pub.screenshot({ path: path.join(SHOTS, "e2e-chat.png") });
  await pub.click("#chatBody .chip:nth-child(13)"); await pub.waitForTimeout(1700);
  ok("topic answer appears", /Not on this website by itself|verified|server/i.test(await txt(pub, "#chatBody")));
  await pub.click("#chatClose"); await pub.waitForTimeout(500);
  ok("Quick Help closes", await pub.$eval("#chatWindow", (w) => w.hidden));

  // amount selection feeds the confirm form
  await pub.evaluate(() => document.getElementById("support").scrollIntoView());
  await pub.click('.amt[data-amount="150"]');
  ok("preset sets summary", (await txt(pub, "#sumAmount")) === "₹150");
  await pub.fill("#customAmount", "-5"); ok("negative custom amount rejected", /negative/i.test(await txt(pub, "#customError")) && (await txt(pub, "#sumAmount")) === "—");
  await pub.click("#resetAmount"); await pub.click('.amt[data-amount="150"]');

  /* ---- supporter submits a payment claim ---- */
  await pub.evaluate(() => document.getElementById("confirm").scrollIntoView()); await pub.waitForTimeout(500);
  ok("claim form amount prefilled from the chosen amount", (await pub.inputValue("#claimAmount")) === "150");
  await pub.fill("#claimName", "Alice Test"); await pub.fill("#claimUtr", "412345678901"); await pub.fill("#claimMsg", "Love the mods!");
  await pub.fill("#claimUtr", "123"); await pub.click("#claimSubmit");
  ok("short UTR rejected with a clear message", /12 digits/.test(await txt(pub, "#claimError")));
  await pub.fill("#claimUtr", "412345678901"); await pub.click("#claimSubmit");
  ok("claim accepted -> receipt code shown", await waitText(pub, "#receiptCard", /HP-[A-Z2-9]{8}/, 8000));
  const receipt1 = (await txt(pub, "#receiptCard")).match(/HP-[A-Z2-9]{8}/)[0];
  ok("receipt says pending, not verified", /Pending verification/.test(await txt(pub, "#receiptCard")) && !/Verified/.test(await txt(pub, "#receiptCard .status-block")));
  await pub.waitForTimeout(3500);
  ok("PENDING payment does NOT appear on leaderboard", /No verified supporters yet/.test(await txt(pub, "#leaderboardBody")));
  ok("PENDING payment does NOT count toward milestones", /^0 verified/.test(await txt(pub, ".ms-count")));
  await pub.fill("#claimName", "Mallory"); await pub.fill("#claimAmount", "10"); await pub.fill("#claimUtr", "412345678901"); await pub.click("#claimSubmit");
  ok("duplicate UTR rejected", await waitText(pub, "#claimError", /already submitted/, 5000));
  await pub.fill("#statusCode", receipt1); await pub.click("#statusForm button[type=submit], #statusForm button");
  ok("status checker finds the receipt", await waitText(pub, "#statusResult", /Pending verification/, 5000));

  /* ======================= ADMIN ======================= */
  const { ctx: admCtx, page: adm } = await ctxPage({ viewport: { width: 1366, height: 860 } });
  await adm.goto(BASE + "/admin.html"); await adm.waitForTimeout(600);
  ok("admin page shows sign-in first", await adm.isVisible("#login") && !(await adm.isVisible("#app")));
  const unauth = await adm.evaluate(async () => (await fetch("/api/admin/payments")).status);
  ok("admin API refuses requests without a session (401)", unauth === 401);
  await adm.fill("#pw", "wrong-password"); await adm.click("#loginBtn");
  ok("wrong password rejected", await waitText(adm, "#loginError", /Incorrect password/, 4000));
  await adm.fill("#pw", PASS1); await adm.click("#loginBtn");
  ok("sign-in works", await adm.waitForSelector("#app", { state: "visible", timeout: 5000 }).then(() => true, () => false));
  ok("pending badge shows 1 payment", await waitText(adm, "#cnt-payments", /^1$/, 6000));
  ok("pending message badge shows 1", await waitText(adm, "#cnt-messages", /^1$/, 6000));
  await adm.screenshot({ path: path.join(SHOTS, "e2e-admin-overview.png") });
  await adm.click('#nav button[data-tab="payments"]'); await adm.waitForSelector("tbody tr", { timeout: 5000 });
  const row = await txt(adm, "tbody tr");
  ok("payments queue lists the claim with UTR and amount", /Alice Test/.test(row) && /412345678901/.test(row) && /₹150/.test(row) && new RegExp(receipt1).test(row), row);
  await adm.screenshot({ path: path.join(SHOTS, "e2e-admin-payments.png") });
  await adm.click("tbody tr button:has-text('Verify')");

  /* ---- the PUBLIC page updates by itself ---- */
  ok("LIVE: leaderboard shows Alice with ₹150 (no reload)", await waitText(pub, "#leaderboardBody", /Alice Test.*₹150/));
  ok("LIVE: milestone counter becomes 1", await waitText(pub, ".ms-count", /^1 verified supporter/));
  ok("LIVE: hero stat shows 1 supporter", await waitText(pub, "#statSupporters", /^1$/));
  ok("LIVE: Recent Support lists Alice", await waitText(pub, "#recentBody", /Alice Test.*₹150/));
  ok("LIVE: first milestone shows next-up/progress", /Next milestone: 10 supporters \(9 to go\)/.test(await txt(pub, "#milestoneBody")));
  ok("LIVE: receipt tracker flips to Verified", await waitText(pub, "#myReceipts", /Verified/));
  ok("message still hidden from the wall until approved", /No messages yet/.test(await txt(pub, "#wallBody")));
  await pub.evaluate(() => document.getElementById("leaderboard").scrollIntoView()); await pub.waitForTimeout(1200);
  await pub.screenshot({ path: path.join(SHOTS, "e2e-leaderboard-live.png") });

  /* ---- message moderation ---- */
  await adm.click('#nav button[data-tab="messages"]'); await adm.waitForSelector(".item blockquote", { timeout: 5000 });
  ok("moderation queue shows the message", /Love the mods!/.test(await txt(adm, ".item")));
  await adm.click(".item button:has-text('Approve')");
  ok("LIVE: approved message appears on the Community Wall", await waitText(pub, "#wallBody", /Love the mods!/));
  ok("LIVE: leaderboard now shows her message", await waitText(pub, "#leaderboardBody", /Love the mods!/));

  /* ---- second claim (anonymous) rejected with a reason ---- */
  await pub.evaluate(() => document.getElementById("confirm").scrollIntoView());
  await pub.fill("#claimName", ""); await pub.click("label:has(#claimAnon)"); await pub.fill("#claimAmount", "99"); await pub.fill("#claimUtr", "500000000002"); await pub.fill("#claimMsg", "");
  await pub.click("#claimSubmit"); await pub.waitForFunction((r) => { const t = document.getElementById("receiptCard").textContent; return /HP-[A-Z2-9]{8}/.test(t) && t.indexOf(r) === -1; }, receipt1, { timeout: 6000 });
  const receipt2 = (await txt(pub, "#receiptCard")).match(/HP-[A-Z2-9]{8}/)[0];
  await adm.click('#nav button[data-tab="payments"]'); await adm.waitForSelector("tbody tr");
  await adm.click("tbody tr:has-text('" + receipt2 + "') button:has-text('Reject')");
  await adm.fill("#dlg input", "No matching credit in bank statement"); await adm.click("#dlg button:has-text('Reject')");
  ok("LIVE: rejected claim updates in the supporter's tracker", await waitText(pub, "#myReceipts", /Rejected/));
  await pub.fill("#statusCode", receipt2); await pub.click("#statusForm button");
  ok("rejected status shows the reason", await waitText(pub, "#statusResult", /No matching credit/, 5000));
  ok("rejected payment is not on the leaderboard", !/₹99/.test(await txt(pub, "#leaderboardBody")));

  /* ---- manual payment + ranking ---- */
  await adm.click("button:has-text('+ Add payment')"); await adm.fill("#dlg input[type=text] >> nth=0", "Bob Manual");
  await adm.fill("#dlg input[inputmode=decimal]", "500"); await adm.fill("#dlg textarea", "Great work"); await adm.click("#dlg button:has-text('Add payment')");
  ok("LIVE: manual payment ranks #1 above Alice", await waitText(pub, "#leaderboardBody", /Bob Manual.*₹500/));
  ok("LIVE: milestones count 2 supporters", await waitText(pub, ".ms-count", /^2 verified supporters/));
  ok("manual payment's pre-approved message is on the wall", await waitText(pub, "#wallBody", /Great work/));
  const order = await pub.$$eval("#leaderboardBody .lb-card .name", (n) => n.map((x) => x.textContent));
  ok("podium order is Bob, Alice", order[0] === "Bob Manual" && order[1] === "Alice Test", JSON.stringify(order));

  /* ---- milestones editor -> public ---- */
  await adm.click('#nav button[data-tab="goals"]'); await adm.waitForSelector("input[aria-label='Milestone supporter counts']");
  await adm.fill("input[aria-label='Milestone supporter counts']", "1, 2, 5"); await adm.click("button:has-text('Save changes')");
  ok("LIVE: custom milestone goals show up (3 nodes, 2 unlocked)", await pub.waitForFunction(() => document.querySelectorAll(".ms-node").length === 3 && document.querySelectorAll(".ms-node.unlocked").length === 2, null, { timeout: 25000 }).then(() => true, () => false));
  ok("LIVE: next milestone is 5", await waitText(pub, "#milestoneBody", /Next milestone: 5 supporters \(3 to go\)/));

  /* ---- site settings: announcement + socials ---- */
  await adm.click('#nav button[data-tab="site"]'); await adm.waitForSelector(".soc");
  ok("admin social editor lists Discord and CurseForge", (await adm.$$eval(".soc input[aria-label$='Link (empty = “coming soon”)']", (i) => i.map((x) => x.value))).some((v) => /discord\.gg\/zSv4Dt5w7F/.test(v)));
  await adm.check(".card input[type=checkbox]"); await adm.fill("input[placeholder^='e.g. New Fabric']", "New Fabric mod drops Friday!"); await adm.click("button:has-text('Save changes')");
  await adm.waitForTimeout(500);
  await pub.reload(); await pub.waitForTimeout(2600);
  ok("announcement banner appears on the public site", /New Fabric mod drops Friday!/.test(await txt(pub, "#announce")) && await pub.isVisible("#announce"));
  ok("after reload the leaderboard still shows saved data", /Bob Manual/.test(await txt(pub, "#leaderboardBody")));

  /* ---- updates ---- */
  ok("before posting: example updates are labelled", /EXAMPLE PLACEHOLDERS/.test(await txt(pub, "#updatesBody")));
  await adm.click('#nav button[data-tab="updates"]'); await adm.click("button:has-text('+ New update')");
  await adm.fill("#dlg input[type=text] >> nth=1", "Fabric mod 1.0 released"); await adm.fill("#dlg textarea", "Faster chunk loading."); await adm.click("#dlg button:has-text('Save')");
  ok("LIVE: posted update replaces the examples", await pub.waitForFunction(() => /Fabric mod 1\.0 released/.test(document.getElementById("updatesBody").textContent) && !/EXAMPLE PLACEHOLDERS/.test(document.getElementById("updatesBody").textContent), null, { timeout: 25000 }).then(() => true, () => false));

  /* ---- delete a verified payment -> leaves leaderboard + count ---- */
  await adm.click('#nav button[data-tab="payments"]'); await adm.click(".seg button:has-text('Verified')"); await adm.waitForSelector("tbody tr:has-text('Alice Test')");
  await adm.click("tbody tr:has-text('Alice Test') button:has-text('Delete')"); await adm.click("#dlg button:has-text('Delete')");
  ok("LIVE: deleted payment disappears from leaderboard", await pub.waitForFunction(() => !/Alice Test/.test(document.getElementById("leaderboardBody").textContent), null, { timeout: 25000 }).then(() => true, () => false));
  ok("LIVE: milestone count drops back to 1", await waitText(pub, ".ms-count", /^1 verified supporter/));

  /* ---- security: change password, sign out, sign back in ---- */
  await adm.click('#nav button[data-tab="security"]'); await adm.waitForSelector("#view input[autocomplete='current-password']");
  ok("activity log records admin actions", /payment\.verify/.test(await txt(adm, "body")));
  await adm.fill("#view input[autocomplete='current-password']", PASS1);
  await adm.fill("#view input[autocomplete='new-password'] >> nth=0", PASS2); await adm.fill("#view input[autocomplete='new-password'] >> nth=1", PASS2);
  await adm.click("button:has-text('Change password')"); await adm.waitForTimeout(900);
  await adm.click("#logout"); ok("sign-out returns to the login screen", await adm.waitForSelector("#login", { state: "visible", timeout: 4000 }).then(() => true, () => false));
  ok("session is dead after sign-out (API 401)", (await adm.evaluate(async () => (await fetch("/api/admin/stats")).status)) === 401);
  await adm.fill("#pw", PASS2); await adm.click("#loginBtn");
  ok("new password works", await adm.waitForSelector("#app", { state: "visible", timeout: 5000 }).then(() => true, () => false));
  await adm.screenshot({ path: path.join(SHOTS, "e2e-admin-after.png") });

  /* ======================= MOBILE / TABLET / MOTION ======================= */
  const { ctx: mCtx, page: mob } = await ctxPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await mob.goto(BASE + "/"); await mob.waitForTimeout(2600);
  await mob.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 600) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 50)); } scrollTo(0, 0); });
  ok("public site: no horizontal overflow at 390px", await mob.evaluate(() => document.documentElement.scrollWidth <= 390));
  ok("custom cursor disabled on touch", await mob.evaluate(() => !document.documentElement.classList.contains("custom-cursor")));
  await mob.tap("#navToggle"); await mob.waitForTimeout(450);
  ok("mobile menu opens", await mob.$eval("#navLinks", (n) => n.classList.contains("open")));
  await mob.tap('#navLinks a[data-nav="leaderboard"]'); await mob.waitForTimeout(1800);
  ok("mobile menu closes + scrolls to leaderboard", !(await mob.$eval("#navLinks", (n) => n.classList.contains("open"))) && Math.abs(await mob.evaluate(() => document.getElementById("leaderboard").getBoundingClientRect().top)) < 160);
  await mob.screenshot({ path: path.join(SHOTS, "e2e-mobile-leaderboard.png") });
  await mob.evaluate(() => document.getElementById("confirm").scrollIntoView()); await mob.waitForTimeout(700);
  await mob.screenshot({ path: path.join(SHOTS, "e2e-mobile-confirm.png") });
  await mob.tap("#chatFab"); await mob.waitForTimeout(1200);
  const cb = await mob.$eval("#chatWindow", (w) => { const r = w.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; });
  ok("Quick Help fits the phone screen", cb);
  await mob.screenshot({ path: path.join(SHOTS, "e2e-mobile-chat.png") });

  const { ctx: maCtx, page: ma } = await ctxPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await ma.goto(BASE + "/admin.html"); await ma.waitForTimeout(500);
  ok("admin login fits phone", await ma.evaluate(() => document.documentElement.scrollWidth <= 390));
  await ma.fill("#pw", PASS2); await ma.tap("#loginBtn"); await ma.waitForSelector("#app", { state: "visible" }); await ma.waitForTimeout(500);
  ok("admin overview: no horizontal overflow on phone", await ma.evaluate(() => document.documentElement.scrollWidth <= 390));
  await ma.tap("#menuBtn"); await ma.waitForTimeout(500);
  ok("admin sidebar slides in on phone", await ma.$eval("#side", (s) => s.classList.contains("open")));
  await ma.tap('#nav button[data-tab="payments"]'); await ma.waitForTimeout(800);
  ok("admin payments page usable on phone (table scrolls inside its box)", await ma.evaluate(() => document.documentElement.scrollWidth <= 390));
  await ma.screenshot({ path: path.join(SHOTS, "e2e-mobile-admin.png") });

  const { ctx: tCtx, page: tab } = await ctxPage({ viewport: { width: 820, height: 1100 } });
  await tab.goto(BASE + "/"); await tab.waitForTimeout(2400);
  ok("tablet: no horizontal overflow", await tab.evaluate(() => document.documentElement.scrollWidth <= 820));

  const { ctx: rCtx, page: red } = await ctxPage({ viewport: { width: 1366, height: 820 }, reducedMotion: "reduce" });
  await red.goto(BASE + "/"); await red.waitForTimeout(1200);
  ok("reduced motion: custom cursor off, reveal content visible", !(await red.evaluate(() => document.documentElement.classList.contains("custom-cursor"))) && await red.$$eval(".reveal", (e) => e.every((x) => getComputedStyle(x).opacity === "1")));
  await red.click('#navLinks a[data-nav="faq"]'); await red.waitForTimeout(150);
  ok("reduced motion: navigation jumps instantly (no animation)", Math.abs(await red.evaluate(() => document.getElementById("faq").getBoundingClientRect().top)) < 160);

  ok("no console/page errors on any page", errors.length === 0, JSON.stringify(errors.slice(0, 5)));
  console.log(`\n${pass} passed, ${fail} failed`);
  await browser.close(); srv.kill(); fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR", e); if (srv) srv.kill(); process.exit(2); });
