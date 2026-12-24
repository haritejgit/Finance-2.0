import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";

const verifySchema = z.object({
  token: z.string().trim().min(1, "Verification token is required."),
});

export async function POST(req: Request) {
  try {
    const { token } = verifySchema.parse(await req.json());
    const now = Date.now();

    const res = await query(
      `UPDATE profiles
       SET email_verified = TRUE,
           email_verify_token = NULL,
           email_verify_expires_at = NULL,
           updated_at = $2
       WHERE email_verify_token = $1
         AND (email_verify_expires_at IS NULL OR email_verify_expires_at > $2)
       RETURNING id, email`,
      [token, now]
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
