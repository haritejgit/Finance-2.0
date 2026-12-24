import { NextResponse } from "next/server";
import { requireOwnerSession, requireSession } from "@/lib/server/auth";
import { query, withTransaction } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { assertAadhaarAllowed, reconcileLoanInTx } from "@/lib/server/ledger";
import { mapLoanRow, mapPaymentRow, mapPublicCustomerRow, mapVillageRow } from "@/lib/server/mappers";
import { calculateLoanTotals, calculateCreditScore, selectCurrentLoan } from "@/lib/domain/loans";
import { customerUpdateSchema } from "@/lib/domain/validation";

export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireSession();
    const { id } = await context.params;

    // Fresh server read (PRD §6.6 & §13.4)
    const custRes = await query(
      `SELECT * FROM customers WHERE id = $1 AND owner_id = $2 LIMIT 1`,
      [id, ownerId]
    );
    if (custRes.rows.length === 0) {
      return badRequest("Customer not found.", 404);
    }
    const rawCustomer = mapPublicCustomerRow(custRes.rows[0]);
    const customer = rawCustomer;

    const [villageRes, allVillagesRes, loansRes, paymentsRes] = await Promise.all([
      query(`SELECT * FROM villages WHERE id = $1 AND owner_id = $2 LIMIT 1`, [customer.villageId, ownerId]),
      query(`SELECT * FROM villages WHERE owner_id = $1 ORDER BY name ASC`, [ownerId]),
      query(`SELECT * FROM loans WHERE customer_id = $1 AND owner_id = $2 ORDER BY start_date DESC, created_at DESC`, [id, ownerId]),
      query(`SELECT * FROM payments WHERE customer_id = $1 AND owner_id = $2 ORDER BY date DESC, created_at DESC`, [id, ownerId]),
    ]);

    const loans = loansRes.rows.map(mapLoanRow);
    const payments = paymentsRes.rows.map(mapPaymentRow);
    const selectedLoan = selectCurrentLoan(loans);
    const creditScore = calculateCreditScore(
      selectedLoan && selectedLoan.status === "ACTIVE" ? selectedLoan : null,
      payments
    );

    return NextResponse.json({
      customer,
      village: villageRes.rows[0] ? mapVillageRow(villageRes.rows[0]) : null,
      villages: allVillagesRes.rows.map(mapVillageRow),
      loans,
      selectedLoan,
      payments,
      creditScore,
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const body = customerUpdateSchema.parse(await req.json());

    const result = await withTransaction(async (client) => {
      const custRes = await client.query(
        `SELECT * FROM customers WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [id, ownerId]
      );
      if (custRes.rows.length === 0) {
        return { error: "Customer not found.", status: 404 as const };
      }
      const existing = mapPublicCustomerRow(custRes.rows[0]);
      const existingRawAadhaar = String(custRes.rows[0].aadhaar ?? "");

      if (body.aadhaar !== undefined && body.aadhaar !== existingRawAadhaar) {
        const aadhaarErr = await assertAadhaarAllowed(client, ownerId, body.aadhaar, id);
        if (aadhaarErr) {
          return { error: aadhaarErr, status: 400 as const };
        }
      }

      if (body.numericalId !== undefined && body.numericalId !== existing.numericalId) {
        const dupNum = await client.query(
          `SELECT id FROM customers WHERE owner_id = $1 AND village_id = $2 AND numerical_id = $3 AND id <> $4 LIMIT 1`,
          [ownerId, existing.villageId, body.numericalId, id]
        );
        if (dupNum.rows.length > 0) {
          return {
            error: `Book number #${String(body.numericalId).padStart(4, "0")} is already taken in this village.`,
            status: 400 as const,
          };
        }
      }

      const nextLat = body.latitude !== undefined ? body.latitude : existing.latitude;
      const nextLng = body.longitude !== undefined ? body.longitude : existing.longitude;
      if ((nextLat === null) !== (nextLng === null)) {
        return { error: "Provide both latitude and longitude, or omit both.", status: 400 as const };
      }

      const updatedCustRes = await client.query(
        `UPDATE customers SET
          numerical_id = $1,
          name = $2,
          phone = $3,
          alt_phone = $4,
          aadhaar = $5,
          location_desc = $6,
          latitude = $7,
          longitude = $8,
          id_doc_submitted = $9,
          photo_submitted = $10,
          cheque_required = $11,
          cheque_submitted = $12,
          co_borrower_name = $13,
          co_borrower_id = $14,
          active = $15,
          custom_recommended_amount = $16
        WHERE id = $17 AND owner_id = $18
        RETURNING *`,
        [
          body.numericalId ?? existing.numericalId,
          body.name ?? existing.name,
          body.phone ?? existing.phone,
          body.altPhone ?? existing.altPhone,
          body.aadhaar !== undefined ? body.aadhaar : existingRawAadhaar,
          body.locationDesc ?? existing.locationDesc,
          nextLat,
          nextLng,
          body.idDocSubmitted ?? existing.idDocSubmitted,
          body.photoSubmitted ?? existing.photoSubmitted,
          body.chequeRequired ?? existing.chequeRequired,
          body.chequeSubmitted ?? existing.chequeSubmitted,
          body.coBorrowerName ?? existing.coBorrowerName,
          body.coBorrowerId !== undefined ? body.coBorrowerId : existing.coBorrowerId,
          body.active ?? existing.active,
          body.customRecommendedAmount !== undefined
            ? body.customRecommendedAmount
            : existing.customRecommendedAmount,
          id,
          ownerId,
        ]
      );

      let updatedLoan = null;
      if (body.loanId && (body.principal !== undefined || body.startDate !== undefined || body.disbursementMode !== undefined)) {
        const loanRes = await client.query(
          `SELECT * FROM loans WHERE id = $1 AND customer_id = $2 AND owner_id = $3 FOR UPDATE`,
          [body.loanId, id, ownerId]
        );
        if (loanRes.rows.length > 0) {
          const loan = mapLoanRow(loanRes.rows[0]);
          if (loan.status === "ACTIVE") {
            const nextPrincipal = body.principal ?? loan.principal;
            const { interest, totalPayable } = calculateLoanTotals(nextPrincipal);
            const nextStart = body.startDate ?? loan.startDate;
            const nextMode = body.disbursementMode ?? loan.disbursementMode;

            // PRD §6.1: Changing principal recomputes interest, totalPayable, and balance resets to new totalPayable
            // before reconciling any real collections if principal changed? Follow §6.1 strictly & reconcile only if not resetting, or preserve clean balance.
            const nextBalance = body.principal !== undefined && body.principal !== loan.principal
              ? totalPayable
              : loan.balance;

            await client.query(
              `UPDATE loans
               SET principal = $1, interest = $2, total_payable = $3, balance = $4,
                   start_date = $5, disbursement_mode = $6, payment_mode = $6
               WHERE id = $7 AND owner_id = $8`,
              [nextPrincipal, interest, totalPayable, nextBalance, nextStart, nextMode, loan.id, ownerId]
            );
            updatedLoan =
              body.principal !== undefined && body.principal !== loan.principal
                ? (await reconcileLoanInTx(client, ownerId, loan.id))
                : { ...loan, principal: nextPrincipal, interest, totalPayable, balance: nextBalance, startDate: nextStart, disbursementMode: nextMode };
          }
        }
      }

      return {
        customer: mapPublicCustomerRow(updatedCustRes.rows[0]),
        loan: updatedLoan,
      };
    });

    if ("error" in result) return badRequest(result.error ?? "Update failed.", result.status);
    return NextResponse.json(result);
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;

    const res = await query(
      `DELETE FROM customers WHERE id = $1 AND owner_id = $2 RETURNING id`,
      [id, ownerId]
    );
    if ((res.rowCount ?? 0) === 0) {
      return badRequest("Customer not found.", 404);
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
