import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/server/db";
import { generateId, generateOpaqueToken, hashPassword, hashToken } from "@/lib/server/auth";
import { sendTransactionalEmail } from "@/lib/server/email";
import { apiError, badRequest, getTrustedAppBaseUrl } from "@/lib/server/http";
import { consumeRateLimit, getClientIpIdentifier } from "@/lib/server/rateLimit";

const registerSchema = z.object({
  displayName: z.string().trim().min(1, "Full name is required.").max(160),
  email: z.string().trim().email("Enter a valid email address.").max(240),
  password: z.string().min(8, "Password must be at least 8 characters.").max(128),
});

export async function POST(req: Request) {
  try {
    const ip = getClientIpIdentifier(req);
    const limit = await consumeRateLimit(`register:ip:${ip}`, 6, 15 * 60 * 1000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "Too many registration attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } }
      );
    }

    const body = registerSchema.parse(await req.json());
    const normalizedEmail = body.email.toLowerCase();

    const existing = await query(
      `SELECT id FROM profiles WHERE LOWER(email) = $1 LIMIT 1`,
      [normalizedEmail]
    );
    if (existing.rows.length > 0) {
      // Generic response or safe error without leaking account details in prod
      return badRequest("Unable to register with this email address. Try signing in or resetting your password.", 409);
    }

    const id = generateId("usr");
    const passwordHash = hashPassword(body.password);
    const verifyToken = generateOpaqueToken(24);
    const verifyTokenHash = hashToken(verifyToken);
    const now = Date.now();
    const verifyExpires = now + 24 * 60 * 60 * 1000;

    await query(
      `INSERT INTO profiles (
        id, email, password_hash, email_verified, email_verify_token, email_verify_expires_at,
        role, parent_owner_id, active, display_name, account_notes,
        cash_opening_balance, phonepe_opening_balance, wallet_opening_date, created_at, updated_at
      ) VALUES ($1, $2, $3, FALSE, $4, $5, 'owner', NULL, TRUE, $6, '', 0, 0, NULL, $7, $7)`,
      [id, normalizedEmail, passwordHash, verifyTokenHash, verifyExpires, body.displayName, now]
    );

    const baseUrl = getTrustedAppBaseUrl();
    const verifyUrl = `${baseUrl}/auth?verify=${verifyToken}`;

    const emailResult = await sendTransactionalEmail({
      to: normalizedEmail,
      subject: "Verify your Karthikeya Finance account",
      text: `Verify your Karthikeya Finance email by opening this link (valid for 24 hours): ${verifyUrl}`,
      html: `<p>Welcome to Karthikeya Finance.</p><p><a href="${verifyUrl}">Verify email address</a> (valid for 24 hours).</p>`,
    });

    const isProd = process.env.NODE_ENV === "production";
    const message = emailResult.sent
      ? "Account created. Check your email for the verification link before signing in."
      : isProd
        ? "Account created, but email delivery is not configured on this server. Contact the administrator to verify your account."
        : "Account created. No email provider is configured in local dev—use the verification link below.";

    // PRD §3.1: Do not leave the user in an operational session until verified.
    // Never log or expose live verification tokens in production.
    return NextResponse.json(
      {
        message,
        emailDelivered: emailResult.sent,
        emailConfigured: emailResult.configured,
        verificationUrl: isProd ? undefined : verifyUrl,
      },
      { status: 201 }
    );
  } catch (err) {
    return apiError(err);
  }
}
