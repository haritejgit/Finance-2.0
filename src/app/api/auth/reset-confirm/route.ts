import { NextResponse } from "next/server";
import { z } from "zod";
import { query, withTransaction } from "@/lib/server/db";
import { destroyCurrentSession, hashPassword, hashToken } from "@/lib/server/auth";
import { apiError, badRequest } from "@/lib/server/http";
import { consumeRateLimit, getClientIpIdentifier } from "@/lib/server/rateLimit";

const resetConfirmSchema = z.object({
  token: z.string().trim().min(1, "Reset token is required.").max(256),
  password: z.string().min(8, "Password must be at least 8 characters.").max(128),
});

export async function POST(req: Request) {
  try {
    const ip = getClientIpIdentifier(req);
    const limit = await consumeRateLimit(`reset-conf:ip:${ip}`, 10, 15 * 60 * 1000);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "Too many reset attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } }
      );
    }

    const { token, password } = resetConfirmSchema.parse(await req.json());
    const tokenHash = hashToken(token);
    const now = Date.now();
    const passwordHash = hashPassword(password);

    const updatedUserId = await withTransaction(async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE profiles
         SET password_hash = $1,
             reset_token = NULL,
             reset_token_expires_at = NULL,
             updated_at = $3
         WHERE reset_token = $2
           AND reset_token_expires_at IS NOT NULL
           AND reset_token_expires_at > $3
         RETURNING id`,
        [passwordHash, tokenHash, now]
      );
      if (res.rows.length === 0) return null;

      const userId = String(res.rows[0].id);
      await client.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
      return userId;
    });

    if (!updatedUserId) {
      return badRequest("Invalid or expired password reset link.");
    }

    await destroyCurrentSession();
    return NextResponse.json({ message: "Password updated. Please sign in with your new password." });
  } catch (err) {
    return apiError(err);
  }
}
