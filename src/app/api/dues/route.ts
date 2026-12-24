import { NextResponse } from "next/server";
import { requireOwnerSession } from "@/lib/server/auth";
import { withTransaction } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { getIdempotentReplay, readIdempotencyKey, saveIdempotentReplay } from "@/lib/server/idempotency";
import { mapCustomerRow, mapLoanRow, mapPaymentRow } from "@/lib/server/mappers";
import {
  computePersonalCycleWeekNumber,
  makeDuePaymentId,
  resolveCycleStartDay,
} from "@/lib/domain/loans";
import { dueCreateSchema } from "@/lib/domain/validation";

export async function POST(req: Request) {
  try {
    const { ownerId } = await requireOwnerSession();
    const idempotencyKey = readIdempotencyKey(req);
    const body = dueCreateSchema.parse(await req.json());

    const result = await withTransaction(async (client) => {
      const replay = await getIdempotentReplay(client, ownerId, "due:create", idempotencyKey);
      if (replay) return { replay };

      const [custRes, loanRes] = await Promise.all([
        client.query(`SELECT * FROM customers WHERE id = $1 AND owner_id = $2`, [body.customerId, ownerId]),
        client.query(`SELECT * FROM loans WHERE id = $1 AND customer_id = $2 AND owner_id = $3`, [
          body.loanId,
          body.customerId,
          ownerId,
        ]),
      ]);
      if (custRes.rows.length === 0 || loanRes.rows.length === 0) {
        return { error: "Customer or loan not found.", status: 404 as const };
      }
      const customer = mapCustomerRow(custRes.rows[0]);
      const loan = mapLoanRow(loanRes.rows[0]);

      const cycleStartDay = resolveCycleStartDay(customer, loan);
      const { weekNumber } = computePersonalCycleWeekNumber(loan.startDate, body.date, cycleStartDay);
      const dueId = makeDuePaymentId(loan.id, weekNumber);

      const exists = await client.query(`SELECT id FROM payments WHERE id = $1`, [dueId]);
      if (exists.rows.length > 0) {
        return { error: `A due mark is already recorded for week ${weekNumber}.`, status: 409 as const };
      }

      const now = Date.now();
      const payRes = await client.query(
        `INSERT INTO payments (
          id, owner_id, loan_id, customer_id, amount, date, week_number,
          payment_type, payment_mode, type, notes, nested_user_id, auto_due, idempotency_key, created_at
        ) VALUES ($1, $2, $3, $4, 0, $5, $6, 'DUE', 'CASH', 'DUE', $7, NULL, FALSE, $8, $9)
        RETURNING *`,
        [dueId, ownerId, loan.id, customer.id, body.date, weekNumber, body.notes || "Due Marked", idempotencyKey, now]
      );

      const responseBody = { payment: mapPaymentRow(payRes.rows[0]) };
      await saveIdempotentReplay(client, ownerId, "due:create", idempotencyKey, 201, responseBody);
      return { responseBody };
    });

    if ("replay" in result && result.replay) {
      return NextResponse.json(result.replay.body, { status: result.replay.status });
    }
    if ("error" in result) return badRequest(result.error ?? "Failed to mark due.", result.status);
    return NextResponse.json(result.responseBody, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
