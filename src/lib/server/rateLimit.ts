import type { PoolClient } from "pg";
import { query } from "./db.ts";

/**
 * Distributed PostgreSQL-backed fixed/sliding window rate limiter.
 * Safe for multi-instance and serverless runtimes (no in-memory counters).
 */
export async function consumeRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number,
  client?: PoolClient
): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
  const now = Date.now();
  const sql = `
    INSERT INTO auth_rate_limits (rate_key, window_start, request_count)
    VALUES ($1, $2, 1)
    ON CONFLICT (rate_key) DO UPDATE SET
      request_count = CASE
        WHEN auth_rate_limits.window_start + $3 <= $2 THEN 1
        ELSE auth_rate_limits.request_count + 1
      END,
      window_start = CASE
        WHEN auth_rate_limits.window_start + $3 <= $2 THEN $2
        ELSE auth_rate_limits.window_start
      END
    RETURNING window_start, request_count
  `;

  const res = client
    ? await client.query<{ window_start: string | number; request_count: number }>(sql, [key, now, windowMs])
    : await query<{ window_start: string | number; request_count: number }>(sql, [key, now, windowMs]);

  const row = res.rows[0];
  const count = Number(row?.request_count ?? 1);
  const windowStart = Number(row?.window_start ?? now);
  const allowed = count <= maxRequests;
  const remaining = Math.max(0, maxRequests - count);
  const retryAfterSeconds = allowed
    ? 0
    : Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));

  return { allowed, remaining, retryAfterSeconds };
}

export function getClientIpIdentifier(req: Request): string {
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp.slice(0, 64);
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, 64);
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded.slice(0, 64);
  return "local";
}
