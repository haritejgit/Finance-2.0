import { NextResponse } from "next/server";
import { requireOwnerSession, generateId } from "@/lib/server/auth";
import { withTransaction } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { getIdempotentReplay, readIdempotencyKey, saveIdempotentReplay } from "@/lib/server/idempotency";
import { mapLoanRow, mapPaymentRow, mapPublicCustomerRow } from "@/lib/server/mappers";
import { calculateLoanTotals, calculateStandardProcessingFee } from "@/lib/domain/loans";
import { renewLoanSchema } from "@/lib/domain/validation";

/**
 * PRD §6.6: Transactional loan renewal with all 8 preconditions enforced server-side.
 */
export async function POST(req: Request) {
  try {
    const { ownerId } = await requireOwnerSession();
    const idempotencyKey = readIdempotencyKey(req);
    const body = renewLoanSchema.parse(await req.json());

    const result = await withTransaction(async (client) => {
      const replay = await getIdempotentReplay(client, ownerId, "loan:renew", idempotencyKey);
      if (replay) return { replay };

      // Precondition 2: Customer still belongs to this owner (locked for update)
      const custRes = await client.query(
        `SELECT * FROM customers WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [body.customerId, ownerId]
      );
      if (custRes.rows.length === 0) {
        return { error: "Unable to verify the customer's current loan state. Check your connection and try again.", status: 404 as const };
      }
      const customer = mapPublicCustomerRow(custRes.rows[0]);
      const rawAadhaar = String(custRes.rows[0].aadhaar ?? "");

      // Precondition 1: Aadhaar not blocked
      if (rawAadhaar && rawAadhaar.length === 12) {
        const blocked = await client.query(
          `SELECT 1 FROM blocked_identities WHERE owner_id = $1 AND aadhaar = $2 LIMIT 1`,
          [ownerId, rawAadhaar]
        );
        if (blocked.rows.length > 0) {
          return { error: "This customer's Aadhaar number is blocked and cannot be renewed.", status: 400 as const };
        }
      }

      // Precondition 3: Serialized by renewalRevision
      if (customer.renewalRevision !== body.expectedRevision) {
        return {
          error: "This customer was already updated or renewed on another device. Please reload and try again.",
          status: 409 as const,
        };
      }

      // Lock all loans for this customer
      const allLoansRes = await client.query(
        `SELECT * FROM loans WHERE customer_id = $1 AND owner_id = $2 FOR UPDATE`,
        [body.customerId, ownerId]
      );
      const allLoans = allLoansRes.rows.map(mapLoanRow);
      const targetLoan = allLoans.find((l) => l.id === body.loanId);

      // Precondition 5: Loan exists, belongs to owner/customer, not already RENEWED
      if (!targetLoan) {
        return { error: "Loan not found for this customer.", status: 404 as const };
      }
      if (targetLoan.status === "RENEWED") {
        return { error: "This loan has already been renewed. Please reload.", status: 409 as const };
      }

      // Precondition 4: No other active loan exists, and not more than one active loan
      const activeLoans = allLoans.filter((l) => l.status === "ACTIVE");
      if (activeLoans.length > 1) {
        return { error: "Multiple active loans found for this customer. Please resolve before renewing.", status: 409 as const };
      }
      if (activeLoans.length === 1 && activeLoans[0].id !== targetLoan.id) {
        return { error: "Another active loan already exists for this customer. Please reload.", status: 409 as const };
      }

      // Precondition 6: Status is ACTIVE, or CLOSED with stored balance 0
      if (targetLoan.status === "CLOSED" && targetLoan.balance > 0) {
        return { error: "Loan state is inconsistent (closed with positive balance). Please reload.", status: 409 as const };
      }

      const now = Date.now();
      let closurePayment = null;

      // Write RENEWAL_CLOSURE if old balance > 0
      if (targetLoan.balance > 0) {
        const closureId = generateId("pay");
        const cRes = await client.query(
          `INSERT INTO payments (
            id, owner_id, loan_id, customer_id, amount, date, week_number,
            payment_type, payment_mode, type, notes, nested_user_id, auto_due, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, 0, 'RENEWAL_CLOSURE', $7, $7, 'Loan renewed - old balance cleared', NULL, FALSE, $8)
          RETURNING *`,
          [closureId, ownerId, targetLoan.id, customer.id, targetLoan.balance, body.date, body.mode, now]
        );
        closurePayment = mapPaymentRow(cRes.rows[0]);
      }

      // Mark old loan RENEWED with balance 0
      await client.query(
        `UPDATE loans SET balance = 0, status = 'RENEWED' WHERE id = $1 AND owner_id = $2`,
        [targetLoan.id, ownerId]
      );

      // Increment renewalRevision by exactly 1 & keep customer active
      const chequeUpdate = body.chequeSubmitted !== undefined ? body.chequeSubmitted : customer.chequeSubmitted;
      const updatedCustRes = await client.query(
        `UPDATE customers
         SET active = TRUE, renewal_revision = renewal_revision + 1, cheque_submitted = $1
         WHERE id = $2 AND owner_id = $3
         RETURNING *`,
        [chequeUpdate, customer.id, ownerId]
      );

      // Create new ACTIVE loan
      const { principal, interest, totalPayable } = calculateLoanTotals(body.newPrincipal);
      const feeCharged = body.processingFeeCharged !== false;
      const feeAmount = feeCharged
        ? body.processingFeeAmount !== null && body.processingFeeAmount !== undefined
          ? body.processingFeeAmount
          : calculateStandardProcessingFee(principal)
        : 0;

      const newLoanId = generateId("ln");
      const newLoanRes = await client.query(
        `INSERT INTO loans (
          id, owner_id, customer_id, principal, interest, total_payable, balance,
          start_date, status, disbursement_mode, payment_mode,
          processing_fee_charged, processing_fee_amount, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $6, $7, 'ACTIVE', $8, $8, $9, $10, $11)
        RETURNING *`,
        [newLoanId, ownerId, customer.id, principal, interest, totalPayable, body.date, body.mode, feeCharged, feeAmount, now]
      );

      const responseBody = {
        customer: mapPublicCustomerRow(updatedCustRes.rows[0]),
        oldLoanId: targetLoan.id,
        closurePayment,
        newLoan: mapLoanRow(newLoanRes.rows[0]),
      };
      await saveIdempotentReplay(client, ownerId, "loan:renew", idempotencyKey, 201, responseBody);
      return { responseBody };
    });

    if ("replay" in result && result.replay) {
      return NextResponse.json(result.replay.body, { status: result.replay.status });
    }
    if ("error" in result) return badRequest(result.error ?? "Renewal failed.", result.status);
    return NextResponse.json(result.responseBody, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
