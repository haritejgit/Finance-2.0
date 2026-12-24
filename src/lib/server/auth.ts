import crypto from "node:crypto";
import { cookies } from "next/headers";
import { query } from "./db";
import type { Profile, PublicProfile, UserRole } from "@/lib/domain/types";

export const SESSION_COOKIE_NAME = "kf_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const stored = Buffer.from(keyHex, "hex");
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("hex");
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(10).toString("hex")}`;
}

export function mapProfileRow(row: Record<string, unknown>): Profile {
  return {
    id: String(row.id),
    email: row.email ? String(row.email) : null,
    emailVerified: Boolean(row.email_verified),
    role: (row.role === "nested" ? "nested" : "owner") as UserRole,
    parentOwnerId: row.parent_owner_id ? String(row.parent_owner_id) : null,
    active: row.active !== false,
    displayName: String(row.display_name ?? ""),
    accountNotes: String(row.account_notes ?? ""),
    cashOpeningBalance: Number(row.cash_opening_balance ?? 0),
    phonepeOpeningBalance: Number(row.phonepe_opening_balance ?? 0),
    walletOpeningDate: row.wallet_opening_date !== null && row.wallet_opening_date !== undefined
      ? Number(row.wallet_opening_date)
      : null,
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function toPublicProfile(profile: Profile): PublicProfile {
  return {
    id: profile.id,
    email: profile.email,
    emailVerified: profile.emailVerified,
    role: profile.role,
    parentOwnerId: profile.parentOwnerId,
    active: profile.active,
    displayName: profile.displayName,
  };
}

export function getEffectiveOwnerId(profile: Profile): string {
  return profile.role === "nested" && profile.parentOwnerId ? profile.parentOwnerId : profile.id;
}

export async function createSession(userId: string): Promise<string> {
  const token = generateOpaqueToken(32);
  const tokenHash = hashToken(token);
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;

  await query(
    `INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES ($1, $2, $3, $4)`,
    [tokenHash, userId, expiresAt, now]
  );

  const jar = await cookies();
  jar.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: new Date(expiresAt),
  });

  return token;
}

export async function destroyCurrentSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE_NAME)?.value;
  if (token) {
    await query(`DELETE FROM sessions WHERE token_hash = $1`, [hashToken(token)]);
  }
  jar.delete(SESSION_COOKIE_NAME);
}

export async function getSessionProfile(): Promise<Profile | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;

  const tokenHash = hashToken(token);
  const now = Date.now();

  const res = await query(
    `SELECT p.* FROM sessions s
     INNER JOIN profiles p ON p.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > $2
     LIMIT 1`,
    [tokenHash, now]
  );

  if (res.rows.length === 0) return null;
  const profile = mapProfileRow(res.rows[0]);

  // Enforce active check for nested users and email_verified for owners
  if (profile.role === "nested" && !profile.active) {
    await destroyCurrentSession();
    return null;
  }
  if (profile.role === "owner" && !profile.emailVerified) {
    return null;
  }

  return profile;
}

export class UnauthorizedError extends Error {
  constructor(message = "Authentication required.") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export class ForbiddenError extends Error {
  constructor(message = "You do not have permission for this action.") {
    super(message);
    this.name = "ForbiddenError";
  }
}

export async function requireSession(): Promise<{ profile: Profile; ownerId: string }> {
  const profile = await getSessionProfile();
  if (!profile) {
    throw new UnauthorizedError();
  }
  return { profile, ownerId: getEffectiveOwnerId(profile) };
}

export async function requireOwnerSession(): Promise<{ profile: Profile; ownerId: string }> {
  const ctx = await requireSession();
  if (ctx.profile.role !== "owner") {
    throw new ForbiddenError("Owner access required.");
  }
  return ctx;
}
