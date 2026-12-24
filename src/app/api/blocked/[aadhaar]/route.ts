import { NextResponse } from "next/server";
import { requireOwnerSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";

export async function DELETE(_req: Request, context: { params: Promise<{ aadhaar: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { aadhaar } = await context.params;
    const digits = aadhaar.replace(/\D/g, "");

    const res = await query(
      `DELETE FROM blocked_identities WHERE owner_id = $1 AND aadhaar = $2 RETURNING aadhaar`,
      [ownerId, digits]
    );
    if ((res.rowCount ?? 0) === 0) {
      return badRequest("Blocked identity not found.", 404);
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
