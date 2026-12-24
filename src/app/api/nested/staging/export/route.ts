import { NextResponse } from "next/server";
import { z } from "zod";
import { generateId, requireOwnerSession } from "@/lib/server/auth";
import { withTransaction } from "@/lib/server/db";
import { apiError } from "@/lib/server/http";
import { reconcileLoanInTx } from "@/lib/server/ledger";
import { mapCustomerRow, mapLoanRow } from "@/lib/server/mappers";
import { getIsoWeekLabel } from "@/lib/domain/dates";
import {
  calculateLoanTotals,
  calculateStandardProcessingFee,
  computeCollectionWeekNumber,
  computePersonalCycleWeekNumber,
  makeDuePaymentId,
  resolveCycleStartDay,
} from "@/lib/domain/loans";

const exportSchema = z.object({
  ids: z.array(z.string().trim().min(1)).min(1),
});

/**
 * PRD §14.3: Owner accepts (exports) staging rows in oldest-first date order.
 * Skips already exported rows. Imports temp_cust_ once and remembers real ids.
 */
export async function POST(req: Request) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { ids } = exportSchema.parse(await req.json());

    const summary = await withTransaction(async (client) => {
      const res = await client.query(
        `SELECT * FROM nested_staging_transactions
         WHERE owner_id = $1 AND id = ANY($2::text[]) AND exported = FALSE
         ORDER BY date ASC, created_at ASC
         FOR UPDATE`,
        [ownerId, ids]
      );

      let processed = 0;
      let skipped = 0;
      const now = Date.now();

      for (const row of res.rows) {
        let customerId = String(row.customer_id);
        const nestedUserId = String(row.nested_user_id);
        const amount = Number(row.amount);
        const date = Number(row.date);
        const type = String(row.type);
        const notes = String(row.notes ?? "");

        // 1. If temporary customer, import once
        if (customerId.startsWith("temp_cust_")) {
          const tempRes = await client.query(
            `SELECT * FROM nested_temp_customers WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
            [customerId, ownerId]
          );
          if (tempRes.rows.length > 0) {
            const temp = tempRes.rows[0];
            if (temp.real_customer_id) {
              customerId = String(temp.real_customer_id);
            } else {
              const newCustId = generateId("cus");
              const newLoanId = generateId("ln");
              const bookNumber = Number(temp.numerical_id) > 0 ? Number(temp.numerical_id) : 999999;
              const principal = Number(temp.principal);
              const { interest, totalPayable } = calculateLoanTotals(principal);
              const feeCharged = temp.processing_fee_charged !== false;
              const feeAmt = feeCharged ? Number(temp.processing_fee_amount ?? calculateStandardProcessingFee(principal)) : 0;
              const mode = temp.disbursement_mode === "PHONE" ? "PHONE" : "CASH";
              const createdAt = Number(temp.created_at || now);

              const vilRes = await client.query(`SELECT name FROM villages WHERE id = $1 AND owner_id = $2`, [
                temp.village_id,
                ownerId,
              ]);
              const vHist = [
                {
                  villageId: String(temp.village_id),
                  villageName: String(vilRes.rows[0]?.name ?? ""),
                  fromIsoWeek: getIsoWeekLabel(createdAt),
                  toIsoWeek: null,
                  bookNumber,
                },
              ];

              await client.query(
                `INSERT INTO customers (
                  id, owner_id, village_id, numerical_id, name, phone, alt_phone, aadhaar,
                  location_desc, latitude, longitude, id_doc_submitted, photo_submitted,
                  cheque_required, cheque_submitted, co_borrower_name, co_borrower_id,
                  active, is_blocked_tombstone, created_at, cycle_start_day, village_history, renewal_revision
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,FALSE,FALSE,FALSE,FALSE,$12,$13,TRUE,FALSE,$14,$15,$16::jsonb,0)`,
                [
                  newCustId, ownerId, temp.village_id, bookNumber, temp.name, temp.phone, temp.alt_phone,
                  temp.aadhaar, temp.location_desc, temp.latitude, temp.longitude, temp.co_borrower_name,
                  temp.co_borrower_id, createdAt, new Date(createdAt).getDay(), JSON.stringify(vHist),
                ]
              );

              await client.query(
                `INSERT INTO loans (
                  id, owner_id, customer_id, principal, interest, total_payable, balance,
                  start_date, status, disbursement_mode, payment_mode, processing_fee_charged, processing_fee_amount, created_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,'ACTIVE',$8,$8,$9,$10,$11)`,
                [newLoanId, ownerId, newCustId, principal, interest, totalPayable, createdAt, mode, feeCharged, feeAmt, now]
              );

              await client.query(
                `UPDATE nested_temp_customers SET real_customer_id = $1, real_loan_id = $2 WHERE id = $3`,
                [newCustId, newLoanId, temp.id]
              );
              customerId = newCustId;
            }
          }
        }

        const custRes = await client.query(`SELECT * FROM customers WHERE id = $1 AND owner_id = $2`, [
          customerId,
          ownerId,
        ]);
        const customer = custRes.rows[0] ? mapCustomerRow(custRes.rows[0]) : null;

        const activeLoanRes = await client.query(
          `SELECT * FROM loans WHERE customer_id = $1 AND owner_id = $2 AND status = 'ACTIVE' ORDER BY start_date DESC LIMIT 1 FOR UPDATE`,
          [customerId, ownerId]
        );
        const activeLoan = activeLoanRes.rows[0] ? mapLoanRow(activeLoanRes.rows[0]) : null;

        if (type === "payment") {
          if (activeLoan) {
            const isPhone = /phonepe/i.test(notes);
            const mode = isPhone ? "PHONE" : "CASH";
            const payId = generateId("pay");
            await client.query(
              `INSERT INTO payments (
                id, owner_id, loan_id, customer_id, amount, date, week_number,
                payment_type, payment_mode, type, notes, nested_user_id, auto_due, created_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,'REGULAR',$8,$8,$9,$10,FALSE,$11)`,
              [
                payId, ownerId, activeLoan.id, customerId, amount, date,
                computeCollectionWeekNumber(activeLoan.startDate, date),
                mode, notes.slice(0, 500), nestedUserId, now,
              ]
            );
            await reconcileLoanInTx(client, ownerId, activeLoan.id);
            processed += 1;
          } else {
            skipped += 1;
          }
        } else if (type === "DUE") {
          if (activeLoan && customer) {
            const cycleDay = resolveCycleStartDay(customer, activeLoan);
            const { weekNumber } = computePersonalCycleWeekNumber(activeLoan.startDate, date, cycleDay);
            const dueId = makeDuePaymentId(activeLoan.id, weekNumber);
            await client.query(
              `INSERT INTO payments (
                id, owner_id, loan_id, customer_id, amount, date, week_number,
                payment_type, payment_mode, type, notes, nested_user_id, auto_due, created_at
              ) VALUES ($1,$2,$3,$4,0,$5,$6,'DUE','CASH','DUE',$7,$8,FALSE,$9)
              ON CONFLICT (id) DO NOTHING`,
              [dueId, ownerId, activeLoan.id, customerId, date, weekNumber, (notes || "Due Marked").slice(0, 500), nestedUserId, now]
            );
            processed += 1;
          } else {
            skipped += 1;
          }
        } else if (type === "RENEWAL_CLOSURE") {
          if (activeLoan) {
            if (activeLoan.balance > 0) {
              const payId = generateId("pay");
              await client.query(
                `INSERT INTO payments (
                  id, owner_id, loan_id, customer_id, amount, date, week_number,
                  payment_type, payment_mode, type, notes, nested_user_id, auto_due, created_at
                ) VALUES ($1,$2,$3,$4,$5,$6,0,'RENEWAL_CLOSURE','CASH','CASH',$7,$8,FALSE,$9)`,
                [payId, ownerId, activeLoan.id, customerId, activeLoan.balance, date, (notes || "Loan renewed - old balance cleared").slice(0, 500), nestedUserId, now]
              );
            }
            await client.query(`UPDATE loans SET status = 'CLOSED', balance = 0 WHERE id = $1 AND owner_id = $2`, [
              activeLoan.id,
              ownerId,
            ]);
            await reconcileLoanInTx(client, ownerId, activeLoan.id);
            processed += 1;
          } else {
            skipped += 1;
          }
        } else if (type === "RENEWAL_DISBURSEMENT") {
          if (customer && amount > 0) {
            const newLoanId = generateId("ln");
            const { interest, totalPayable } = calculateLoanTotals(amount);
            const feeCharged = row.processing_fee_charged === null ? true : Boolean(row.processing_fee_charged);
            const feeAmt = feeCharged
              ? row.processing_fee_amount !== null
                ? Number(row.processing_fee_amount)
                : calculateStandardProcessingFee(amount)
              : 0;
            await client.query(
              `INSERT INTO loans (
                id, owner_id, customer_id, principal, interest, total_payable, balance,
                start_date, status, disbursement_mode, payment_mode, processing_fee_charged, processing_fee_amount, created_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,'ACTIVE','CASH','CASH',$8,$9,$10)`,
              [newLoanId, ownerId, customerId, amount, interest, totalPayable, date, feeCharged, feeAmt, now]
            );
            processed += 1;
          } else {
            skipped += 1;
          }
        } else {
          skipped += 1;
        }

        // Always mark staging row exported after the attempt finishes (PRD §14.3)
        await client.query(`UPDATE nested_staging_transactions SET exported = TRUE WHERE id = $1`, [row.id]);
      }

      return { processed, skipped };
    });

    return NextResponse.json(summary);
  } catch (err) {
    return apiError(err);
  }
}
