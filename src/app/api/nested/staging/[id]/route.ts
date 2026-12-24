import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOwnerSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";

const patchSchema = z.object({
  amount: z.number().finite().min(0).max(1e12).optional(),
  notes: z.string().max(1000).optional(),
});

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const body = patchSchema.parse(await req.json());

    const existing = await query(
      `SELECT * FROM nested_staging_transactions WHERE id = $1 AND owner_id = $2 AND exported = FALSE`,
      [id, ownerId]
    );
    if (existing.rows.length === 0) return badRequest("Staging row not found.", 404);

    const nextAmount = body.amount !== undefined ? body.amount : Number(existing.rows[0].amount);
    const nextNotes = body.notes !== undefined ? body.notes : String(existing.rows[0].notes);
    await query(
      `UPDATE nested_staging_transactions SET amount = $1, notes = $2 WHERE id = $3 AND owner_id = $4`,
      [nextAmount, nextNotes, id, ownerId]
    );
    return NextResponse.json({ ok: true, id, amount: nextAmount, notes: nextNotes });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const res = await query(
      `DELETE FROM nested_staging_transactions WHERE id = $1 AND owner_id = $2 AND exported = FALSE RETURNING id`,
      [id, ownerId]
    );
    if ((res.rowCount ?? 0) === 0) return badRequest("Staging row not found.", 404);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
