# Backend Guide

The backend is included: `server/server.js` serves the website **and** the JSON API from one Node process (Node ≥ 22.13, no npm packages, SQLite in `data/hangerplayz.db`).

## 1. Deploying

**Any Node host (Render, Railway, Fly.io, a VPS):**

1. Upload the project, start command `node server/server.js`.
2. Set environment variables: `ADMIN_PASSWORD` (first password), `TRUST_PROXY=1` (host puts a proxy in front), `DATA_DIR` pointing at a **persistent disk/volume**. Without a persistent disk, the database is wiped on every redeploy.
3. Serve over HTTPS (all the platforms above do this for you). Session cookies are marked `Secure` automatically over HTTPS.
4. Open `/admin.html`, sign in, change the password under *Security & log*.

**Backups:** copy `data/hangerplayz.db` (plus the `-wal`/`-shm` files if present, or stop the server first). *Payments → Export CSV* gives you a human-readable copy at any time.

**VPS + nginx:** proxy `/` to `127.0.0.1:8000`, forward `X-Forwarded-For` / `X-Forwarded-Proto`, set `TRUST_PROXY=1`, and run the process under systemd or pm2.

**Frontend on a different domain:** set `api.baseUrl` in `js/config.js` to the full API URL and `CORS_ORIGIN` on the server. Only the public read/claim endpoints allow cross-origin access; the admin always stays same-origin.

## 2. The verification model

| Step | Who | What happens |
|---|---|---|
| Pay | Supporter | Pays your UPI ID through their UPI app. No website can see this. |
| Claim | Supporter | `POST /api/claims` with name, amount, 12-digit UTR, optional message → record created as **pending**, receipt code returned. |
| Verify | You (or a signed gateway webhook) | Admin matches UTR + amount to your bank/UPI statement → **verified**. |
| Show | Public site | Leaderboard / Recent / Wall / milestones read **verified** rows only. |

Guarantees enforced in `server/api.js`: only `status='verified'` rows reach any public endpoint; messages are public only when **approved and** their payment is verified; the browser can never set a status; duplicate UTRs are rejected (one UTR = one claim); submissions are rate-limited per IP and validated with the same code the browser uses.

## 3. API reference

Public (JSON):

| Endpoint | Returns |
|---|---|
| `GET /api/config` | Admin-managed settings: socials, milestone goals, amount limits, announcement |
| `GET /api/leaderboard` | `[{rank, name, total, donations, message}]` top 25 by verified total |
| `GET /api/recent` | Last 10 verified: `[{name, amount, date, message}]` |
| `GET /api/wall` | Approved messages from verified payments |
| `GET /api/milestones` | `{verifiedSupporters, goals, totalRaised?}` (total only if you enabled it) |
| `GET /api/updates` | Visible "Latest Updates" posts |
| `POST /api/claims` | Body `{name, anonymous, amount, utr, message}` → `{receipt, status:"pending"}` |
| `GET /api/claims/:receipt` | `{status: pending\|verified\|rejected, reason?, ...}` for the supporter's tracker |
| `POST /api/webhooks/razorpay` | Signed gateway notification (only if `RAZORPAY_WEBHOOK_SECRET` is set) |

Admin (`/api/admin/*`, require the session cookie; every write also needs the `X-HP-CSRF` header): `login`, `logout`, `session`, `password`, `stats`, `audit`, `payments` (list / create / `:id/verify` / `:id/reject` / `:id/reopen` / delete), `export.csv`, `messages` (+ `:id` set status), `settings` (get/put), `updates` (CRUD).

## 4. Data model (SQLite)

`payments` (receipt, supporter_key, display_name, real_name, amount_paise, verified_amount_paise, utr UNIQUE, gateway_id UNIQUE, status, timestamps) · `messages` (payment_id, body, status) · `updates` · `settings` (key/value JSON) · `sessions` (hashed tokens) · `audit`. Amounts are stored in paise (integers), never floats. "Anonymous" supporters are never grouped together: each anonymous payment counts as one supporter.

## 5. Optional: automatic verification with Razorpay

1. Create a Razorpay account and complete their KYC; use their Payment Pages/Checkout so the supporter's UPI payment goes through Razorpay (your personal QR is not involved in those payments).
2. Dashboard → Webhooks → URL `https://your-site/api/webhooks/razorpay`, event **payment.captured**, and a secret. Put that secret in `RAZORPAY_WEBHOOK_SECRET`.
3. Optionally pass `notes: {name, message}` at checkout, so a supporter's name and message arrive with the payment.

What the server does: verifies the HMAC signature on the raw body, accepts only captured INR payments, ignores duplicates (idempotent on the Razorpay payment id), auto-verifies a pending claim whose UTR equals the payment's bank reference **and** whose amount matches, flags mismatches for manual review, and creates a verified record for payments with no claim. Fees, KYC and availability are Razorpay's terms; check their current docs.

## 6. Security checklist

- [x] Secrets only in environment variables
- [x] Admin: scrypt hashed password, HttpOnly + SameSite=Strict + Secure (over HTTPS) cookie, CSRF header, login rate limit, activity log
- [x] Strict CSP without inline scripts; static file whitelist; no directory listing; no source/db exposure
- [x] Input validation and length limits; text rendered as plain text
- [x] Webhook signature check + idempotency
- [ ] Run behind HTTPS and set `TRUST_PROXY=1` when proxied (your hosting setup)
- [ ] Back up `data/` regularly
- [ ] Tell supporters what is shown publicly (name, amount, message) and keep the "Anonymous" option
