import { NextResponse } from "next/server";
import { requireOwnerSession, generateId } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError } from "@/lib/server/http";
import { mapExpenseRow } from "@/lib/server/mappers";
import { expenseSchema } from "@/lib/domain/validation";

export async function GET() {
  try {
    const { ownerId } = await requireOwnerSession();
    const res = await query(
      `SELECT * FROM expenses WHERE owner_id = $1 ORDER BY date DESC, created_at DESC`,
      [ownerId]
    );
    return NextResponse.json({ expenses: res.rows.map(mapExpenseRow) });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const { ownerId } = await requireOwnerSession();
    const body = expenseSchema.parse(await req.json());
    const id = generateId("exp");
    const now = Date.now();

    const res = await query(
      `INSERT INTO expenses (id, owner_id, amount, date, description, mode, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [id, ownerId, body.amount, body.date, body.description, body.mode, now]
    );
    return NextResponse.json({ expense: mapExpenseRow(res.rows[0]) }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
