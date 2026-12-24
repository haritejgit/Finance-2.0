import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/server/db";
import { generateOpaqueToken, hashToken } from "@/lib/server/auth";
import { isEmailDeliveryConfigured, sendTransactionalEmail } from "@/lib/server/email";
import { apiError, getTrustedAppBaseUrl } from "@/lib/server/http";
import { consumeRateLimit, getClientIpIdentifier } from "@/lib/server/rateLimit";

const resetRequestSchema = z.object({
  email: z.string().trim().email("Enter a valid email address.").max(240),
});

export async function POST(req: Request) {
  try {
    const ip = getClientIpIdentifier(req);
    const limit = await consumeRateLimit(`reset-req:ip:${ip}`, 5, 15 * 60 * 1000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "Too many password reset requests. Please wait a few minutes." },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } }
      );
    }

    const { email } = resetRequestSchema.parse(await req.json());
    const normalizedEmail = email.toLowerCase();
    const token = generateOpaqueToken(24);
    const tokenHash = hashToken(token);
    const expiresAt = Date.now() + 60 * 60 * 1000;

    const res = await query(
      `UPDATE profiles
       SET reset_token = $1, reset_token_expires_at = $2, updated_at = $3
       WHERE LOWER(email) = $4
       RETURNING id`,
      [tokenHash, expiresAt, Date.now(), normalizedEmail]
    );

    const configured = isEmailDeliveryConfigured();
    let resetUrl: string | undefined;
    let emailDelivered = false;

    if (res.rows.length > 0) {
      const baseUrl = getTrustedAppBaseUrl();
      resetUrl = `${baseUrl}/auth?reset=${token}`;
      if (configured) {
        const emailResult = await sendTransactionalEmail({
          to: normalizedEmail,
          subject: "Karthikeya Finance password reset",
          text: `Reset your Karthikeya Finance password using this link (expires in 1 hour): ${resetUrl}`,
          html: `<p>You requested a password reset for Karthikeya Finance.</p><p><a href="${resetUrl}">Reset password</a> (valid for 1 hour).</p>`,
        });
        emailDelivered = emailResult.sent;
      }
    }

    const isProd = process.env.NODE_ENV === "production";
    // PRD §3.4: Never reveal whether the address exists, and never claim email was sent if unconfigured.
    const message = configured
      ? "If an account exists for that email, a password reset link has been sent."
      : isProd
        ? "Password reset email delivery is not configured on this server (RESEND_API_KEY not set). Ask the server administrator to assist or configure email delivery."
        : "Email delivery is not configured in local dev. If an account exists, use the local reset link shown below.";

    return NextResponse.json({
      message,
      emailConfigured: configured,
      emailDelivered: configured ? emailDelivered : false,
      resetUrl: isProd ? undefined : resetUrl,
    });
  } catch (err) {
    return apiError(err);
  }
}
