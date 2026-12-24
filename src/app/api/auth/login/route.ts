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

const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address."),
  password: z.string().min(1, "Password is required."),
  mode: z.enum(["owner", "nested"]).optional().default("owner"),
});

export async function POST(req: Request) {
  try {
    const body = loginSchema.parse(await req.json());
    const normalizedEmail = body.email.toLowerCase();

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

    await createSession(profile.id);
    return NextResponse.json({ profile: toPublicProfile(profile) });
  } catch (err) {
    return apiError(err);
  }
}
