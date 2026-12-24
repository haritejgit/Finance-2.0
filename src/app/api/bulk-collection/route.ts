import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOwnerSession } from "@/lib/server/auth";
import { withTransaction } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { getIdempotentReplay, readIdempotencyKey, saveIdempotentReplay } from "@/lib/server/idempotency";
import { reconcileLoanInTx } from "@/lib/server/ledger";
import { mapCustomerRow, mapLoanRow } from "@/lib/server/mappers";
import { endOfLocalDay, startOfLocalDay } from "@/lib/domain/dates";
import {
  computeCollectionWeekNumber,
  computePersonalCycleWeekNumber,
  makeDuePaymentId,
  resolveCycleStartDay,
} from "@/lib/domain/loans";

const bulkItemSchema = z.object({
  loanId: z.string().trim().min(1).max(80),
  customerId: z.string().trim().min(1).max(80),
  action: z.enum(["CASH", "PHONE", "DUE"]),
  amount: z.number().finite().min(0).optional().default(0),
});

const bulkSchema = z.object({
  date: z.number().finite().min(0),
  items: z.array(bulkItemSchema).min(1, "Select at least one entry."),
});

/**
 * PRD §6.7: Duplicate collection guard rejects the whole batch with customer names.
 * Deterministic IDs:
 *   bulk_{loanId}_{startOfLocalDay}_{cash|phone}
 *   due_{loanId}_w{weekNumber}
 */
export async function POST(req: Request) {
  try {
    const { ownerId } = await requireOwnerSession();
    const idempotencyKey = readIdempotencyKey(req);
    const body = bulkSchema.parse(await req.json());
    const dayStart = startOfLocalDay(body.date);
    const dayEnd = endOfLocalDay(body.date);

    const result = await withTransaction(async (client) => {
      const replay = await getIdempotentReplay(client, ownerId, "bulk:create", idempotencyKey);
      if (replay) return { replay };
      const duplicateNames: string[] = [];
      const prepared: Array<{
        id: string;
        loanId: string;
        customerId: string;
        amount: number;
        weekNumber: number;
        paymentType: "REGULAR" | "DUE";
        paymentMode: "CASH" | "PHONE";
        type: "CASH" | "PHONE" | "DUE";
        notes: string;
      }> = [];

      for (const item of body.items) {
        if (item.action !== "DUE" && item.amount <= 0) {
          return { error: "Payment amount must be a positive number.", status: 400 as const };
        }
        const [custRes, loanRes] = await Promise.all([
          client.query(`SELECT * FROM customers WHERE id = $1 AND owner_id = $2`, [item.customerId, ownerId]),
          client.query(`SELECT * FROM loans WHERE id = $1 AND customer_id = $2 AND owner_id = $3`, [
            item.loanId,
            item.customerId,
            ownerId,
          ]),
        ]);
        if (custRes.rows.length === 0 || loanRes.rows.length === 0) {
          return { error: "One or more selected loans could not be found.", status: 404 as const };
        }
        const customer = mapCustomerRow(custRes.rows[0]);
        const loan = mapLoanRow(loanRes.rows[0]);

        const sameDay = await client.query(
          `SELECT id FROM payments WHERE owner_id = $1 AND loan_id = $2 AND date >= $3 AND date <= $4 LIMIT 1`,
          [ownerId, loan.id, dayStart, dayEnd]
        );
        if (sameDay.rows.length > 0) {
          duplicateNames.push(customer.name);
          continue;
        }

        if (item.action === "DUE") {
          const cycleDay = resolveCycleStartDay(customer, loan);
          const { weekNumber } = computePersonalCycleWeekNumber(loan.startDate, body.date, cycleDay);
          const dueId = makeDuePaymentId(loan.id, weekNumber);
          const existsDue = await client.query(`SELECT id FROM payments WHERE id = $1`, [dueId]);
          if (existsDue.rows.length > 0) {
            duplicateNames.push(customer.name);
            continue;
          }
          prepared.push({
            id: dueId,
            loanId: loan.id,
            customerId: customer.id,
            amount: 0,
            weekNumber,
            paymentType: "DUE",
            paymentMode: "CASH",
            type: "DUE",
            notes: "Due Marked",
          });
        } else {
          const modeSuffix = item.action === "PHONE" ? "phone" : "cash";
          const bulkId = `bulk_${loan.id}_${dayStart}_${modeSuffix}`;
          const existsBulk = await client.query(`SELECT id FROM payments WHERE id = $1`, [bulkId]);
          if (existsBulk.rows.length > 0) {
            duplicateNames.push(customer.name);
            continue;
          }
          prepared.push({
            id: bulkId,
            loanId: loan.id,
            customerId: customer.id,
            amount: item.amount,
            weekNumber: computeCollectionWeekNumber(loan.startDate, body.date),
            paymentType: "REGULAR",
            paymentMode: item.action,
            type: item.action,
            notes: "Bulk Entry",
          });
        }
      }

      if (duplicateNames.length > 0) {
        const uniqueNames = [...new Set(duplicateNames)].join(", ");
        return {
          error: `A payment or due is already recorded for ${uniqueNames} on this date.`,
          status: 409 as const,
        };
      }

      const now = Date.now();
      for (const row of prepared) {
        await client.query(
          `INSERT INTO payments (
            id, owner_id, loan_id, customer_id, amount, date, week_number,
            payment_type, payment_mode, type, notes, nested_user_id, auto_due, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NULL,FALSE,$12)`,
          [
            row.id,
            ownerId,
            row.loanId,
            row.customerId,
            row.amount,
            dayStart + 12 * 3600 * 1000,
            row.weekNumber,
            row.paymentType,
            row.paymentMode,
            row.type,
            row.notes,
            now,
          ]
        );
        if (row.paymentType === "REGULAR") {
          await reconcileLoanInTx(client, ownerId, row.loanId);
        }
      }

      const responseBody = { count: prepared.length };
      await saveIdempotentReplay(client, ownerId, "bulk:create", idempotencyKey, 201, responseBody);
      return { responseBody };
    });

    if ("replay" in result && result.replay) {
      return NextResponse.json(result.replay.body, { status: result.replay.status });
    }
    if ("error" in result) return badRequest(result.error ?? "Bulk save failed.", result.status);
    return NextResponse.json(result.responseBody, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
