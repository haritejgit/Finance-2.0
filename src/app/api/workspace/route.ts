import { NextResponse } from "next/server";
import { requireSession, toPublicProfile } from "@/lib/server/auth";
import { withTransaction } from "@/lib/server/db";
import { apiError } from "@/lib/server/http";
import { runAutoDuesIfNeeded } from "@/lib/server/ledger";
import {
  mapExpenseRow,
  mapInvestmentRow,
  mapLoanRow,
  mapPaymentRow,
  mapPublicCustomerRow,
  mapVillageRow,
} from "@/lib/server/mappers";
import { computeWallets } from "@/lib/domain/wallets";
import { computeCashFlowRadar } from "@/lib/domain/analytics";
import { mapPlanRow } from "@/lib/server/plans";

export async function GET() {
  try {
    const { profile, ownerId } = await requireSession();
    const isOwner = profile.role === "owner";

    const data = await withTransaction(async (client) => {
      // Run automatic personal-cycle due marking at most once/hour per owner
      await runAutoDuesIfNeeded(client, ownerId, false);

      const [
        villagesRes,
        customersRes,
        loansRes,
        paymentsRes,
        expensesRes,
        investmentsRes,
        blockedRes,
        plansRes,
        reserveRes,
        stagingRes,
        tempCustRes,
        stagingExpRes,
      ] = await Promise.all([
        client.query(`SELECT * FROM villages WHERE owner_id = $1 ORDER BY name ASC`, [ownerId]),
        client.query(`SELECT * FROM customers WHERE owner_id = $1 ORDER BY numerical_id ASC NULLS LAST, name ASC`, [ownerId]),
        client.query(`SELECT * FROM loans WHERE owner_id = $1 ORDER BY start_date DESC, created_at DESC`, [ownerId]),
        client.query(`SELECT * FROM payments WHERE owner_id = $1 ORDER BY date DESC, created_at DESC`, [ownerId]),
        isOwner
          ? client.query(`SELECT * FROM expenses WHERE owner_id = $1 ORDER BY date DESC, created_at DESC`, [ownerId])
          : Promise.resolve({ rows: [] }),
        isOwner
          ? client.query(`SELECT * FROM investments WHERE owner_id = $1 ORDER BY date DESC, created_at DESC`, [ownerId])
          : Promise.resolve({ rows: [] }),
        isOwner
          ? client.query(`SELECT COUNT(*)::int AS cnt FROM blocked_identities WHERE owner_id = $1`, [ownerId])
          : Promise.resolve({ rows: [{ cnt: 0 }] }),
        isOwner
          ? client.query(`SELECT * FROM investment_plans WHERE owner_id = $1`, [ownerId])
          : Promise.resolve({ rows: [] }),
        isOwner
          ? client.query(`SELECT minimum_cash_reserve FROM cashflow_settings WHERE owner_id = $1`, [ownerId])
          : Promise.resolve({ rows: [] }),
        isOwner
          ? client.query(
              `SELECT st.id, st.nested_user_id, st.customer_name, st.amount, st.date, st.type,
                      COALESCE(NULLIF(na.label, ''), na.email, 'Nested Account') AS group_label
               FROM nested_staging_transactions st
               LEFT JOIN nested_accounts na ON na.id = st.nested_user_id
               WHERE st.owner_id = $1 AND st.exported = FALSE
               ORDER BY st.date DESC, st.created_at DESC`,
              [ownerId]
            )
          : client.query(
              `SELECT id, nested_user_id, customer_name, amount, date, type, 'My Staging' AS group_label
               FROM nested_staging_transactions
               WHERE owner_id = $1 AND nested_user_id = $2 AND exported = FALSE
               ORDER BY date DESC, created_at DESC`,
              [ownerId, profile.id]
            ),
        isOwner
          ? Promise.resolve({ rows: [] })
          : client.query(
              `SELECT id, name, phone, village_id, principal, created_at
               FROM nested_temp_customers
               WHERE owner_id = $1 AND nested_user_id = $2 AND real_customer_id IS NULL
               ORDER BY created_at DESC`,
              [ownerId, profile.id]
            ),
        isOwner
          ? Promise.resolve({ rows: [] })
          : client.query(
              `SELECT id, amount, date, note
               FROM nested_staging_expenses
               WHERE owner_id = $1 AND nested_user_id = $2
               ORDER BY date DESC, created_at DESC LIMIT 10`,
              [ownerId, profile.id]
            ),
      ]);

      const villages = villagesRes.rows.map(mapVillageRow);
      const customers = customersRes.rows.map(mapPublicCustomerRow);
      const loans = loansRes.rows.map(mapLoanRow);
      const payments = paymentsRes.rows.map(mapPaymentRow);
      const expenses = expensesRes.rows.map(mapExpenseRow);
      const investments = investmentsRes.rows.map(mapInvestmentRow);
      const blockedCount = Number(blockedRes.rows[0]?.cnt ?? 0);

      const wallets = isOwner
        ? computeWallets({
            cashOpeningBalance: profile.cashOpeningBalance,
            phonepeOpeningBalance: profile.phonepeOpeningBalance,
            walletOpeningDate: profile.walletOpeningDate,
            loans,
            payments,
            expenses,
            investments,
          })
        : null;

      const radar =
        isOwner && wallets
          ? computeCashFlowRadar({
              currentCash: wallets.cash.current,
              customers,
              loans,
              payments,
              plans: plansRes.rows.map(mapPlanRow),
              minimumReserve: reserveRes.rows[0] ? Number(reserveRes.rows[0].minimum_cash_reserve) : 0,
            })
          : null;

      return {
        profile: toPublicProfile(profile),
        privateSettings: isOwner
          ? {
              accountNotes: profile.accountNotes,
              cashOpeningBalance: profile.cashOpeningBalance,
              phonepeOpeningBalance: profile.phonepeOpeningBalance,
              walletOpeningDate: profile.walletOpeningDate,
            }
          : null,
        villages,
        customers,
        loans,
        payments,
        expenses,
        investments,
        wallets,
        radar,
        blockedCount,
        nestedActivity: stagingRes.rows.map((r) => ({
          id: String(r.id),
          nestedUserId: String(r.nested_user_id),
          groupLabel: String(r.group_label),
          customerName: String(r.customer_name),
          amount: Number(r.amount),
          date: Number(r.date),
          type: String(r.type),
        })),
        tempCustomers: tempCustRes.rows.map((r) => ({
          id: String(r.id),
          name: String(r.name),
          phone: String(r.phone),
          villageId: String(r.village_id),
          principal: Number(r.principal),
          createdAt: Number(r.created_at),
        })),
        nestedExpenses: stagingExpRes.rows.map((r) => ({
          id: String(r.id),
          amount: Number(r.amount),
          date: Number(r.date),
          note: String(r.note),
        })),
      };
    });

    return NextResponse.json(data);
  } catch (err) {
    return apiError(err);
  }
}
