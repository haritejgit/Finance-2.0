import { NextResponse } from "next/server";
import { requireOwnerSession, generateId } from "@/lib/server/auth";
import { query, withTransaction } from "@/lib/server/db";
import { apiError } from "@/lib/server/http";
import { getIdempotentReplay, readIdempotencyKey, saveIdempotentReplay } from "@/lib/server/idempotency";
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
    const idempotencyKey = readIdempotencyKey(req);
    const body = expenseSchema.parse(await req.json());
    const id = generateId("exp");
    const now = Date.now();

    const outcome = await withTransaction(async (client) => {
      const replay = await getIdempotentReplay(client, ownerId, "expense:create", idempotencyKey);
      if (replay) return replay;

      const res = await client.query(
        `INSERT INTO expenses (id, owner_id, amount, date, description, mode, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [id, ownerId, body.amount, body.date, body.description, body.mode, now]
      );
      const responseBody = { expense: mapExpenseRow(res.rows[0]) };
      await saveIdempotentReplay(client, ownerId, "expense:create", idempotencyKey, 201, responseBody);
      return { status: 201, body: responseBody };
    });

    return NextResponse.json(outcome.body, { status: outcome.status });
  } catch (err) {
    return apiError(err);
  }
}
