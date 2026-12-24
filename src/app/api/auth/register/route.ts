import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/server/db";
import { generateId, generateOpaqueToken, hashPassword } from "@/lib/server/auth";
import { apiError, badRequest, getAppBaseUrl } from "@/lib/server/http";

const registerSchema = z.object({
  displayName: z.string().trim().min(1, "Full name is required.").max(160),
  email: z.string().trim().email("Enter a valid email address.").max(240),
  password: z.string().min(6, "Password must be at least 6 characters.").max(128),
});

export async function POST(req: Request) {
  try {
    const body = registerSchema.parse(await req.json());
    const normalizedEmail = body.email.toLowerCase();

    const existing = await query(
      `SELECT id FROM profiles WHERE LOWER(email) = $1 LIMIT 1`,
      [normalizedEmail]
    );
    if (existing.rows.length > 0) {
      return badRequest("An account with this email already exists.", 409);
    }

    const id = generateId("usr");
    const passwordHash = hashPassword(body.password);
    const verifyToken = generateOpaqueToken(24);
    const now = Date.now();
    const verifyExpires = now + 24 * 60 * 60 * 1000;

    await query(
      `INSERT INTO profiles (
        id, email, password_hash, email_verified, email_verify_token, email_verify_expires_at,
        role, parent_owner_id, active, display_name, account_notes,
        cash_opening_balance, phonepe_opening_balance, wallet_opening_date, created_at, updated_at
      ) VALUES ($1, $2, $3, FALSE, $4, $5, 'owner', NULL, TRUE, $6, '', 0, 0, NULL, $7, $7)`,
      [id, normalizedEmail, passwordHash, verifyToken, verifyExpires, body.displayName, now]
    );

    const baseUrl = getAppBaseUrl(req);
    const verifyUrl = `${baseUrl}/auth?verify=${verifyToken}`;
    console.info(`[Karthikeya Finance] Email verification link for ${normalizedEmail}: ${verifyUrl}`);

    // PRD §3.1: Do not leave the user in an operational session until verified.
    return NextResponse.json(
      {
        message: "Account created. Please verify your email before signing in.",
        verificationUrl: process.env.NODE_ENV === "production" ? undefined : verifyUrl,
        verifyToken: process.env.NODE_ENV === "production" ? undefined : verifyToken,
      },
      { status: 201 }
    );
  } catch (err) {
    return apiError(err);
  }
}
