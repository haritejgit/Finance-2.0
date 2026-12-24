import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/server/db";
import { hashToken } from "@/lib/server/auth";
import { apiError, badRequest } from "@/lib/server/http";
import { consumeRateLimit, getClientIpIdentifier } from "@/lib/server/rateLimit";

const verifySchema = z.object({
  token: z.string().trim().min(1, "Verification token is required.").max(256),
});

export async function POST(req: Request) {
  try {
    const ip = getClientIpIdentifier(req);
    const limit = await consumeRateLimit(`verify:ip:${ip}`, 15, 15 * 60 * 1000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "Too many verification attempts. Please wait a few minutes." },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } }
      );
    }

    const { token } = verifySchema.parse(await req.json());
    const tokenHash = hashToken(token);
    const now = Date.now();

    const res = await query(
      `UPDATE profiles
       SET email_verified = TRUE,
           email_verify_token = NULL,
           email_verify_expires_at = NULL,
           updated_at = $2
       WHERE email_verify_token = $1
         AND email_verify_expires_at IS NOT NULL
         AND email_verify_expires_at > $2
       RETURNING id, email`,
      [tokenHash, now]
    );

    if (res.rows.length === 0) {
      return badRequest("Invalid or expired verification link.");
    }

    return NextResponse.json({
      message: "Email verified. You can now sign in.",
      email: res.rows[0].email,
    });
  } catch (err) {
    return apiError(err);
  }
}
