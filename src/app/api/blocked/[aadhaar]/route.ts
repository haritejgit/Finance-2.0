import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { requireOwnerSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";

function blockedToken(ownerId: string, aadhaar: string): string {
  return crypto.createHash("sha256").update(`${ownerId}:${aadhaar}`).digest("hex").slice(0, 32);
}

export async function DELETE(_req: Request, context: { params: Promise<{ aadhaar: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { aadhaar } = await context.params;
    const rawParam = aadhaar.trim();

    if (/^[a-f0-9]{32}$/i.test(rawParam)) {
      const allRes = await query<{ aadhaar: string }>(
        `SELECT aadhaar FROM blocked_identities WHERE owner_id = $1`,
        [ownerId]
      );
      const match = allRes.rows.find((r) => blockedToken(ownerId, r.aadhaar) === rawParam.toLowerCase());
      if (!match) {
        return badRequest("Blocked identity not found.", 404);
      }
      await query(`DELETE FROM blocked_identities WHERE owner_id = $1 AND aadhaar = $2`, [
        ownerId,
        match.aadhaar,
      ]);
      return NextResponse.json({ ok: true });
    }

    const digits = rawParam.replace(/\D/g, "");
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
