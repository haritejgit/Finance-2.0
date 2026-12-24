import { NextResponse } from "next/server";
import { requireOwnerSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError } from "@/lib/server/http";
import {
  mapCustomerRow,
  mapExpenseRow,
  mapInvestmentRow,
  mapLoanRow,
  mapPaymentRow,
  mapVillageRow,
} from "@/lib/server/mappers";

/**
 * PRD §13.10: Backup JSON file v1 containing ONLY this owner's operational records.
 * Never exports private notes or wallet opening snapshot!
 */
export async function GET() {
  try {
    const { ownerId } = await requireOwnerSession();
    const [villages, customers, loans, payments, balancingFunds, investments, expenses] = await Promise.all([
      query(`SELECT * FROM villages WHERE owner_id = $1`, [ownerId]),
      query(`SELECT * FROM customers WHERE owner_id = $1`, [ownerId]),
      query(`SELECT * FROM loans WHERE owner_id = $1`, [ownerId]),
      query(`SELECT * FROM payments WHERE owner_id = $1`, [ownerId]),
      query(`SELECT * FROM balancing_funds WHERE owner_id = $1`, [ownerId]),
      query(`SELECT * FROM investments WHERE owner_id = $1`, [ownerId]),
      query(`SELECT * FROM expenses WHERE owner_id = $1`, [ownerId]),
    ]);

    const iso = new Date().toISOString().replace(/[:.]/g, "-");
    const payload = {
      version: 1,
      ownerId,
      exportedAt: new Date().toISOString(),
      villages: villages.rows.map(mapVillageRow),
      customers: customers.rows.map(mapCustomerRow),
      loans: loans.rows.map(mapLoanRow),
      payments: payments.rows.map(mapPaymentRow),
      balancingFunds: balancingFunds.rows.map((r) => ({
        id: String(r.id),
        ownerId: String(r.owner_id),
        nestedUserId: r.nested_user_id ? String(r.nested_user_id) : null,
        dateKey: r.date_key ? String(r.date_key) : null,
        amount: Number(r.amount),
        isNested: Boolean(r.is_nested),
        updatedAt: Number(r.updated_at),
      })),
      investments: investments.rows.map(mapInvestmentRow),
      expenses: expenses.rows.map(mapExpenseRow),
    };

    return new NextResponse(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="karthikeya-backup-${iso}.json"`,
      },
    });
  } catch (err) {
    return apiError(err);
  }
}
