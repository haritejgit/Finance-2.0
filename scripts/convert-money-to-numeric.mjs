/**
 * Safe, transactional monetary column precision upgrade:
 * Converts DOUBLE PRECISION monetary columns to exact NUMERIC(14, 2)
 * ONLY after verifying pre- and post-conversion totals match to 2 decimals.
 * Rolls back automatically if any discrepancy is detected.
 *
 * Usage: node scripts/convert-money-to-numeric.mjs [--apply]
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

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
const apply = process.argv.includes("--apply");
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}

const TARGETS = [
  ["profiles", "cash_opening_balance"],
  ["profiles", "phonepe_opening_balance"],
  ["loans", "principal"],
  ["loans", "interest"],
  ["loans", "total_payable"],
  ["loans", "balance"],
  ["loans", "processing_fee_amount"],
  ["payments", "amount"],
  ["expenses", "amount"],
  ["investments", "amount"],
  ["balancing_funds", "amount"],
  ["nested_accounts", "opening_fund"],
  ["nested_temp_customers", "principal"],
  ["nested_temp_customers", "processing_fee_amount"],
  ["nested_staging_transactions", "amount"],
  ["nested_staging_transactions", "processing_fee_amount"],
  ["nested_staging_expenses", "amount"],
  ["investment_plans", "current_balance"],
  ["investment_plans", "monthly_contribution"],
  ["investment_plans", "monthly_withdrawal"],
  ["investment_plans", "minimum_balance"],
  ["cashflow_settings", "minimum_cash_reserve"],
];

const pool = new pg.Pool({ connectionString: url });
const client = await pool.connect();

async function snapshotTotals(c) {
  const out = {};
  for (const [table, col] of TARGETS) {
    const res = await c.query(
      `SELECT COALESCE(SUM(${col})::numeric(20, 2), 0)::text AS total, COUNT(*)::int AS cnt FROM ${table}`
    );
    out[`${table}.${col}`] = { total: res.rows[0].total, count: res.rows[0].cnt };
  }
  return out;
}

try {
  await client.query("BEGIN");
  const before = await snapshotTotals(client);

  for (const [table, col] of TARGETS) {
    await client.query(
      `ALTER TABLE ${table} ALTER COLUMN ${col} TYPE NUMERIC(14, 2) USING ROUND(${col}::numeric, 2)`
    );
  }

  const after = await snapshotTotals(client);
  for (const [key, bVal] of Object.entries(before)) {
    const aVal = after[key];
    if (bVal.total !== aVal.total || bVal.count !== aVal.count) {
      throw new Error(`Verification mismatch for ${key}: before=${JSON.stringify(bVal)} after=${JSON.stringify(aVal)}`);
    }
  }

  if (apply) {
    await client.query("COMMIT");
    console.log("Applied exact NUMERIC(14, 2) conversion; all pre/post sums match identically.");
  } else {
    await client.query("ROLLBACK");
    console.log("Dry-run passed: all pre/post NUMERIC(14, 2) sums match identically (no live changes committed). Pass --apply to commit.");
  }
} catch (err) {
  await client.query("ROLLBACK");
  console.error("Conversion aborted and rolled back:", err);
  process.exit(1);
} finally {
  client.release();
  await pool.end();
}
