import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOwnerSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";

const patchExpSchema = z.object({
  amount: z.number().finite().gt(0).max(1e12).optional(),
  note: z.string().max(1000).optional(),
});

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const body = patchExpSchema.parse(await req.json());

    const existing = await query(
      `SELECT * FROM nested_staging_expenses WHERE id = $1 AND owner_id = $2`,
      [id, ownerId]
    );
    if (existing.rows.length === 0) return badRequest("Staging expense not found.", 404);

    const nextAmount = body.amount !== undefined ? body.amount : Number(existing.rows[0].amount);
    const nextNote = body.note !== undefined ? body.note : String(existing.rows[0].note);

    await query(
      `UPDATE nested_staging_expenses SET amount = $1, note = $2 WHERE id = $3 AND owner_id = $4`,
      [nextAmount, nextNote, id, ownerId]
    );
    return NextResponse.json({ ok: true, id, amount: nextAmount, note: nextNote });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const res = await query(
      `DELETE FROM nested_staging_expenses WHERE id = $1 AND owner_id = $2 RETURNING id`,
      [id, ownerId]
    );
    if ((res.rowCount ?? 0) === 0) return badRequest("Staging expense not found.", 404);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
