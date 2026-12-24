import crypto from "node:crypto";
import type { PoolClient } from "pg";

export function readIdempotencyKey(req: Request): string | null {
  const raw = req.headers.get("idempotency-key") || req.headers.get("x-idempotency-key");
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.length < 8 || trimmed.length > 128) return null;
  if (!/^[A-Za-z0-9_.:-]+$/.test(trimmed)) return null;
  return trimmed;
}

export function makeSyntheticIdempotencyKey(parts: Array<string | number>): string {
  return crypto.createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 48);
}

/**
 * Looks up a previously committed idempotent response inside a transaction.
 */
export async function getIdempotentReplay(
  client: PoolClient,
  ownerId: string,
  scope: string,
  key: string | null
): Promise<{ status: number; body: unknown } | null> {
  if (!key) return null;
  const res = await client.query<{ status_code: number; response_json: unknown }>(
    `SELECT status_code, response_json
     FROM idempotency_keys
     WHERE owner_id = $1 AND scope = $2 AND idempotency_key = $3
     LIMIT 1`,
    [ownerId, scope, key]
  );
  if (res.rows.length === 0) return null;
  return {
    status: Number(res.rows[0].status_code),
    body: res.rows[0].response_json,
  };
}

/**
 * Stores a successful idempotent response inside the same DB transaction as the write.
 */
export async function saveIdempotentReplay(
  client: PoolClient,
  ownerId: string,
  scope: string,
  key: string | null,
  status: number,
  body: unknown
): Promise<void> {
  if (!key) return;
  await client.query(
    `INSERT INTO idempotency_keys (owner_id, scope, idempotency_key, status_code, response_json, created_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)
     ON CONFLICT (owner_id, scope, idempotency_key) DO NOTHING`,
    [ownerId, scope, key, status, JSON.stringify(body), Date.now()]
  );
}
