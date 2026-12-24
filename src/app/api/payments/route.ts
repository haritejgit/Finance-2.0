import { NextResponse } from "next/server";
import { requireOwnerSession, generateId } from "@/lib/server/auth";
import { withTransaction } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { getIdempotentReplay, readIdempotencyKey, saveIdempotentReplay } from "@/lib/server/idempotency";
import { reconcileLoanInTx } from "@/lib/server/ledger";
import { mapLoanRow, mapPaymentRow } from "@/lib/server/mappers";
import { computeCollectionWeekNumber } from "@/lib/domain/loans";
import { paymentCreateSchema } from "@/lib/domain/validation";

export async function POST(req: Request) {
  try {
    const { ownerId } = await requireOwnerSession();
    const idempotencyKey = readIdempotencyKey(req);
    const body = paymentCreateSchema.parse(await req.json());

    const result = await withTransaction(async (client) => {
      const replay = await getIdempotentReplay(client, ownerId, "payment:create", idempotencyKey);
      if (replay) {
        return { replay };
      }

      if (idempotencyKey) {
        const dupPay = await client.query(
          `SELECT * FROM payments WHERE owner_id = $1 AND idempotency_key = $2 LIMIT 1`,
          [ownerId, idempotencyKey]
        );
        if (dupPay.rows.length > 0) {
          const p = mapPaymentRow(dupPay.rows[0]);
          const lRes = await client.query(`SELECT * FROM loans WHERE id = $1 AND owner_id = $2`, [p.loanId, ownerId]);
          const payload = { payment: p, loan: lRes.rows[0] ? mapLoanRow(lRes.rows[0]) : null };
          return { replay: { status: 201, body: payload } };
        }
      }

      const loanRes = await client.query(
        `SELECT * FROM loans WHERE id = $1 AND customer_id = $2 AND owner_id = $3 FOR UPDATE`,
        [body.loanId, body.customerId, ownerId]
      );
      if (loanRes.rows.length === 0) {
        return { error: "Loan not found.", status: 404 as const };
      }
      const loan = mapLoanRow(loanRes.rows[0]);

      if (loan.status === "ACTIVE" && loan.balance <= 0) {
        return { error: "This loan is already fully paid. Close or renew it instead.", status: 400 as const };
      }

      const id = generateId("pay");
      const now = Date.now();
      const weekNumber = computeCollectionWeekNumber(loan.startDate, body.date);

      const payRes = await client.query(
        `INSERT INTO payments (
          id, owner_id, loan_id, customer_id, amount, date, week_number,
          payment_type, payment_mode, type, notes, nested_user_id, auto_due, idempotency_key, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'REGULAR', $8, $8, $9, NULL, FALSE, $10, $11)
        RETURNING *`,
        [
          id,
          ownerId,
          loan.id,
          body.customerId,
          body.amount,
          body.date,
          weekNumber,
          body.mode,
          body.notes,
          idempotencyKey,
          now,
        ]
      );

      // PRD §6.6: If recording a real collection on an already RENEWED loan,
      // adjust the RENEWAL_CLOSURE amount down instead of reopening the old loan.
      let updatedLoan = loan;
      if (loan.status === "RENEWED") {
        const closureRes = await client.query(
          `SELECT * FROM payments WHERE loan_id = $1 AND owner_id = $2 AND payment_type = 'RENEWAL_CLOSURE' ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [loan.id, ownerId]
        );
        if (closureRes.rows.length > 0) {
          const closure = mapPaymentRow(closureRes.rows[0]);
          const nextClosureAmount = Math.max(0, closure.amount - body.amount);
          await client.query(
            `UPDATE payments SET amount = $1 WHERE id = $2 AND owner_id = $3`,
            [nextClosureAmount, closure.id, ownerId]
          );
        }
      } else {
        updatedLoan = (await reconcileLoanInTx(client, ownerId, loan.id)) ?? loan;
      }

      const responseBody = { payment: mapPaymentRow(payRes.rows[0]), loan: updatedLoan };
      await saveIdempotentReplay(client, ownerId, "payment:create", idempotencyKey, 201, responseBody);
      return { responseBody };
    });

    if ("replay" in result && result.replay) {
      return NextResponse.json(result.replay.body, { status: result.replay.status });
    }
    if ("error" in result) return badRequest(result.error ?? "Payment failed.", result.status);
    return NextResponse.json(result.responseBody, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
