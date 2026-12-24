import { NextResponse } from "next/server";
import { z } from "zod";
import { generateId, requireSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { calculateStandardProcessingFee } from "@/lib/domain/loans";

const tempCustSchema = z.object({
  numericalId: z.number().int().min(0).optional().default(0),
  name: z.string().trim().min(1, "Customer name is required.").max(160),
  phone: z.string().trim().max(24).optional().default(""),
  altPhone: z.string().trim().max(24).optional().default(""),
  aadhaar: z.string().trim().max(20).optional().default(""),
  coBorrowerName: z.string().trim().max(160).optional().default(""),
  coBorrowerId: z.number().finite().min(0).nullable().optional().default(null),
  locationDesc: z.string().trim().max(300).optional().default(""),
  latitude: z.number().finite().min(-90).max(90).nullable().optional().default(null),
  longitude: z.number().finite().min(-180).max(180).nullable().optional().default(null),
  villageId: z.string().trim().min(1).max(80),
  principal: z.number().finite().gt(0).max(1e12),
  processingFeeCharged: z.boolean().optional().default(true),
  processingFeeAmount: z.number().finite().min(0).optional(),
  disbursementMode: z.enum(["CASH", "PHONE"]).optional().default("CASH"),
});

export async function GET() {
  try {
    const { profile, ownerId } = await requireSession();
    const res =
      profile.role === "owner"
        ? await query(`SELECT * FROM nested_temp_customers WHERE owner_id = $1 ORDER BY created_at DESC`, [ownerId])
        : await query(
            `SELECT * FROM nested_temp_customers WHERE owner_id = $1 AND nested_user_id = $2 ORDER BY created_at DESC`,
            [ownerId, profile.id]
          );

    return NextResponse.json({
      tempCustomers: res.rows.map((r) => ({
        id: String(r.id),
        numericalId: Number(r.numerical_id),
        name: String(r.name),
        phone: String(r.phone),
        altPhone: String(r.alt_phone),
        aadhaar: String(r.aadhaar),
        coBorrowerName: String(r.co_borrower_name),
        coBorrowerId: r.co_borrower_id !== null ? Number(r.co_borrower_id) : null,
        locationDesc: String(r.location_desc),
        latitude: r.latitude !== null ? Number(r.latitude) : null,
        longitude: r.longitude !== null ? Number(r.longitude) : null,
        villageId: String(r.village_id),
        ownerId: String(r.owner_id),
        nestedUserId: String(r.nested_user_id),
        createdAt: Number(r.created_at),
        active: Boolean(r.active),
        temporary: Boolean(r.temporary),
        principal: Number(r.principal),
        processingFeeCharged: Boolean(r.processing_fee_charged),
        processingFeeAmount: Number(r.processing_fee_amount),
        disbursementMode: r.disbursement_mode === "PHONE" ? "PHONE" : "CASH",
        realCustomerId: r.real_customer_id ? String(r.real_customer_id) : null,
        realLoanId: r.real_loan_id ? String(r.real_loan_id) : null,
      })),
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const { profile, ownerId } = await requireSession();
    if (profile.role !== "nested") {
      return badRequest("Only nested collectors create temporary customers.", 403);
    }
    const body = tempCustSchema.parse(await req.json());
    const vil = await query(`SELECT id FROM villages WHERE id = $1 AND owner_id = $2`, [body.villageId, ownerId]);
    if (vil.rows.length === 0) return badRequest("Village not found.", 404);

    const feeAmt = body.processingFeeCharged
      ? Math.min(body.principal, body.processingFeeAmount ?? calculateStandardProcessingFee(body.principal))
      : 0;
    const id = generateId("temp_cust");
    const now = Date.now();

    await query(
      `INSERT INTO nested_temp_customers (
        id, numerical_id, name, phone, alt_phone, aadhaar, co_borrower_name, co_borrower_id,
        location_desc, latitude, longitude, village_id, owner_id, nested_user_id, created_at,
        active, temporary, principal, processing_fee_charged, processing_fee_amount, disbursement_mode
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,TRUE,TRUE,$16,$17,$18,$19)`,
      [
        id,
        body.numericalId,
        body.name,
        body.phone,
        body.altPhone,
        body.aadhaar,
        body.coBorrowerName,
        body.coBorrowerId,
        body.locationDesc,
        body.latitude,
        body.longitude,
        body.villageId,
        ownerId,
        profile.id,
        now,
        body.principal,
        body.processingFeeCharged,
        feeAmt,
        body.disbursementMode,
      ]
    );

    return NextResponse.json({ id, temporary: true }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
