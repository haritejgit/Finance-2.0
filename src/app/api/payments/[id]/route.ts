import { NextResponse } from "next/server";
import { requireOwnerSession } from "@/lib/server/auth";
import { withTransaction } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { reconcileLoanInTx } from "@/lib/server/ledger";
import { mapLoanRow, mapPaymentRow } from "@/lib/server/mappers";
import { computeCollectionWeekNumber, isDuePayment, isRealCollection } from "@/lib/domain/loans";
import { paymentUpdateSchema } from "@/lib/domain/validation";

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const body = paymentUpdateSchema.parse(await req.json());

    const result = await withTransaction(async (client) => {
      const existingRes = await client.query(
        `SELECT * FROM payments WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [id, ownerId]
      );
      if (existingRes.rows.length === 0) {
        return { error: "Payment not found.", status: 404 as const };
      }
      const existing = mapPaymentRow(existingRes.rows[0]);
      if (isDuePayment(existing)) {
        return { error: "Due marks cannot be edited as payments.", status: 400 as const };
      }

      const loanRes = await client.query(
        `SELECT * FROM loans WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [existing.loanId, ownerId]
      );
      if (loanRes.rows.length === 0) {
        return { error: "Loan not found.", status: 404 as const };
      }
      const loan = mapLoanRow(loanRes.rows[0]);

      const weekNumber = computeCollectionWeekNumber(loan.startDate, body.date);
      const updatedRes = await client.query(
        `UPDATE payments
         SET amount = $1, date = $2, week_number = $3, payment_mode = $4, type = $4, notes = $5
         WHERE id = $6 AND owner_id = $7
         RETURNING *`,
        [body.amount, body.date, weekNumber, body.mode, body.notes, id, ownerId]
      );
      const delta = body.amount - existing.amount;

      let updatedLoan = loan;
      // PRD §6.6: On a renewed loan, increasing collection reduces closure amount.
      if (loan.status === "RENEWED" && existing.paymentType !== "RENEWAL_CLOSURE") {
        const closureRes = await client.query(
          `SELECT * FROM payments WHERE loan_id = $1 AND owner_id = $2 AND payment_type = 'RENEWAL_CLOSURE' ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [loan.id, ownerId]
        );
        if (closureRes.rows.length > 0) {
          const closure = mapPaymentRow(closureRes.rows[0]);
          const nextClosureAmount = Math.max(0, closure.amount - delta);
          await client.query(
            `UPDATE payments SET amount = $1 WHERE id = $2 AND owner_id = $3`,
            [nextClosureAmount, closure.id, ownerId]
          );
        }
      } else {
        updatedLoan = (await reconcileLoanInTx(client, ownerId, loan.id)) ?? loan;
      }

      return { payment: mapPaymentRow(updatedRes.rows[0]), loan: updatedLoan };
    });

    if ("error" in result) return badRequest(result.error ?? "Update failed.", result.status);
    return NextResponse.json(result);
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const url = new URL(req.url);
    const dueOnly = url.searchParams.get("dueOnly") === "1";

    const result = await withTransaction(async (client) => {
      const existingRes = await client.query(
        `SELECT * FROM payments WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [id, ownerId]
      );
      if (existingRes.rows.length === 0) {
        return { error: "Record not found.", status: 404 as const };
      }
      const existing = mapPaymentRow(existingRes.rows[0]);
      const isDue = isDuePayment(existing);

      // PRD §13.4: Due-only delete action rejects non-dues
      if (dueOnly && !isDue) {
        return { error: "This delete action only allows due marks.", status: 400 as const };
      }

      await client.query(`DELETE FROM payments WHERE id = $1 AND owner_id = $2`, [id, ownerId]);

      if (isDue) {
        return { ok: true, deletedDue: true };
      }

      const loanRes = await client.query(
        `SELECT * FROM loans WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [existing.loanId, ownerId]
      );
      if (loanRes.rows.length === 0) {
        return { ok: true };
      }
      const loan = mapLoanRow(loanRes.rows[0]);

      if (loan.status === "RENEWED" && isRealCollection(existing) && existing.paymentType !== "RENEWAL_CLOSURE") {
        // PRD §6.6: Deleting a collection on a renewed loan increases closure amount.
        const closureRes = await client.query(
          `SELECT * FROM payments WHERE loan_id = $1 AND owner_id = $2 AND payment_type = 'RENEWAL_CLOSURE' ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [loan.id, ownerId]
        );
        if (closureRes.rows.length > 0) {
          const closure = mapPaymentRow(closureRes.rows[0]);
          await client.query(
            `UPDATE payments SET amount = $1 WHERE id = $2 AND owner_id = $3`,
            [closure.amount + existing.amount, closure.id, ownerId]
          );
        }
        return { ok: true, loan };
      }

      const updatedLoan = await reconcileLoanInTx(client, ownerId, loan.id);
      return { ok: true, loan: updatedLoan };
    });

    if ("error" in result) return badRequest(result.error ?? "Delete failed.", result.status);
    return NextResponse.json(result);
  } catch (err) {
    return apiError(err);
  }
}
