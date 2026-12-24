# Free Deployment ($0 Budget), Security & Recovery Guide

## 1. Platform Evaluation Summary ($0 Budget)

| Option | Status on $0 Tier | Findings & Reasoning |
| --- | --- | --- |
| **Neon PostgreSQL Free** | **Recommended (Primary DB)** | Supports PostgreSQL transactions, `FOR UPDATE` row locking, `NUMERIC(14,2)`, and Postgres rate limiting. Current imported dataset uses ~20 MB (Free limit: 0.5 GB storage, 100 CU-hours/month). |
| **Cloudflare Workers Free (`@opennextjs/cloudflare`) + Hyperdrive Free** | **Blocker for Auth & Workspace CPU** | Hyperdrive Free offers 100k queries/day, but Workers Free enforces a strict **10 ms CPU time limit per invocation**. `crypto.scryptSync` (`N=16384`) for password hashing consumes ~35–120 ms CPU per sign-in/reset, causing Worker CPU limit timeouts (Error 1102). |
| **Vercel Hobby** | **Terms Restriction** | Free resources (100 GB bandwidth, 1M invocations, 4 CPU-hrs/mo), but Vercel Hobby ToS strictly restricts usage to **non-commercial/personal** projects. Live business lending operations require Vercel Pro ($20/mo) or another host. |
| **Self-Hosted Node.js + Cloudflare Tunnel (Zero Trust Free) + Neon Free** | **Recommended $0 Production Setup** | Runs Next.js production server (`npm run build && npm run start`) on your own Windows/Linux machine or an Always-Free VPS (e.g., Oracle Cloud Always Free ARM VM), exposed over HTTPS via **Cloudflare Tunnel (`cloudflared`)** + **Cloudflare DNS/WAF Free**. Zero 10 ms CPU cap, commercial-use allowed, \$0 cost. |

---

## 2. Environment Variables Checklist

| Variable | Required? | Scope | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | **Yes** | Server-only | Neon pooled connection string (`ep-...-pooler...sslmode=require`) |
| `APP_ORIGIN` | **Recommended** | Server-only | Exact canonical HTTPS origin (e.g. `https://finance.yourdomain.com`) for verification/reset links & CSRF |
| `NEXT_PUBLIC_APP_URL` | Optional | Public | Canonical client-visible URL fallback matching `APP_ORIGIN` |
| `RESEND_API_KEY` | Optional | Server-only | Resend Free Tier key (3,000 emails/mo) for verification & password reset emails |
| `RESEND_FROM_EMAIL` | Optional | Server-only | Verified sender address in Resend |
| `GEMINI_API_KEY` / `OPENAI_API_KEY` | Optional | Server-only | Leave blank for **$0 cost** — built-in local aggregate advisor continues working |

---

## 3. Exact $0 24/7 Cloud Deployment (Render Free + Neon Free — PC Can Stay OFF)

A [render.yaml](render.yaml) Blueprint is already included in the repository root, paired to the **Singapore (`singapore`)** region right next to your Neon Postgres database (`aws-ap-southeast-1`).

1. Go to **https://dashboard.render.com** and sign in with your **GitHub** account (`haritejgit`) — no credit card is required for Render Free Web Services.
2. Click **New + → Blueprint** (or **New + → Web Service**) and select **`haritejgit/Finance-2.0`** (`main` branch).
3. Render automatically reads `render.yaml` (`plan: free`, `region: singapore`, `healthCheckPath: /api/health`, `npm ci && NODE_OPTIONS=--max-old-space-size=460 npm run build`, `npx next start -H 0.0.0.0 -p $PORT`).
4. Paste your **Neon pooled `DATABASE_URL`** when prompted (from Neon Console → `karthikeya-finance` → **Connection Details** → toggle **Pooled connection**, e.g. `ep-...-pooler.ap-southeast-1.aws.neon.tech/...?sslmode=verify-full`).
5. Click **Apply / Deploy Web Service**.
6. Once deployed (e.g., `https://karthikeya-finance.onrender.com`), set `APP_ORIGIN` and `NEXT_PUBLIC_APP_URL` in Render → **Environment** to that exact HTTPS URL (or use your custom domain on Cloudflare DNS with **Full (strict)** SSL), then verify `https://<your-render-url>/api/health` returns `200`.

*Note on Render Free behavior:* Free web services spin down after **15 minutes** with zero traffic and take ~30–50 seconds to wake on the first request after idle; Neon Free computes also auto-wake cleanly (`connectionTimeoutMillis: 10000`). Once open in the field, consecutive taps remain fast.

---

## 3b. Alternative: Always-On Home/VPS Node + Cloudflare Tunnel

1. **Database Migrations (Non-destructive):**
   ```powershell
   npm ci
   npm run db:migrate
   # Optional precision upgrade dry-run first:
   node scripts/convert-money-to-numeric.mjs
   # Commit exact NUMERIC(14,2) only after dry-run passes:
   node scripts/convert-money-to-numeric.mjs --apply
   ```
2. **Build & Run Production Server Locally or on Always-Free VPS:**
   ```powershell
   npm run build
   npm run start
   ```
3. **Expose Securely over HTTPS via Cloudflare Zero Trust Tunnel (Free):**
   - Sign in to Cloudflare Dashboard → **Zero Trust** → **Networks** → **Tunnels** → **Create a tunnel** (`Cloudflared`).
   - Run `cloudflared service install <TUNNEL_TOKEN>` on the host and map your public hostname (e.g., `finance.yourdomain.com`) to `http://localhost:3000`.
   - Under **Cloudflare SSL/TLS**, set mode to **Full (strict)**.
   - Set **Cloudflare Cache Rules**: **Bypass Cache** for `/api/*` and `*` dynamic routes (never cache authenticated HTML or JSON).
   - Enable Cloudflare WAF **Rate Limiting Rule** (Free: 1 rule per zone) on `/api/auth/*` as an edge layer in front of Postgres rate limiting.

---

## 4. Cost Prevention Checklist

- Never enable Neon paid autoscaling or Vercel Pro unless intentionally upgrading.
- Keep `GEMINI_API_KEY` and `OPENAI_API_KEY` unset unless you have free-tier quota alerts configured.
- In Resend, disable auto-upgrade and monitor the 3,000 emails/month free quota.
- Keep `.env*.local` and `firebase-export-*.json` out of Git (verified in `.gitignore` & `.vercelignore`).

---

## 5. Rollback, Backup & Recovery Procedure

1. **Pre-Upgrade Snapshot (Neon):** Create a point-in-time branch or snapshot in Neon Console before any schema change (`0` downtime rollback).
2. **Application Backup (`/backup`):** Regularly download **JSON Backup (v1)** (`GET /api/backup`). It includes all operational collections scoped strictly to your `ownerId`.
3. **Recovery / Restore:** Upload the JSON backup on `/backup` (`POST /api/backup/restore`). It validates version, owner ownership, and foreign keys before merging records without deleting existing data.
4. **Git Rollback:**
   ```powershell
   git checkout main
   npm ci && npm run build
   ```

---

## 6. iPhone 13 Safari Installation & Daily Field Checklist

### Install as PWA on iPhone 13
1. Open your HTTPS site URL in **Safari** on iPhone 13 (iOS 15+).
2. Tap the **Share** button (`□↑`) at the bottom bar.
3. Tap **Add to Home Screen**, name it `Karthikeya`, and tap **Add**.
4. Open from the Home Screen icon — it launches full-screen in standalone mode with safe-area padding.

### Daily Field Checklist
- **Before leaving:** Tap **Refresh** on Dashboard while on Wi-Fi, verify **Live** badge on the **Live Summary Table** and check Cash/PhonePe wallet balances.
- **At customer location:** Use **Search** (`#book`, name, phone, or village), tap **Cash** / **PhonePe** / **QR**, and check for `"Payment confirmed and recorded"` toast before moving on.
- **Weak signal:** If a network timeout occurs on payment save, confirm the amber **Pending Sync** banner appears at the top — payments stay queued locally with an idempotency key and sync cleanly without duplicates once signal returns.
- **Privacy note (Aadhaar):** Full 12-digit Aadhaar is masked (`XXXX-XXXX-1234`) in the UI and workspace responses. Review Indian UIDAI storage compliance (e.g., masked/hashed storage or Aadhaar Vault vs storing full numbers) with legal counsel if operating formally under regulated NBFC/UIDAI guidelines.
