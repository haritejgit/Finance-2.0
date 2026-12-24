import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/server/db";
import { generateOpaqueToken } from "@/lib/server/auth";
import { apiError, getAppBaseUrl } from "@/lib/server/http";

const resetRequestSchema = z.object({
  email: z.string().trim().email("Enter a valid email address."),
});

export async function POST(req: Request) {
  try {
    const { email } = resetRequestSchema.parse(await req.json());
    const normalizedEmail = email.toLowerCase();
    const token = generateOpaqueToken(24);
    const expiresAt = Date.now() + 60 * 60 * 1000;

    const res = await query(
      `UPDATE profiles
       SET reset_token = $1, reset_token_expires_at = $2, updated_at = $3
       WHERE LOWER(email) = $4
       RETURNING id`,
      [token, expiresAt, Date.now(), normalizedEmail]
    );

    let resetUrl: string | undefined;
    if (res.rows.length > 0) {
      const baseUrl = getAppBaseUrl(req);
      resetUrl = `${baseUrl}/auth?reset=${token}`;
      console.info(`[Karthikeya Finance] Password reset link for ${normalizedEmail}: ${resetUrl}`);
    }

    // PRD §3.4: Do not reveal whether the address exists in production.
    return NextResponse.json({
      message: "If an account exists for that email, a password reset link has been sent. Check your email.",
      resetUrl: process.env.NODE_ENV === "production" ? undefined : resetUrl,
    });
  } catch (err) {
    return apiError(err);
  }
}
