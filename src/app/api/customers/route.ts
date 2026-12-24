import { NextResponse } from "next/server";
import { requireOwnerSession, generateId } from "@/lib/server/auth";
import { withTransaction } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { getIdempotentReplay, readIdempotencyKey, saveIdempotentReplay } from "@/lib/server/idempotency";
import { assertAadhaarAllowed } from "@/lib/server/ledger";
import { mapLoanRow, mapPublicCustomerRow } from "@/lib/server/mappers";
import { getIsoWeekLabel } from "@/lib/domain/dates";
import { calculateLoanTotals, calculateStandardProcessingFee } from "@/lib/domain/loans";
import { customerWithLoanCreateSchema } from "@/lib/domain/validation";

export async function POST(req: Request) {
  try {
    const { ownerId } = await requireOwnerSession();
    const idempotencyKey = readIdempotencyKey(req);
    const body = customerWithLoanCreateSchema.parse(await req.json());

    const result = await withTransaction(async (client) => {
      const replay = await getIdempotentReplay(client, ownerId, "customer:create", idempotencyKey);
      if (replay) return { replay };
      // Lock village to serialize book number assignment
      const vilRes = await client.query(
        `SELECT * FROM villages WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [body.villageId, ownerId]
      );
      if (vilRes.rows.length === 0) {
        return { error: "Village not found.", status: 404 as const };
      }
      const villageName = String(vilRes.rows[0].name);

      // PRD §6.9: Blocked & duplicate Aadhaar check
      const aadhaarError = await assertAadhaarAllowed(client, ownerId, body.aadhaar);
      if (aadhaarError) {
        return { error: aadhaarError, status: 400 as const };
      }

      // Book number logic (PRD §5.3 & §13.3): includes tombstones
      let bookNumber: number;
      if (body.numericalId !== null && body.numericalId !== undefined) {
        const dupNum = await client.query(
          `SELECT id, name FROM customers WHERE owner_id = $1 AND village_id = $2 AND numerical_id = $3 LIMIT 1`,
          [ownerId, body.villageId, body.numericalId]
        );
        if (dupNum.rows.length > 0) {
          return {
            error: `Book number #${String(body.numericalId).padStart(4, "0")} is already taken in this village.`,
            status: 400 as const,
          };
        }
        bookNumber = body.numericalId;
      } else {
        const maxRes = await client.query(
          `SELECT COALESCE(MAX(numerical_id), 0)::int AS max_id
           FROM customers WHERE owner_id = $1 AND village_id = $2`,
          [ownerId, body.villageId]
        );
        bookNumber = Number(maxRes.rows[0]?.max_id ?? 0) + 1;
      }

      const now = Date.now();
      const customerId = generateId("cus");
      const loanId = generateId("ln");
      const cycleStartDay = new Date(body.startDate).getDay();
      const isoWeek = getIsoWeekLabel(body.startDate);
      const villageHistory = [
        {
          villageId: body.villageId,
          villageName,
          fromIsoWeek: isoWeek,
          toIsoWeek: null,
          bookNumber,
        },
      ];

      const { principal, interest, totalPayable } = calculateLoanTotals(body.principal);
      const feeCharged = body.processingFeeCharged !== false;
      const feeAmount = feeCharged
        ? body.processingFeeAmount !== null && body.processingFeeAmount !== undefined
          ? body.processingFeeAmount
          : calculateStandardProcessingFee(principal)
        : 0;

      const custRes = await client.query(
        `INSERT INTO customers (
          id, owner_id, village_id, numerical_id, name, phone, alt_phone, aadhaar,
          location_desc, latitude, longitude, id_doc_submitted, photo_submitted,
          cheque_required, cheque_submitted, co_borrower_name, co_borrower_id,
          active, is_blocked_tombstone, created_at, cycle_start_day, village_history,
          move_meta, custom_recommended_amount, renewal_revision
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8,
          $9, $10, $11, $12, $13,
          $14, $15, $16, $17,
          TRUE, FALSE, $18, $19, $20::jsonb,
          NULL, NULL, 0
        ) RETURNING *`,
        [
          customerId,
          ownerId,
          body.villageId,
          bookNumber,
          body.name,
          body.phone,
          body.altPhone,
          body.aadhaar,
          body.locationDesc,
          body.latitude,
          body.longitude,
          body.idDocSubmitted,
          body.photoSubmitted,
          body.chequeRequired,
          body.chequeSubmitted,
          body.coBorrowerName,
          body.coBorrowerId,
          now,
          cycleStartDay,
          JSON.stringify(villageHistory),
        ]
      );

      const loanRes = await client.query(
        `INSERT INTO loans (
          id, owner_id, customer_id, principal, interest, total_payable, balance,
          start_date, status, disbursement_mode, payment_mode,
          processing_fee_charged, processing_fee_amount, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $6, $7, 'ACTIVE', $8, $8, $9, $10, $11)
        RETURNING *`,
        [
          loanId,
          ownerId,
          customerId,
          principal,
          interest,
          totalPayable,
          body.startDate,
          body.disbursementMode,
          feeCharged,
          feeAmount,
          now,
        ]
      );

      const responseBody = {
        customer: mapPublicCustomerRow(custRes.rows[0]),
        loan: mapLoanRow(loanRes.rows[0]),
      };
      await saveIdempotentReplay(client, ownerId, "customer:create", idempotencyKey, 201, responseBody);
      return { responseBody };
    });

    if ("replay" in result && result.replay) {
      return NextResponse.json(result.replay.body, { status: result.replay.status });
    }
    if ("error" in result) {
      return badRequest(result.error ?? "Unable to create customer.", result.status);
    }

    return NextResponse.json(result.responseBody, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
