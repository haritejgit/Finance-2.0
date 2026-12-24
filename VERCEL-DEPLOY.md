# Vercel & Cloudflare Deployment Checklist

## 1. Environment Variables (Vercel Project Settings)

Set these in **Vercel -> Settings -> Environment Variables** (Production & Preview):

- `DATABASE_URL` *(required)* — Use your **Neon pooled** connection string (`ep-...-pooler.ap-southeast-1.aws.neon.tech/...?sslmode=require`).
- `NEXT_PUBLIC_APP_URL` *(recommended in Production)* — Your canonical HTTPS origin (e.g. `https://finance.yourdomain.com`). Preview deployments fall back automatically to request headers / `VERCEL_URL`.
- `NEXT_PUBLIC_GOOGLE_CLIENT_ID` *(optional)* — Only if enabling Google Sign-In alongside email/password auth.
- `GEMINI_API_KEY` or `OPENAI_API_KEY` *(optional)* — Enables LLM responses on `/advisor`; built-in local rule-based advisor works without them.

## 2. Database & Function Region

- Your Neon Postgres project (`wild-credit-37886831`) is in **Singapore (`aws-ap-southeast-1`)**.
- In **Vercel -> Settings -> Functions -> Function Region**, select **Singapore (`sin1`)** (or **Mumbai (`bom1`)**) for lowest database latency.
- Schema changes use `npm run db:migrate` (`scripts/migrate.mjs`).

## 3. Sensitive Files Protection

- `.gitignore` and `.vercelignore` exclude `.env*.local` and `firebase-export-*.json` so customer/loan backups are never committed to GitHub or bundled into Vercel serverless functions.

## 4. Custom Domain + Cloudflare DNS & Security

1. Add your domain in **Vercel -> Settings -> Domains** to get the CNAME/A record target (`cname.vercel-dns.com`).
2. In **Cloudflare DNS**, add the record (`DNS only` during initial SSL issuance, or `Proxied` once Vercel issues the certificate).
3. In **Cloudflare SSL/TLS**, use **Full (strict)** mode—never Flexible—so HTTPS cookies (`Secure`, `HttpOnly`, `SameSite=Lax`) and HSTS headers work cleanly.

## 5. Post-Deploy Smoke Check

- Open `https://<your-domain>/api/health` and confirm HTTP `200` with `{"ok":true,"status":"healthy","database":"connected"}`.
- Sign in on `/auth` and verify iPhone Safari ("Add to Home Screen") PWA installation and GPS location prompts.
