/* Server configuration — everything comes from environment variables. */
const path = require("path");
const env = process.env;
const ROOT = path.resolve(__dirname, "..");

module.exports = {
  ROOT,
  PORT: Number(env.PORT) || 8000,
  // Local runs bind to loopback only. Hosting platforms set PORT, so we bind to all interfaces there.
  HOST: env.HOST || (env.PORT ? "0.0.0.0" : "127.0.0.1"),
  DATA_DIR: env.DATA_DIR ? path.resolve(env.DATA_DIR) : path.join(ROOT, "data"),
  TRUST_PROXY: env.TRUST_PROXY === "1",        // set when behind nginx/Cloudflare so real client IPs are used
  CORS_ORIGIN: env.CORS_ORIGIN || "",          // only needed if the site is hosted on a different origin than the API
  ADMIN_PASSWORD: env.ADMIN_PASSWORD || "",    // used only to create the first admin password
  RAZORPAY_WEBHOOK_SECRET: env.RAZORPAY_WEBHOOK_SECRET || "", // enables /api/webhooks/razorpay
  SESSION_HOURS: Number(env.SESSION_HOURS) || 12,
  CLAIM_LIMIT: Number(env.CLAIM_LIMIT_PER_HOUR) || 6, // payment submissions per IP per hour
  DEFAULTS: {
    minAmount: 1,
    maxAmount: 50000,
    milestones: [10, 25, 50, 100, 250, 500],
  },
};
