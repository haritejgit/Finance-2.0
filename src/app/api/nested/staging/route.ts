import { NextResponse } from "next/server";
import { z } from "zod";
import { generateId, requireSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";

const stagingCreateSchema = z.object({
  customerId: z.string().trim().min(1).max(120),
  customerName: z.string().trim().max(160).optional().default(""),
  amount: z.number().finite().min(0).max(1e12),
  date: z.number().finite().min(0),
  type: z.enum(["payment", "DUE", "RENEWAL_CLOSURE", "RENEWAL_DISBURSEMENT"]),
  notes: z.string().max(1000).optional().default(""),
  processingFeeCharged: z.boolean().optional(),
  processingFeeAmount: z.number().finite().min(0).optional(),
});

export async function GET() {
  try {
    const { profile, ownerId } = await requireSession();
    const res =
      profile.role === "owner"
        ? await query(
            `SELECT st.*, na.label AS account_label, na.email AS account_email
             FROM nested_staging_transactions st
             LEFT JOIN nested_accounts na ON na.id = st.nested_user_id
             WHERE st.owner_id = $1 AND st.exported = FALSE
             ORDER BY st.date ASC, st.created_at ASC`,
            [ownerId]
          )
        : await query(
            `SELECT st.*, NULL::text AS account_label, NULL::text AS account_email
             FROM nested_staging_transactions st
             WHERE st.owner_id = $1 AND st.nested_user_id = $2 AND st.exported = FALSE
             ORDER BY st.date DESC, st.created_at DESC`,
            [ownerId, profile.id]
          );

    return NextResponse.json({
      items: res.rows.map((r) => ({
        id: String(r.id),
        ownerId: String(r.owner_id),
        nestedUserId: String(r.nested_user_id),
        accountLabel: r.account_label ? String(r.account_label) : r.account_email ? String(r.account_email) : "Nested Account",
        customerId: String(r.customer_id),
        customerName: String(r.customer_name),
        amount: Number(r.amount),
        date: Number(r.date),
        type: String(r.type),
        notes: String(r.notes),
        exported: Boolean(r.exported),
        createdAt: Number(r.created_at),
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
      return badRequest("Only nested collectors create staging rows.", 403);
    }
    const body = stagingCreateSchema.parse(await req.json());

    // Verify customerId belongs to this owner (either existing customer or nested collector's temp customer)
    if (body.customerId.startsWith("temp_cust_")) {
      const tempCheck = await query(
        `SELECT id FROM nested_temp_customers WHERE id = $1 AND owner_id = $2 AND nested_user_id = $3 LIMIT 1`,
        [body.customerId, ownerId, profile.id]
      );
      if (tempCheck.rows.length === 0) {
        return badRequest("Temporary customer not found.", 404);
      }
    } else {
      const custCheck = await query(
        `SELECT id FROM customers WHERE id = $1 AND owner_id = $2 LIMIT 1`,
        [body.customerId, ownerId]
      );
      if (custCheck.rows.length === 0) {
        return badRequest("Customer not found.", 404);
      }
    }

    const id = generateId("stg");
    const now = Date.now();

    // PRD §14.2: Never change owner loan balances here; exported always starts FALSE.
    await query(
      `INSERT INTO nested_staging_transactions (
        id, owner_id, nested_user_id, customer_id, customer_name, amount, date, type, notes,
        exported, processing_fee_charged, processing_fee_amount, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,FALSE,$10,$11,$12)`,
      [
        id,
        ownerId,
        profile.id,
        body.customerId,
        body.customerName,
        body.type === "DUE" ? 0 : body.amount,
        body.date,
        body.type,
        body.notes,
        body.processingFeeCharged ?? null,
        body.processingFeeAmount ?? null,
        now,
      ]
    );
    return NextResponse.json({ id }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
