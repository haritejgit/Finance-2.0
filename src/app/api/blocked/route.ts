import { NextResponse } from "next/server";
import { requireOwnerSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { mapBlockedRow } from "@/lib/server/mappers";
import { blockedIdentitySchema } from "@/lib/domain/validation";

export async function GET() {
  try {
    const { ownerId } = await requireOwnerSession();
    const res = await query(
      `SELECT * FROM blocked_identities WHERE owner_id = $1 ORDER BY blocked_at DESC`,
      [ownerId]
    );
    return NextResponse.json({ blocked: res.rows.map(mapBlockedRow) });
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

    return NextResponse.json({ blocked: mapBlockedRow(res.rows[0]) }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
