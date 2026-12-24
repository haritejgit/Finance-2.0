import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/server/db";
import {
  createSession,
  destroyCurrentSession,
  mapProfileRow,
  toPublicProfile,
  verifyPassword,
} from "@/lib/server/auth";
import { apiError, badRequest } from "@/lib/server/http";
import { consumeRateLimit, getClientIpIdentifier } from "@/lib/server/rateLimit";

const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address.").max(240),
  password: z.string().min(1, "Password is required.").max(128),
  mode: z.enum(["owner", "nested"]).optional().default("owner"),
});

export async function POST(req: Request) {
  try {
    const body = loginSchema.parse(await req.json());
    const normalizedEmail = body.email.toLowerCase();
    const ip = getClientIpIdentifier(req);
    const emailHash = crypto.createHash("sha256").update(normalizedEmail).digest("hex").slice(0, 16);

    const [ipLimit, accountLimit] = await Promise.all([
      consumeRateLimit(`login:ip:${ip}`, 25, 15 * 60 * 1000),
      consumeRateLimit(`login:acct:${ip}:${emailHash}`, 10, 15 * 60 * 1000),
    ]);

    if (!ipLimit.allowed || !accountLimit.allowed) {
      const retryAfter = Math.max(ipLimit.retryAfterSeconds, accountLimit.retryAfterSeconds);
      return NextResponse.json(
        { error: "Too many sign-in attempts. Please wait a few minutes and try again." },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    }

    const res = await query(
      `SELECT * FROM profiles WHERE LOWER(email) = $1 LIMIT 1`,
      [normalizedEmail]
    );

    if (res.rows.length === 0) {
      return badRequest("Invalid email or password.", 401);
    }

    const row = res.rows[0];
    const ok = verifyPassword(body.password, String(row.password_hash));
    if (!ok) {
      return badRequest("Invalid email or password.", 401);
    }

    const profile = mapProfileRow(row);

    // PRD §3.2: Nested accounts skip email-verified check and enforce active check.
    if (profile.role === "nested") {
      if (!profile.active) {
        await destroyCurrentSession();
        return badRequest("This nested account has been deactivated.", 403);
      }
    } else {
      if (!profile.emailVerified) {
        await destroyCurrentSession();
        return badRequest("Please verify your email before signing in.", 403);
      }
    }

    // Rotate any existing session cookie on login to prevent session fixation
    await destroyCurrentSession();
    await createSession(profile.id);
    return NextResponse.json({ profile: toPublicProfile(profile) });
  } catch (err) {
    return apiError(err);
  }
}
