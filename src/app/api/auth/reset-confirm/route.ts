import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/server/db";
import { hashPassword } from "@/lib/server/auth";
import { apiError, badRequest } from "@/lib/server/http";

const resetConfirmSchema = z.object({
  token: z.string().trim().min(1, "Reset token is required."),
  password: z.string().min(6, "Password must be at least 6 characters.").max(128),
});

export async function POST(req: Request) {
  try {
    const { token, password } = resetConfirmSchema.parse(await req.json());
    const now = Date.now();
    const passwordHash = hashPassword(password);

    const res = await query(
      `UPDATE profiles
       SET password_hash = $1,
           reset_token = NULL,
           reset_token_expires_at = NULL,
           updated_at = $3
       WHERE reset_token = $2
         AND (reset_token_expires_at IS NULL OR reset_token_expires_at > $3)
       RETURNING id`,
      [passwordHash, token, now]
    );

    if (res.rows.length === 0) {
      return badRequest("Invalid or expired password reset link.");
    }

    // Invalidate existing sessions after password reset
    await query(`DELETE FROM sessions WHERE user_id = $1`, [res.rows[0].id]);

    return NextResponse.json({ message: "Password updated. Please sign in with your new password." });
  } catch (err) {
    return apiError(err);
  }
}
