# HangerPlayz: Creator Support Website (v2)

A purple, animated creator-support site with a **real backend**: supporters submit their UPI payment for verification, the owner approves it in an admin dashboard, and the leaderboard, Recent Support, Community Wall and milestone counters update **live** (no page reload).

No npm packages are needed to run it. It uses Node's built-in SQLite, so you need **Node 22.13 or newer**.

---

## 1. Run it

```bash
cd hangerplayz
node server/server.js
```

* Site: http://localhost:8000
* Admin: http://localhost:8000/admin.html
* The **first start prints an admin password once**. Or set your own first: `ADMIN_PASSWORD="something-long" node server/server.js`
* Lost it? `node server/server.js --reset-admin-password`
* Change it any time under **Admin → Security & log**.

> This is no longer a static site. It must run on a host that can run Node (Render, Railway, Fly.io, a VPS, etc.). Plain static hosts (GitHub Pages, Netlify drop) can't run the backend, and the site would show "live data unavailable" instead of faking anything. Keep the `data/` folder on a **persistent disk**, because it holds the database.

Settings (environment variables, see `.env.example`): `PORT`, `ADMIN_PASSWORD`, `DATA_DIR`, `TRUST_PROXY=1` (behind nginx/Cloudflare/a platform proxy), `CORS_ORIGIN`, `RAZORPAY_WEBHOOK_SECRET`.

## 2. How payment verification really works

Your personal UPI ID receives money straight through the banking network, and **no website can see that**. So verification is done honestly in two steps:

1. The supporter pays by QR / UPI app, then opens **Confirm your payment** on the site and submits their name, amount and the **12-digit UTR** from their UPI app. They get a receipt code like `HP-K7M2QX4N` and the status **Pending**.
2. In **Admin → Payments** you compare that UTR and amount with your own UPI app / bank statement and press **Verify** (or **Reject** with a reason, or change the amount if they typed it wrong).

Only after **Verify** does the supporter count anywhere. Pending and rejected payments never appear on the leaderboard, Recent Support, the Wall or the milestones. The supporter can check their receipt code at any time, and a verified payment shows a "verified, thank you" notice in their open browser tab.

**Optional automatic verification:** set `RAZORPAY_WEBHOOK_SECRET` and point a Razorpay `payment.captured` webhook at `/api/webhooks/razorpay`. The server checks the signature, matches the bank reference (RRN) to a pending claim, confirms the amount, and verifies it automatically (idempotent, mismatches are flagged for review). This needs a Razorpay account and gateway checkout; it does not work with the personal QR alone. See `BACKEND.md`.

## 3. What each section does

| Section | Data source |
|---|---|
| **Leaderboard**, podium for the top 3 with gold/silver/bronze | Verified payments, summed per supporter |
| **Recent Support** | Latest 10 verified payments |
| **Community Wall** | Messages that you **approved** whose payment is verified |
| **Milestones** | Number of distinct verified supporters, with goals you set |
| **Latest Updates** | Posts you write in Admin → Updates (labelled examples until you post one) |

Public pages refresh themselves every 20 seconds (and instantly when you return to the tab). Each "LIVE" badge turns into an offline notice if the server can't be reached.

## 4. Admin dashboard (`/admin.html`)

Server-side login (scrypt password hash, HttpOnly + SameSite session cookie, CSRF token, rate limiting). Tabs:

* **Overview**: verified supporters/payments/total (the money total stays private unless you opt in), items awaiting action, 14-day chart.
* **Payments**: pending/verified/rejected queues, search, Verify / Reject / Reopen / Delete, **manual entry** for support received another way, CSV export.
* **Messages**: approve or reject Community Wall messages.
* **Milestones & limits**: edit milestone goals and the min/max payment amounts.
* **Updates**: create, hide and delete "Latest Updates" posts.
* **Site & links**: edit social links (Discord, CurseForge, etc.) and an announcement banner. No code change needed.
* **Security & log**: change password, view the activity log.

## 5. Project layout

```
index.html / admin.html      Public site and admin dashboard
css/styles.css, admin.css    Design systems (same purple theme)
js/config.js                 Defaults: UPI details, presets, social links, polling interval
js/components/*.js           navbar, hero, payment, confirm, data-sections, quickhelp, faq, cursor, audio, scroll...
js/admin.js                  Admin dashboard
server/                      server.js (static + API), api.js, db.js (SQLite), auth.js, config.js
assets/images/               Your QR (untouched), logos and the 3D renders
tests/                       test-logic.js, server.test.js, e2e.js
```

## 6. Common edits

* **UPI ID / payee / amounts**: `js/config.js` → `payment`. If you change the UPI ID, also replace `assets/images/upi-qr.png` with the matching QR (the code never generates one).
* **Social links**: easiest in **Admin → Site & links**. Defaults live in `js/config.js` → `socials` (Modrinth, Instagram, YouTube, CurseForge, Discord are filled in).
* **Milestone goals / limits**: Admin → Milestones & limits.
* **Quick Help answers / FAQ**: top of `js/components/quickhelp.js` and `faq.js`.
* **UPI app logos**: the buttons use neutral lettered badges (brand logos are trademarked). Add icons you're licensed to use via `icon:` in `js/config.js`.

## 7. Tests

```bash
npm test                                   # logic + 19 server/API tests (needs only Node)
npm i playwright-core                      # once, for the browser test
CHROME_PATH=/path/to/chrome node tests/e2e.js   # 78 browser checks against a real server
```

The browser test plays two people: a supporter and the owner. It checks that pending payments stay hidden, that Verify updates the leaderboard / Recent Support / milestones / Wall **without reloading**, that rejections and deletions take effect, and that phone/tablet layouts don't overflow.

## 8. Security notes

* Only the server can mark a payment verified (admin action or signed webhook). The browser can't.
* Strict Content-Security-Policy (no inline scripts), whitelisted static files (`server/`, `data/`, `tests/` are never served), rate limits on submissions and login.
* All supporter text is shown as plain text and length-limited, so it can't inject HTML.
* The QR image is served byte-identical to the file you supplied.
* Put it behind HTTPS in production and set `TRUST_PROXY=1` when a proxy sits in front.
