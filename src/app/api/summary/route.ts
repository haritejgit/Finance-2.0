import { NextResponse } from "next/server";
import { requireSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError } from "@/lib/server/http";
import {
  mapExpenseRow,
  mapInvestmentRow,
  mapLoanRow,
  mapPaymentRow,
  mapPublicCustomerRow,
  mapVillageRow,
} from "@/lib/server/mappers";
import {
  startOfLocalDay,
  startOfLocalMondayWeek,
  startOfLocalMonth,
} from "@/lib/domain/dates";
import {
  calculateProcessingFeeAndNet,
  calculateWeeklyTarget,
  classifyCustomerState,
  isRealCollection,
  selectCurrentLoan,
} from "@/lib/domain/loans";
import { formatBookNumber } from "@/lib/domain/money";
import { computeWallets } from "@/lib/domain/wallets";
import type { Loan, Payment } from "@/lib/domain/types";

export const dynamic = "force-dynamic";

type SummaryPeriod = "today" | "week" | "month";

export async function GET(req: Request) {
  try {
    const { profile, ownerId } = await requireSession();
    const isOwner = profile.role === "owner";

    const url = new URL(req.url);
    const periodParam = url.searchParams.get("period");
    const period: SummaryPeriod =
      periodParam === "week" || periodParam === "month" ? periodParam : "today";
    const villageFilter = url.searchParams.get("villageId")?.trim() || "all";
    const shiftParam = url.searchParams.get("shift");
    const shiftFilter =
      shiftParam === "Morning" || shiftParam === "Evening" ? shiftParam : "all";
    const txPage = Math.max(1, Number.parseInt(url.searchParams.get("txPage") || "1", 10) || 1);
    const txLimit = Math.min(50, Math.max(5, Number.parseInt(url.searchParams.get("txLimit") || "15", 10) || 15));

    const now = Date.now();
    const todayStart = startOfLocalDay(now);
    const periodStart =
      period === "today"
        ? todayStart
        : period === "week"
          ? startOfLocalMondayWeek(now)
          : startOfLocalMonth(now);

    const [villagesRes, customersRes, loansRes, paymentsRes, expensesRes, investmentsRes] =
      await Promise.all([
        query(`SELECT * FROM villages WHERE owner_id = $1 ORDER BY name ASC`, [ownerId]),
        query(
          `SELECT * FROM customers WHERE owner_id = $1 ORDER BY numerical_id ASC NULLS LAST, name ASC`,
          [ownerId]
        ),
        query(`SELECT * FROM loans WHERE owner_id = $1 ORDER BY start_date DESC, created_at DESC`, [ownerId]),
        query(`SELECT * FROM payments WHERE owner_id = $1 ORDER BY date DESC, created_at DESC`, [ownerId]),
        isOwner
          ? query(`SELECT * FROM expenses WHERE owner_id = $1 ORDER BY date DESC`, [ownerId])
          : Promise.resolve({ rows: [] }),
        isOwner
          ? query(`SELECT * FROM investments WHERE owner_id = $1 ORDER BY date DESC`, [ownerId])
          : Promise.resolve({ rows: [] }),
      ]);

    const allVillages = villagesRes.rows.map(mapVillageRow);
    const customers = customersRes.rows.map(mapPublicCustomerRow);
    const loans = loansRes.rows.map(mapLoanRow);
    const payments = paymentsRes.rows.map(mapPaymentRow);
    const expenses = expensesRes.rows.map(mapExpenseRow);
    const investments = investmentsRes.rows.map(mapInvestmentRow);

    const matchingVillages = allVillages.filter((v) => {
      if (villageFilter !== "all" && v.id !== villageFilter) return false;
      if (shiftFilter !== "all" && v.shift !== shiftFilter) return false;
      return true;
    });
    const matchingVillageIds = new Set(matchingVillages.map((v) => v.id));

    const customersById = new Map(customers.map((c) => [c.id, c]));
    const villagesById = new Map(allVillages.map((v) => [v.id, v]));

    const realCustomers = customers.filter(
      (c) => !c.isBlockedTombstone && matchingVillageIds.has(c.villageId)
    );
    const matchingCustomerIds = new Set(realCustomers.map((c) => c.id));

    const loansByCustomer = new Map<string, Loan[]>();
    for (const l of loans) {
      const list = loansByCustomer.get(l.customerId) ?? [];
      list.push(l);
      loansByCustomer.set(l.customerId, list);
    }

    const paymentsByLoan = new Map<string, Payment[]>();
    for (const p of payments) {
      const list = paymentsByLoan.get(p.loanId) ?? [];
      list.push(p);
      paymentsByLoan.set(p.loanId, list);
    }

    const realCollections = payments.filter(
      (p) => isRealCollection(p) && matchingCustomerIds.has(p.customerId)
    );
    const paidTodayCustomerIds = new Set<string>(
      realCollections.filter((p) => p.date >= todayStart).map((p) => p.customerId)
    );

    const collectedToday = realCollections
      .filter((p) => p.date >= todayStart)
      .reduce((sum, p) => sum + p.amount, 0);
    const collectedPeriod = realCollections
      .filter((p) => p.date >= periodStart)
      .reduce((sum, p) => sum + p.amount, 0);

    const matchingLoans = loans.filter((l) => matchingCustomerIds.has(l.customerId));
    const disbursedToday = matchingLoans
      .filter((l) => l.startDate >= todayStart)
      .reduce((sum, l) => sum + calculateProcessingFeeAndNet(l).netDisbursement, 0);
    const disbursedPeriod = matchingLoans
      .filter((l) => l.startDate >= periodStart)
      .reduce((sum, l) => sum + calculateProcessingFeeAndNet(l).netDisbursement, 0);

    let activeCustomersCount = 0;
    let pendingCount = 0;
    let overdueCount = 0;
    let totalPendingExpected = 0;
    let totalOutstandingBalance = 0;

    const villageStatsMap = new Map<
      string,
      {
        villageId: string;
        villageName: string;
        dayOfWeek: string;
        shift: string;
        activeCustomers: number;
        collected: number;
        disbursed: number;
        pendingCount: number;
        overdueCount: number;
        outstandingBalance: number;
      }
    >();

    for (const v of matchingVillages) {
      villageStatsMap.set(v.id, {
        villageId: v.id,
        villageName: v.name,
        dayOfWeek: v.dayOfWeek,
        shift: v.shift,
        activeCustomers: 0,
        collected: 0,
        disbursed: 0,
        pendingCount: 0,
        overdueCount: 0,
        outstandingBalance: 0,
      });
    }

    for (const c of realCustomers) {
      const cLoans = loansByCustomer.get(c.id) ?? [];
      const activeLoan = selectCurrentLoan(cLoans.filter((l) => l.status === "ACTIVE"));
      const loanPays = activeLoan ? (paymentsByLoan.get(activeLoan.id) ?? []) : [];
      const cls = classifyCustomerState(c, activeLoan, loanPays, paidTodayCustomerIds, now);
      const vRow = villageStatsMap.get(c.villageId);

      if (cls.state !== "closed" && activeLoan) {
        activeCustomersCount += 1;
        totalOutstandingBalance += activeLoan.balance;
        if (vRow) {
          vRow.activeCustomers += 1;
          vRow.outstandingBalance += activeLoan.balance;
        }
        if (cls.state === "overdue") {
          overdueCount += 1;
          if (vRow) vRow.overdueCount += 1;
        }
        if (cls.state === "pending" || cls.state === "overdue") {
          pendingCount += 1;
          totalPendingExpected += calculateWeeklyTarget(activeLoan.principal, activeLoan.balance);
          if (vRow) vRow.pendingCount += 1;
        }
      }
    }

    for (const p of realCollections) {
      if (p.date < periodStart) continue;
      const cust = customersById.get(p.customerId);
      if (!cust) continue;
      const vRow = villageStatsMap.get(cust.villageId);
      if (vRow) vRow.collected += p.amount;
    }

    for (const l of matchingLoans) {
      if (l.startDate < periodStart) continue;
      const cust = customersById.get(l.customerId);
      if (!cust) continue;
      const vRow = villageStatsMap.get(cust.villageId);
      if (vRow) vRow.disbursed += calculateProcessingFeeAndNet(l).netDisbursement;
    }

    const periodCollections = realCollections.filter((p) => p.date >= periodStart);
    const totalTx = periodCollections.length;
    const totalPages = Math.max(1, Math.ceil(totalTx / txLimit));
    const safePage = Math.min(txPage, totalPages);
    const sliceStart = (safePage - 1) * txLimit;
    const recentTransactions = periodCollections.slice(sliceStart, sliceStart + txLimit).map((p) => {
      const c = customersById.get(p.customerId);
      const v = c ? villagesById.get(c.villageId) : undefined;
      return {
        id: p.id,
        customerId: p.customerId,
        customerName: c?.name ?? "Customer",
        bookNumber: c ? formatBookNumber(c.numericalId, c.id) : "",
        villageName: v?.name ?? "",
        amount: p.amount,
        mode: p.paymentMode,
        paymentType: p.paymentType,
        date: p.date,
      };
    });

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

    return NextResponse.json({
      generatedAt: now,
      period,
      role: profile.role,
      metrics: {
        collectedToday,
        disbursedToday: isOwner ? disbursedToday : null,
        collectedPeriod,
        disbursedPeriod: isOwner ? disbursedPeriod : null,
        pendingCount,
        overdueCount,
        totalPendingExpected,
        totalOutstandingBalance,
        activeCustomersCount,
        cashWalletBalance: wallets ? wallets.cash.current : null,
        phonepeWalletBalance: wallets ? wallets.phone.current : null,
      },
      byVillage: [...villageStatsMap.values()],
      recentTransactions: {
        page: safePage,
        limit: txLimit,
        total: totalTx,
        totalPages,
        items: recentTransactions,
      },
    });
  } catch (err) {
    return apiError(err);
  }
}
