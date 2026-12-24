import { NextResponse } from "next/server";
import { requireOwnerSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { investmentPlanSchema, mapPlanRow, PLAN_INVALID_MSG } from "@/lib/server/plans";

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const body = investmentPlanSchema.parse(await req.json());
    if (body.endDate !== null && body.endDate < body.withdrawalStart) {
      return badRequest(PLAN_INVALID_MSG);
    }

    const res = await query(
      `UPDATE investment_plans
       SET name=$1, current_balance=$2, monthly_contribution=$3, annual_return_percent=$4,
           withdrawal_start=$5, monthly_withdrawal=$6, end_date=$7, minimum_balance=$8,
           notes=$9, status=$10, updated_at=$11
       WHERE id=$12 AND owner_id=$13 RETURNING *`,
      [
        body.name,
        body.currentBalance,
        body.monthlyContribution,
        body.annualReturnPercent,
        body.withdrawalStart,
        body.monthlyWithdrawal,
        body.endDate,
        body.minimumBalance,
        body.notes,
        body.status,
        Date.now(),
        id,
        ownerId,
      ]
    );
    if (res.rows.length === 0) return badRequest("Plan not found.", 404);
    return NextResponse.json({ plan: mapPlanRow(res.rows[0]) });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const res = await query(`DELETE FROM investment_plans WHERE id=$1 AND owner_id=$2 RETURNING id`, [id, ownerId]);
    if ((res.rowCount ?? 0) === 0) return badRequest("Plan not found.", 404);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
