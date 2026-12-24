import { NextResponse } from "next/server";
import { requireOwnerSession } from "@/lib/server/auth";
import { withTransaction } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";

/**
 * PRD §13.10: Restore rejects different version, different owner, missing collection,
 * or record whose owner id does not match. MERGES by id; NEVER deletes absent records!
 */
export async function POST(req: Request) {
  try {
    const { ownerId } = await requireOwnerSession();
    const raw = (await req.json()) as Record<string, unknown>;

    if (!raw || typeof raw !== "object") return badRequest("Invalid backup file.");
    if (raw.version !== 1) return badRequest("Unsupported backup version. Expected version 1.");
    if (raw.ownerId !== ownerId) return badRequest("This backup belongs to a different account.");

    const requiredKeys = [
      "villages",
      "customers",
      "loans",
      "payments",
      "balancingFunds",
      "investments",
      "expenses",
    ] as const;

    for (const key of requiredKeys) {
      if (!Array.isArray(raw[key])) {
        return badRequest(`Backup file is missing collection: ${key}.`);
      }
      for (const item of raw[key] as Array<Record<string, unknown>>) {
        if (!item || typeof item !== "object" || item.ownerId !== ownerId || typeof item.id !== "string") {
          return badRequest(`Record owner ID mismatch or invalid record in ${key}.`);
        }
      }
    }

    const summary = await withTransaction(async (client) => {
      const counts = {
        villages: 0,
        customers: 0,
        loans: 0,
        payments: 0,
        balancingFunds: 0,
        investments: 0,
        expenses: 0,
      };

      for (const v of raw.villages as Array<Record<string, unknown>>) {
        await client.query(
          `INSERT INTO villages (id, owner_id, name, day_of_week, shift, route_history, created_at)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
           ON CONFLICT (id) DO UPDATE SET
             name=EXCLUDED.name, day_of_week=EXCLUDED.day_of_week, shift=EXCLUDED.shift,
             route_history=EXCLUDED.route_history`,
          [v.id, ownerId, v.name, v.dayOfWeek, v.shift, JSON.stringify(v.routeHistory ?? []), Number(v.createdAt ?? Date.now())]
        );
        counts.villages += 1;
      }

      for (const c of raw.customers as Array<Record<string, unknown>>) {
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
            renewal_revision=EXCLUDED.renewal_revision`,
          [
            c.id, ownerId, c.villageId, c.numericalId ?? null, c.name, c.phone ?? "", c.altPhone ?? "",
            c.aadhaar ?? "", c.locationDesc ?? "", c.latitude ?? null, c.longitude ?? null,
            Boolean(c.idDocSubmitted), Boolean(c.photoSubmitted), Boolean(c.chequeRequired),
            Boolean(c.chequeSubmitted), c.coBorrowerName ?? "", c.coBorrowerId ?? null,
            c.active !== false, Boolean(c.isBlockedTombstone), Number(c.createdAt ?? Date.now()),
            Number(c.cycleStartDay ?? 0), JSON.stringify(c.villageHistory ?? []),
            c.moveMeta ? JSON.stringify(c.moveMeta) : null, c.customRecommendedAmount ?? null,
            Number(c.renewalRevision ?? 0),
          ]
        );
        counts.customers += 1;
      }

      for (const l of raw.loans as Array<Record<string, unknown>>) {
        await client.query(
          `INSERT INTO loans (
            id, owner_id, customer_id, principal, interest, total_payable, balance,
            start_date, status, disbursement_mode, payment_mode,
            processing_fee_charged, processing_fee_amount, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,$12,$13)
          ON CONFLICT (id) DO UPDATE SET
            principal=EXCLUDED.principal, interest=EXCLUDED.interest, total_payable=EXCLUDED.total_payable,
            balance=EXCLUDED.balance, start_date=EXCLUDED.start_date, status=EXCLUDED.status,
            disbursement_mode=EXCLUDED.disbursement_mode, payment_mode=EXCLUDED.payment_mode,
            processing_fee_charged=EXCLUDED.processing_fee_charged, processing_fee_amount=EXCLUDED.processing_fee_amount`,
          [
            l.id, ownerId, l.customerId, Number(l.principal), Number(l.interest),
            Number(l.totalPayable), Number(l.balance), Number(l.startDate),
            l.status, l.disbursementMode === "PHONE" ? "PHONE" : "CASH",
            l.processingFeeCharged === undefined ? null : l.processingFeeCharged,
            l.processingFeeAmount === undefined ? null : l.processingFeeAmount,
            Number(l.createdAt ?? Date.now()),
          ]
        );
        counts.loans += 1;
      }

      for (const p of raw.payments as Array<Record<string, unknown>>) {
        await client.query(
          `INSERT INTO payments (
            id, owner_id, loan_id, customer_id, amount, date, week_number,
            payment_type, payment_mode, type, notes, nested_user_id, auto_due, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
          ON CONFLICT (id) DO UPDATE SET
            amount=EXCLUDED.amount, date=EXCLUDED.date, week_number=EXCLUDED.week_number,
            payment_type=EXCLUDED.payment_type, payment_mode=EXCLUDED.payment_mode,
            type=EXCLUDED.type, notes=EXCLUDED.notes, auto_due=EXCLUDED.auto_due`,
          [
            p.id, ownerId, p.loanId, p.customerId, Number(p.amount), Number(p.date),
            Number(p.weekNumber ?? 0), p.paymentType, p.paymentMode === "PHONE" ? "PHONE" : "CASH",
            p.type, p.notes ?? "", p.nestedUserId ?? null, Boolean(p.autoDue),
            Number(p.createdAt ?? Date.now()),
          ]
        );
        counts.payments += 1;
      }

      for (const bf of raw.balancingFunds as Array<Record<string, unknown>>) {
        await client.query(
          `INSERT INTO balancing_funds (id, owner_id, nested_user_id, date_key, amount, is_nested, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (id) DO UPDATE SET amount=EXCLUDED.amount, updated_at=EXCLUDED.updated_at`,
          [bf.id, ownerId, bf.nestedUserId ?? null, bf.dateKey ?? null, Number(bf.amount), Boolean(bf.isNested), Number(bf.updatedAt ?? Date.now())]
        );
        counts.balancingFunds += 1;
      }

      for (const inv of raw.investments as Array<Record<string, unknown>>) {
        await client.query(
          `INSERT INTO investments (id, owner_id, amount, date, investor_name, mode, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (id) DO UPDATE SET amount=EXCLUDED.amount, date=EXCLUDED.date, investor_name=EXCLUDED.investor_name, mode=EXCLUDED.mode`,
          [inv.id, ownerId, Number(inv.amount), Number(inv.date), inv.investorName ?? "", inv.mode === "PHONE" ? "PHONE" : "CASH", Number(inv.createdAt ?? Date.now())]
        );
        counts.investments += 1;
      }

      for (const e of raw.expenses as Array<Record<string, unknown>>) {
        await client.query(
          `INSERT INTO expenses (id, owner_id, amount, date, description, mode, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (id) DO UPDATE SET amount=EXCLUDED.amount, date=EXCLUDED.date, description=EXCLUDED.description, mode=EXCLUDED.mode`,
          [e.id, ownerId, Number(e.amount), Number(e.date), e.description ?? "", e.mode === "PHONE" ? "PHONE" : "CASH", Number(e.createdAt ?? Date.now())]
        );
        counts.expenses += 1;
      }

      return counts;
    });

    return NextResponse.json({ ok: true, merged: summary });
  } catch (err) {
    return apiError(err);
  }
}
