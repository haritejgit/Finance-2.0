import { NextResponse } from "next/server";
import { requireOwnerSession, generateId } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError } from "@/lib/server/http";
import { mapInvestmentRow } from "@/lib/server/mappers";
import { investmentSchema } from "@/lib/domain/validation";

export async function GET() {
  try {
    const { ownerId } = await requireOwnerSession();
    const res = await query(
      `SELECT * FROM investments WHERE owner_id = $1 ORDER BY date DESC, created_at DESC`,
      [ownerId]
    );
    return NextResponse.json({ investments: res.rows.map(mapInvestmentRow) });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const { ownerId } = await requireOwnerSession();
    const body = investmentSchema.parse(await req.json());
    const id = generateId("inv");
    const now = Date.now();

    const res = await query(
      `INSERT INTO investments (id, owner_id, amount, date, investor_name, mode, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [id, ownerId, body.amount, body.date, body.investorName, body.mode, now]
    );
    return NextResponse.json({ investment: mapInvestmentRow(res.rows[0]) }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
