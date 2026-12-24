import { NextResponse } from "next/server";
import { requireOwnerSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { mapInvestmentRow } from "@/lib/server/mappers";
import { investmentSchema } from "@/lib/domain/validation";

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const body = investmentSchema.parse(await req.json());

    const res = await query(
      `UPDATE investments SET amount = $1, date = $2, investor_name = $3, mode = $4
       WHERE id = $5 AND owner_id = $6 RETURNING *`,
      [body.amount, body.date, body.investorName, body.mode, id, ownerId]
    );
    if (res.rows.length === 0) return badRequest("Investment not found.", 404);
    return NextResponse.json({ investment: mapInvestmentRow(res.rows[0]) });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const res = await query(`DELETE FROM investments WHERE id = $1 AND owner_id = $2 RETURNING id`, [id, ownerId]);
    if ((res.rowCount ?? 0) === 0) return badRequest("Investment not found.", 404);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
