import { NextResponse } from "next/server";
import { generateId, requireOwnerSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { investmentPlanSchema, mapPlanRow, PLAN_INVALID_MSG } from "@/lib/server/plans";

export async function GET() {
  try {
    const { ownerId } = await requireOwnerSession();
    const res = await query(`SELECT * FROM investment_plans WHERE owner_id = $1 ORDER BY updated_at DESC`, [ownerId]);
    return NextResponse.json({ plans: res.rows.map(mapPlanRow) });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const { ownerId } = await requireOwnerSession();
    const body = investmentPlanSchema.parse(await req.json());
    if (body.endDate !== null && body.endDate < body.withdrawalStart) {
      return badRequest(PLAN_INVALID_MSG);
    }

    const id = generateId("pln");
    const now = Date.now();
    const res = await query(
      `INSERT INTO investment_plans (
        id, owner_id, name, current_balance, monthly_contribution, annual_return_percent,
        withdrawal_start, monthly_withdrawal, end_date, minimum_balance, notes, status, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [
        id,
        ownerId,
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
        now,
      ]
    );
    return NextResponse.json({ plan: mapPlanRow(res.rows[0]) }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
