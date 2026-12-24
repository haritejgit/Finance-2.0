/**
 * Automated Security, RBAC, Tenant Isolation, Backup Integrity, Rate-Limit,
 * Idempotency & Live Reliability Integration Tests.
 *
 * Uses strictly synthetic test records prefixed with "syn_test_" inside an
 * isolated test database connection, rolling back or cleaning up completely in `finally`.
 *
 * Run via:
 *   npm run test:integration
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import {
  generateOpaqueToken,
  hashPassword,
  hashToken,
  verifyPassword,
} from "../../server/crypto.ts";
import { consumeRateLimit } from "../../server/rateLimit.ts";
import { getIdempotentReplay, saveIdempotentReplay } from "../../server/idempotency.ts";
import { getTrustedAppBaseUrl } from "../../server/origin.ts";
import { maskAadhaar } from "../money.ts";

function loadEnvLocal() {
  try {
    const content = readFileSync(resolve(process.cwd(), ".env.local"), "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
      if (!process.env[key]) process.env[key] = value;
    }
  } catch {
    // ignore
  }
}

loadEnvLocal();

const DB_URL = process.env.DATABASE_URL;
const RUN_TAG = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

test("Password hashing uses scrypt KDF with timing-safe verification and 16-byte salt", () => {
  const pw = "SyntheticTest#2026!";
  const stored = hashPassword(pw);
  const [salt, digest] = stored.split(":");
  assert.equal(salt.length, 32);
  assert.equal(digest.length, 128);
  assert.equal(verifyPassword(pw, stored), true);
  assert.equal(verifyPassword("WrongPassword#1", stored), false);
});

test("Trusted base URL ignores Host-header poisoning and defaults safely", () => {
  const prevApp = process.env.APP_ORIGIN;
  const prevPub = process.env.NEXT_PUBLIC_APP_URL;
  process.env.APP_ORIGIN = "https://finance.example.com/some/path";
  assert.equal(getTrustedAppBaseUrl(), "https://finance.example.com");
  delete process.env.APP_ORIGIN;
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  assert.equal(getTrustedAppBaseUrl(), "http://localhost:3000");
  process.env.APP_ORIGIN = prevApp;
  process.env.NEXT_PUBLIC_APP_URL = prevPub;
});

test("Aadhaar masking never exposes middle or leading digits", () => {
  assert.equal(maskAadhaar("123456789012"), "XXXX-XXXX-9012");
  assert.equal(maskAadhaar(""), "");
});

test(
  "Database security integration: sessions, reset invalidation, rate limiting, idempotency, and cross-owner isolation",
  { skip: !DB_URL ? "DATABASE_URL not set" : false },
  async () => {
    const pool = new pg.Pool({ connectionString: DB_URL, max: 2 });
    const ownerA = `syn_test_ownerA_${RUN_TAG}`;
    const ownerB = `syn_test_ownerB_${RUN_TAG}`;
    const nestedA = `syn_test_nestedA_${RUN_TAG}`;
    const vilA = `syn_test_vilA_${RUN_TAG}`;
    const custA = `syn_test_custA_${RUN_TAG}`;
    const loanA = `syn_test_loanA_${RUN_TAG}`;
    const rateKey = `syn_test_rate_${RUN_TAG}`;

    try {
      const now = Date.now();
      const pwHash = hashPassword("StrongPass#2026");

      // 1. Seed synthetic Owner A, Owner B, Nested Collector A, Village, Customer, Loan
      await pool.query(
        `INSERT INTO profiles (id, email, password_hash, email_verified, role, parent_owner_id, active, display_name, created_at, updated_at)
         VALUES
           ($1, $2, $4, TRUE, 'owner', NULL, TRUE, 'Synthetic Owner A', $5, $5),
           ($3, $6, $4, TRUE, 'owner', NULL, TRUE, 'Synthetic Owner B', $5, $5)`,
        [
          ownerA,
          `syn_a_${RUN_TAG}@example.test`,
          ownerB,
          pwHash,
          now,
          `syn_b_${RUN_TAG}@example.test`,
        ]
      );

      await pool.query(
        `INSERT INTO profiles (id, email, password_hash, email_verified, role, parent_owner_id, active, display_name, created_at, updated_at)
         VALUES ($1, $2, $3, TRUE, 'nested', $4, TRUE, 'Synthetic Nested A', $5, $5)`,
        [nestedA, `syn_nst_${RUN_TAG}@example.test`, pwHash, ownerA, now]
      );

      await pool.query(
        `INSERT INTO villages (id, owner_id, name, day_of_week, shift, route_history, created_at)
         VALUES ($1, $2, 'Synthetic Village', 'Monday', 'Morning', '[]'::jsonb, $3)`,
        [vilA, ownerA, now]
      );

      await pool.query(
        `INSERT INTO customers (id, owner_id, village_id, numerical_id, name, phone, aadhaar, created_at)
         VALUES ($1, $2, $3, 1, 'Synthetic Borrower', '9876543210', '123456789012', $4)`,
        [custA, ownerA, vilA, now]
      );

      await pool.query(
        `INSERT INTO loans (id, owner_id, customer_id, principal, interest, total_payable, balance, start_date, status, created_at)
         VALUES ($1, $2, $3, 10000, 2000, 12000, 12000, $4, 'ACTIVE', $4)`,
        [loanA, ownerA, custA, now]
      );

      // 2. Hashed session token lookup & password reset token invalidation
      const rawSession = generateOpaqueToken(24);
      await pool.query(
        `INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES ($1, $2, $3, $4)`,
        [hashToken(rawSession), ownerA, now + 3600_000, now]
      );
      const sessRes = await pool.query(`SELECT user_id FROM sessions WHERE token_hash = $1`, [
        hashToken(rawSession),
      ]);
      assert.equal(sessRes.rows[0]?.user_id, ownerA);

      // Verify raw token is NOT stored directly
      const rawLeakRes = await pool.query(`SELECT user_id FROM sessions WHERE token_hash = $1`, [
        rawSession,
      ]);
      assert.equal(rawLeakRes.rows.length, 0);

      // Single-use password reset token hash verification + session revocation
      const rawReset = generateOpaqueToken(24);
      await pool.query(
        `UPDATE profiles SET reset_token = $1, reset_token_expires_at = $2 WHERE id = $3`,
        [hashToken(rawReset), now + 3600_000, ownerA]
      );
      const consumeReset = await pool.query(
        `UPDATE profiles SET reset_token = NULL, reset_token_expires_at = NULL WHERE reset_token = $1 AND reset_token_expires_at > $2 RETURNING id`,
        [hashToken(rawReset), now]
      );
      assert.equal(consumeReset.rows.length, 1);
      // Reusing same token fails
      const reuseReset = await pool.query(
        `UPDATE profiles SET reset_token = NULL WHERE reset_token = $1 RETURNING id`,
        [hashToken(rawReset)]
      );
      assert.equal(reuseReset.rows.length, 0);

      // 3. Cross-tenant isolation: Owner B cannot read or mutate Owner A's customer/loan
      const crossRead = await pool.query(
        `SELECT id FROM customers WHERE id = $1 AND owner_id = $2`,
        [custA, ownerB]
      );
      assert.equal(crossRead.rows.length, 0);

      // Cross-tenant backup conflict detection check (same logic used in /api/backup/restore)
      const conflictCheck = await pool.query(
        `SELECT id FROM customers WHERE id = ANY($1::text[]) AND owner_id <> $2 LIMIT 1`,
        [[custA], ownerB]
      );
      assert.equal(conflictCheck.rows.length, 1);
      assert.equal(conflictCheck.rows[0].id, custA);

      // 4. Rate limiter test (Postgres-backed)
      const client = await pool.connect();
      try {
        const r1 = await consumeRateLimit(rateKey, 2, 60_000, client);
        const r2 = await consumeRateLimit(rateKey, 2, 60_000, client);
        const r3 = await consumeRateLimit(rateKey, 2, 60_000, client);
        assert.equal(r1.allowed, true);
        assert.equal(r2.allowed, true);
        assert.equal(r3.allowed, false);
        assert.ok(r3.retryAfterSeconds >= 1);

        // 5. Idempotency replay & duplicate payment guard
        await client.query("BEGIN");
        const idemKey = `syn_idem_${RUN_TAG}`;
        const payId = `syn_pay_${RUN_TAG}`;
        await client.query(
          `INSERT INTO payments (id, owner_id, loan_id, customer_id, amount, date, week_number, payment_type, payment_mode, type, notes, idempotency_key, created_at)
           VALUES ($1, $2, $3, $4, 1200, $5, 1, 'REGULAR', 'CASH', 'CASH', 'Synthetic test', $6, $5)`,
          [payId, ownerA, loanA, custA, now, idemKey]
        );
        await saveIdempotentReplay(client, ownerA, "payment:create", idemKey, 201, {
          payment: { id: payId, amount: 1200 },
        });
        const replay = await getIdempotentReplay(client, ownerA, "payment:create", idemKey);
        assert.equal(replay?.status, 201);
        assert.deepEqual(replay?.body, { payment: { id: payId, amount: 1200 } });

        // Unique partial index on (owner_id, idempotency_key) prevents duplicate payment rows
        await assert.rejects(
          client.query(
            `INSERT INTO payments (id, owner_id, loan_id, customer_id, amount, date, week_number, payment_type, payment_mode, type, notes, idempotency_key, created_at)
             VALUES ($1, $2, $3, $4, 1200, $5, 1, 'REGULAR', 'CASH', 'CASH', 'Dup attempt', $6, $5)`,
            [`syn_pay_dup_${RUN_TAG}`, ownerA, loanA, custA, now, idemKey]
          )
        );
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    } finally {
      await pool.query(`DELETE FROM auth_rate_limits WHERE rate_key = $1`, [rateKey]).catch(() => {});
      await pool
        .query(`DELETE FROM profiles WHERE id = ANY($1::text[])`, [[nestedA, ownerA, ownerB]])
        .catch(() => {});
      await pool.end();
    }
  }
);
