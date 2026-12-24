import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOwnerSession } from "@/lib/server/auth";
import { withTransaction } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";

const strId = z.string().trim().min(1).max(160);
const numFinite = z.number().finite();

const backupSchema = z.object({
  version: z.literal(1, { error: "Unsupported backup version. Expected version 1." }),
  ownerId: strId,
  villages: z.array(
    z.object({
      id: strId.max(80),
      ownerId: strId,
      name: z.string().trim().min(1).max(120),
      dayOfWeek: z.string().trim().min(1).max(20),
      shift: z.enum(["Morning", "Evening"]),
      routeHistory: z.array(z.unknown()).optional().default([]),
      createdAt: numFinite.optional(),
    })
  ),
  customers: z.array(
    z.object({
      id: strId.max(80),
      ownerId: strId,
      villageId: strId.max(80),
      numericalId: z.number().int().min(0).nullable().optional(),
      name: z.string().trim().min(1).max(160),
      phone: z.string().max(24).optional().default(""),
      altPhone: z.string().max(24).optional().default(""),
      aadhaar: z.string().max(20).optional().default(""),
      locationDesc: z.string().max(300).optional().default(""),
      latitude: numFinite.min(-90).max(90).nullable().optional(),
      longitude: numFinite.min(-180).max(180).nullable().optional(),
      idDocSubmitted: z.boolean().optional().default(false),
      photoSubmitted: z.boolean().optional().default(false),
      chequeRequired: z.boolean().optional().default(false),
      chequeSubmitted: z.boolean().optional().default(false),
      coBorrowerName: z.string().max(160).optional().default(""),
      coBorrowerId: numFinite.min(0).nullable().optional(),
      active: z.boolean().optional().default(true),
      isBlockedTombstone: z.boolean().optional().default(false),
      createdAt: numFinite.optional(),
      cycleStartDay: z.number().int().min(0).max(6).optional().default(0),
      villageHistory: z.array(z.unknown()).optional().default([]),
      moveMeta: z.record(z.string(), z.unknown()).nullable().optional(),
      customRecommendedAmount: z.number().int().positive().max(50_000_000).nullable().optional(),
      renewalRevision: z.number().int().min(0).optional().default(0),
    })
  ),
  loans: z.array(
    z.object({
      id: strId.max(80),
      ownerId: strId,
      customerId: strId.max(80),
      principal: numFinite.positive().max(1e12),
      interest: numFinite.min(0).max(1e12),
      totalPayable: numFinite.min(0).max(1e12),
      balance: numFinite.min(0).max(1e12),
      startDate: numFinite.min(0),
      status: z.enum(["ACTIVE", "CLOSED", "RENEWED"]),
      disbursementMode: z.enum(["CASH", "PHONE"]).optional().default("CASH"),
      processingFeeCharged: z.boolean().nullable().optional(),
      processingFeeAmount: numFinite.min(0).nullable().optional(),
      createdAt: numFinite.optional(),
    })
  ),
  payments: z.array(
    z.object({
      id: strId.max(80),
      ownerId: strId,
      loanId: strId.max(80),
      customerId: strId.max(80),
      amount: numFinite.min(0).max(1e12),
      date: numFinite.min(0),
      weekNumber: z.number().int().min(0).optional().default(0),
      paymentType: z.enum(["REGULAR", "DUE", "RENEWAL_CLOSURE"]),
      paymentMode: z.enum(["CASH", "PHONE"]).optional().default("CASH"),
      type: z.enum(["CASH", "PHONE", "DUE"]),
      notes: z.string().max(500).optional().default(""),
      nestedUserId: z.string().max(120).nullable().optional(),
      autoDue: z.boolean().optional().default(false),
      createdAt: numFinite.optional(),
    })
  ),
  balancingFunds: z.array(
    z.object({
      id: strId,
      ownerId: strId,
      nestedUserId: z.string().max(120).nullable().optional(),
      dateKey: z.string().max(16).nullable().optional(),
      amount: numFinite.min(0).max(1e12),
      isNested: z.boolean().optional().default(false),
      updatedAt: numFinite.optional(),
    })
  ),
  investments: z.array(
    z.object({
      id: strId.max(80),
      ownerId: strId,
      amount: numFinite.positive().max(1e12),
      date: numFinite.min(0),
      investorName: z.string().max(160).optional().default(""),
      mode: z.enum(["CASH", "PHONE"]).optional().default("CASH"),
      createdAt: numFinite.optional(),
    })
  ),
  expenses: z.array(
    z.object({
      id: strId.max(80),
      ownerId: strId,
      amount: numFinite.positive().max(1e12),
      date: numFinite.min(0),
      description: z.string().min(1).max(500),
      mode: z.enum(["CASH", "PHONE"]).optional().default("CASH"),
      createdAt: numFinite.optional(),
    })
  ),
});

/**
 * PRD §13.10 + Security Hardening:
 * - Rejects different version, different ownerId, foreign-owned record IDs, and cross-owner FK refs.
 * - Uses owner_id guards on every ON CONFLICT update and merges by id without deleting absent records.
 */
export async function POST(req: Request) {
  try {
    const { ownerId } = await requireOwnerSession();
    const raw = await req.json();
    if (!raw || typeof raw !== "object") {
      return badRequest("Invalid backup file.");
    }

    const parsed = backupSchema.parse(raw);
    if (parsed.ownerId !== ownerId) {
      return badRequest("This backup belongs to a different account.", 403);
    }

    for (const [label, rows] of [
      ["villages", parsed.villages],
      ["customers", parsed.customers],
      ["loans", parsed.loans],
      ["payments", parsed.payments],
      ["balancingFunds", parsed.balancingFunds],
      ["investments", parsed.investments],
      ["expenses", parsed.expenses],
    ] as const) {
      for (const item of rows) {
        if (item.ownerId !== ownerId) {
          return badRequest(`Record owner ID mismatch in ${label}.`, 403);
        }
      }
    }

    const result = await withTransaction(async (client) => {
      // 1. Reject any incoming IDs that already belong to another owner in PostgreSQL.
      const tableChecks: Array<[string, string[]]> = [
        ["villages", parsed.villages.map((r) => r.id)],
        ["customers", parsed.customers.map((r) => r.id)],
        ["loans", parsed.loans.map((r) => r.id)],
        ["payments", parsed.payments.map((r) => r.id)],
        ["balancing_funds", parsed.balancingFunds.map((r) => r.id)],
        ["investments", parsed.investments.map((r) => r.id)],
        ["expenses", parsed.expenses.map((r) => r.id)],
      ];

      for (const [tableName, ids] of tableChecks) {
        if (ids.length === 0) continue;
        const conflict = await client.query<{ id: string }>(
          `SELECT id FROM ${tableName} WHERE id = ANY($1::text[]) AND owner_id <> $2 LIMIT 1`,
          [ids, ownerId]
        );
        if (conflict.rows.length > 0) {
          return {
            error: `Cross-owner ID collision rejected in ${tableName}.`,
            status: 409 as const,
          };
        }
      }

      const now = Date.now();
      const counts = {
        villages: 0,
        customers: 0,
        loans: 0,
        payments: 0,
        balancingFunds: 0,
        investments: 0,
        expenses: 0,
      };

      const ownedVillageIds = new Set<string>(
        (await client.query<{ id: string }>(`SELECT id FROM villages WHERE owner_id = $1`, [ownerId])).rows.map(
          (r) => r.id
        )
      );

      for (const v of parsed.villages) {
        await client.query(
          `INSERT INTO villages (id, owner_id, name, day_of_week, shift, route_history, created_at)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
           ON CONFLICT (id) DO UPDATE SET
             name=EXCLUDED.name, day_of_week=EXCLUDED.day_of_week, shift=EXCLUDED.shift,
             route_history=EXCLUDED.route_history
           WHERE villages.owner_id = EXCLUDED.owner_id`,
          [v.id, ownerId, v.name, v.dayOfWeek, v.shift, JSON.stringify(v.routeHistory), Number(v.createdAt ?? now)]
        );
        ownedVillageIds.add(v.id);
        counts.villages += 1;
      }

      const ownedCustomerIds = new Set<string>(
        (await client.query<{ id: string }>(`SELECT id FROM customers WHERE owner_id = $1`, [ownerId])).rows.map(
          (r) => r.id
        )
      );

      for (const c of parsed.customers) {
        if (!ownedVillageIds.has(c.villageId)) {
          return {
            error: `Customer "${c.name}" references a village not owned by your account.`,
            status: 403 as const,
          };
        }
        await client.query(
          `INSERT INTO customers (
            id, owner_id, village_id, numerical_id, name, phone, alt_phone, aadhaar,
            location_desc, latitude, longitude, id_doc_submitted, photo_submitted,
            cheque_required, cheque_submitted, co_borrower_name, co_borrower_id,
            active, is_blocked_tombstone, created_at, cycle_start_day, village_history,
            move_meta, custom_recommended_amount, renewal_revision
          ) VALUES (
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22::jsonb,$23::jsonb,$24,$25
          )
          ON CONFLICT (id) DO UPDATE SET
            village_id=EXCLUDED.village_id, numerical_id=EXCLUDED.numerical_id, name=EXCLUDED.name,
            phone=EXCLUDED.phone, alt_phone=EXCLUDED.alt_phone, aadhaar=EXCLUDED.aadhaar,
            location_desc=EXCLUDED.location_desc, latitude=EXCLUDED.latitude, longitude=EXCLUDED.longitude,
            id_doc_submitted=EXCLUDED.id_doc_submitted, photo_submitted=EXCLUDED.photo_submitted,
            cheque_required=EXCLUDED.cheque_required, cheque_submitted=EXCLUDED.cheque_submitted,
            co_borrower_name=EXCLUDED.co_borrower_name, co_borrower_id=EXCLUDED.co_borrower_id,
            active=EXCLUDED.active, is_blocked_tombstone=EXCLUDED.is_blocked_tombstone,
            cycle_start_day=EXCLUDED.cycle_start_day, village_history=EXCLUDED.village_history,
            move_meta=EXCLUDED.move_meta, custom_recommended_amount=EXCLUDED.custom_recommended_amount,
            renewal_revision=EXCLUDED.renewal_revision
          WHERE customers.owner_id = EXCLUDED.owner_id`,
          [
            c.id,
            ownerId,
            c.villageId,
            c.numericalId ?? null,
            c.name,
            c.phone,
            c.altPhone,
            c.aadhaar,
            c.locationDesc,
            c.latitude ?? null,
            c.longitude ?? null,
            c.idDocSubmitted,
            c.photoSubmitted,
            c.chequeRequired,
            c.chequeSubmitted,
            c.coBorrowerName,
            c.coBorrowerId ?? null,
            c.active,
            c.isBlockedTombstone,
            Number(c.createdAt ?? now),
            c.cycleStartDay,
            JSON.stringify(c.villageHistory),
            c.moveMeta ? JSON.stringify(c.moveMeta) : null,
            c.customRecommendedAmount ?? null,
            c.renewalRevision,
          ]
        );
        ownedCustomerIds.add(c.id);
        counts.customers += 1;
      }

      const ownedLoansById = new Map<string, string>(
        (
          await client.query<{ id: string; customer_id: string }>(
            `SELECT id, customer_id FROM loans WHERE owner_id = $1`,
            [ownerId]
          )
        ).rows.map((r) => [r.id, r.customer_id])
      );

      for (const l of parsed.loans) {
        if (!ownedCustomerIds.has(l.customerId)) {
          return {
            error: `Loan "${l.id}" references a customer not owned by your account.`,
            status: 403 as const,
          };
        }
        await client.query(
          `INSERT INTO loans (
            id, owner_id, customer_id, principal, interest, total_payable, balance,
            start_date, status, disbursement_mode, payment_mode,
            processing_fee_charged, processing_fee_amount, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,$12,$13)
          ON CONFLICT (id) DO UPDATE SET
            customer_id=EXCLUDED.customer_id,
            principal=EXCLUDED.principal, interest=EXCLUDED.interest, total_payable=EXCLUDED.total_payable,
            balance=EXCLUDED.balance, start_date=EXCLUDED.start_date, status=EXCLUDED.status,
            disbursement_mode=EXCLUDED.disbursement_mode, payment_mode=EXCLUDED.payment_mode,
            processing_fee_charged=EXCLUDED.processing_fee_charged, processing_fee_amount=EXCLUDED.processing_fee_amount
          WHERE loans.owner_id = EXCLUDED.owner_id`,
          [
            l.id,
            ownerId,
            l.customerId,
            l.principal,
            l.interest,
            l.totalPayable,
            l.balance,
            l.startDate,
            l.status,
            l.disbursementMode,
            l.processingFeeCharged ?? null,
            l.processingFeeAmount ?? null,
            Number(l.createdAt ?? now),
          ]
        );
        ownedLoansById.set(l.id, l.customerId);
        counts.loans += 1;
      }

      for (const p of parsed.payments) {
        const loanCustomerId = ownedLoansById.get(p.loanId);
        if (!loanCustomerId || !ownedCustomerIds.has(p.customerId) || loanCustomerId !== p.customerId) {
          return {
            error: `Payment "${p.id}" references a loan or customer not owned by your account.`,
            status: 403 as const,
          };
        }
        await client.query(
          `INSERT INTO payments (
            id, owner_id, loan_id, customer_id, amount, date, week_number,
            payment_type, payment_mode, type, notes, nested_user_id, auto_due, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
          ON CONFLICT (id) DO UPDATE SET
            amount=EXCLUDED.amount, date=EXCLUDED.date, week_number=EXCLUDED.week_number,
            payment_type=EXCLUDED.payment_type, payment_mode=EXCLUDED.payment_mode,
            type=EXCLUDED.type, notes=EXCLUDED.notes, auto_due=EXCLUDED.auto_due
          WHERE payments.owner_id = EXCLUDED.owner_id`,
          [
            p.id,
            ownerId,
            p.loanId,
            p.customerId,
            p.amount,
            p.date,
            p.weekNumber,
            p.paymentType,
            p.paymentMode,
            p.type,
            p.notes,
            p.nestedUserId ?? null,
            p.autoDue,
            Number(p.createdAt ?? now),
          ]
        );
        counts.payments += 1;
      }

      for (const bf of parsed.balancingFunds) {
        await client.query(
          `INSERT INTO balancing_funds (id, owner_id, nested_user_id, date_key, amount, is_nested, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (id) DO UPDATE SET amount=EXCLUDED.amount, updated_at=EXCLUDED.updated_at
           WHERE balancing_funds.owner_id = EXCLUDED.owner_id`,
          [bf.id, ownerId, bf.nestedUserId ?? null, bf.dateKey ?? null, bf.amount, bf.isNested, Number(bf.updatedAt ?? now)]
        );
        counts.balancingFunds += 1;
      }

      for (const inv of parsed.investments) {
        await client.query(
          `INSERT INTO investments (id, owner_id, amount, date, investor_name, mode, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (id) DO UPDATE SET amount=EXCLUDED.amount, date=EXCLUDED.date, investor_name=EXCLUDED.investor_name, mode=EXCLUDED.mode
           WHERE investments.owner_id = EXCLUDED.owner_id`,
          [inv.id, ownerId, inv.amount, inv.date, inv.investorName, inv.mode, Number(inv.createdAt ?? now)]
        );
        counts.investments += 1;
      }

      for (const e of parsed.expenses) {
        await client.query(
          `INSERT INTO expenses (id, owner_id, amount, date, description, mode, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (id) DO UPDATE SET amount=EXCLUDED.amount, date=EXCLUDED.date, description=EXCLUDED.description, mode=EXCLUDED.mode
           WHERE expenses.owner_id = EXCLUDED.owner_id`,
          [e.id, ownerId, e.amount, e.date, e.description, e.mode, Number(e.createdAt ?? now)]
        );
        counts.expenses += 1;
      }

      return { ok: true as const, merged: counts };
    });

    if ("error" in result) {
      return badRequest(result.error ?? "Restore failed.", result.status);
    }
    return NextResponse.json(result);
  } catch (err) {
    return apiError(err);
  }
}
