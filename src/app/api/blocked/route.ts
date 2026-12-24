import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { requireOwnerSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { maskAadhaar } from "@/lib/domain/money";
import { blockedIdentitySchema } from "@/lib/domain/validation";

function blockedToken(ownerId: string, aadhaar: string): string {
  return crypto.createHash("sha256").update(`${ownerId}:${aadhaar}`).digest("hex").slice(0, 32);
}

export async function GET() {
  try {
    const { ownerId } = await requireOwnerSession();
    const res = await query(
      `SELECT * FROM blocked_identities WHERE owner_id = $1 ORDER BY blocked_at DESC`,
      [ownerId]
    );
    return NextResponse.json({
      blocked: res.rows.map((r) => {
        const raw = String(r.aadhaar);
        return {
          ownerId: String(r.owner_id),
          aadhaar: maskAadhaar(raw),
          token: blockedToken(ownerId, raw),
          reason: String(r.reason ?? ""),
          blockedBy: String(r.blocked_by ?? ""),
          blockedAt: Number(r.blocked_at),
        };
      }),
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const { profile, ownerId } = await requireOwnerSession();
    const body = blockedIdentitySchema.parse(await req.json());
    const now = Date.now();

    const exists = await query(
      `SELECT 1 FROM blocked_identities WHERE owner_id = $1 AND aadhaar = $2 LIMIT 1`,
      [ownerId, body.aadhaar]
    );
    if (exists.rows.length > 0) {
      return badRequest("This Aadhaar number is already blocked.", 409);
    }

    const res = await query(
      `INSERT INTO blocked_identities (owner_id, aadhaar, reason, blocked_by, blocked_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [ownerId, body.aadhaar, body.reason, profile.id, now]
    );

    const row = res.rows[0];
    return NextResponse.json(
      {
        blocked: {
          ownerId: String(row.owner_id),
          aadhaar: maskAadhaar(String(row.aadhaar)),
          token: blockedToken(ownerId, String(row.aadhaar)),
          reason: String(row.reason ?? ""),
          blockedBy: String(row.blocked_by ?? ""),
          blockedAt: Number(row.blocked_at),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    return apiError(err);
  }
}
