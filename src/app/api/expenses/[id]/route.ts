import { NextResponse } from "next/server";
import { requireOwnerSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { mapExpenseRow } from "@/lib/server/mappers";
import { expenseSchema } from "@/lib/domain/validation";

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const body = expenseSchema.parse(await req.json());

    const res = await query(
      `UPDATE expenses SET amount = $1, date = $2, description = $3, mode = $4
       WHERE id = $5 AND owner_id = $6 RETURNING *`,
      [body.amount, body.date, body.description, body.mode, id, ownerId]
    );
    if (res.rows.length === 0) return badRequest("Expense not found.", 404);
    return NextResponse.json({ expense: mapExpenseRow(res.rows[0]) });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const res = await query(`DELETE FROM expenses WHERE id = $1 AND owner_id = $2 RETURNING id`, [id, ownerId]);
    if ((res.rowCount ?? 0) === 0) return badRequest("Expense not found.", 404);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
