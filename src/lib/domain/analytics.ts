import { MS_PER_DAY, startOfLocalDay, startOfLocalMondayWeek, startOfLocalMonth } from "./dates.ts";
import {
  calculateProcessingFeeAndNet,
  calculateWeeklyTarget,
  classifyCustomerState,
  isDuePayment,
  isRealCollection,
  selectCurrentLoan,
} from "./loans.ts";
import { toFiniteNumber } from "./money.ts";
import type { Customer, Expense, Investment, Loan, Payment, Village } from "./types.ts";

export interface InvestmentPlan {
  id: string;
  ownerId: string;
  name: string;
  currentBalance: number;
  monthlyContribution: number;
  annualReturnPercent: number;
  withdrawalStart: number;
  monthlyWithdrawal: number;
  endDate: number | null;
  minimumBalance: number;
  notes: string;
  status: "active" | "paused";
  updatedAt: number;
}

export interface PlanProjectionRow {
  monthStart: number;
  label: string;
  balance: number;
  contribution: number;
  withdrawal: number;
}

export interface PlanProjectionResult {
  rows: PlanProjectionRow[];
  balanceAtStart: number;
  monthsUntilStart: number;
  successfulWithdrawals: number;
  firstShortfallDate: number | null;
  remainingBalance: number;
  sustainable: boolean;
}

export interface CashFlowRadarResult {
  currentCash: number;
  weeklyPace: number;
  onTimePercent: number;
  receivables: number;
  minimumReserve: number;
  horizons: Array<{
    days: 7 | 30 | 90;
    expectedCollections: number;
    plannedWithdrawals: number;
    projectedCash: number;
    belowMinimum: boolean;
    shortfall: number;
  }>;
}

export interface RiskItem {
  customerId: string;
  customerName: string;
  villageId: string;
  villageName: string;
  numericalId: number | null;
  loanId: string;
  principal: number;
  balance: number;
  dueCount: number;
  daysOverdue: number;
  score: number;
  tone: "calm" | "warning" | "severe";
}

export interface InsightsSummary {
  activeLoansCount: number;
  disbursedThisMonth: number;
  recoveredThisMonth: number;
  expectedThisWeek: number;
  actualThisWeek: number;
  weekStrip: Array<{ dateMs: number; label: string; hasCollection: boolean }>;
  risks: RiskItem[];
}

export interface StatementGroupedLine {
  label: string;
  amount: number;
}

export interface AccountStatement {
  periodLabel: string;
  villageLabel: string;
  accountEmail: string | null;
  balancingFund: number;
  investments: StatementGroupedLine[];
  totalInvestments: number;
  subtotalAfterInvestments: number;
  collectionsTotal: number;
  disbursementsTotal: number;
  subtotalAfterOps: number;
  expenses: StatementGroupedLine[];
  totalExpenses: number;
  finalTotal: number;
  hasTransactions: boolean;
}

/**
 * PRD §10: Investment-plan projection up to 240 months.
 */
export function projectInvestmentPlan(
  plan: Omit<InvestmentPlan, "ownerId" | "updatedAt">,
  nowMs = Date.now()
): PlanProjectionResult {
  const startMonthDate = new Date(nowMs);
  startMonthDate.setDate(1);
  startMonthDate.setHours(0, 0, 0, 0);

  const wStart = new Date(plan.withdrawalStart);
  wStart.setDate(1);
  wStart.setHours(0, 0, 0, 0);
  const wStartIndex =
    (wStart.getFullYear() - startMonthDate.getFullYear()) * 12 +
    (wStart.getMonth() - startMonthDate.getMonth());

  let endIndex: number | null = null;
  if (plan.endDate !== null && Number.isFinite(plan.endDate)) {
    const endD = new Date(plan.endDate);
    endD.setDate(1);
    endD.setHours(0, 0, 0, 0);
    endIndex =
      (endD.getFullYear() - startMonthDate.getFullYear()) * 12 +
      (endD.getMonth() - startMonthDate.getMonth());
  }

  const annual = Math.max(-99, Math.min(100, toFiniteNumber(plan.annualReturnPercent, 0)));
  const monthlyRate = Math.pow(1 + annual / 100, 1 / 12) - 1;
  const minBalance = Math.max(0, toFiniteNumber(plan.minimumBalance, 0));
  const monthlyContrib = Math.max(0, toFiniteNumber(plan.monthlyContribution, 0));
  const monthlyWithdraw = Math.max(0, toFiniteNumber(plan.monthlyWithdrawal, 0));

  let balance = Math.max(0, toFiniteNumber(plan.currentBalance, 0));
  let balanceAtStart = wStartIndex <= 0 ? balance : 0;
  let reachedStart = false;
  let successfulWithdrawals = 0;
  let firstShortfallDate: number | null = null;
  const rows: PlanProjectionRow[] = [];

  const monthFmt = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric" });

  for (let m = 0; m < 240; m++) {
    if (endIndex !== null && m > endIndex) break;
    const d = new Date(startMonthDate.getFullYear(), startMonthDate.getMonth() + m, 1);
    const ts = d.getTime();
    let contribution = 0;
    let withdrawal = 0;

    if (m < wStartIndex) {
      contribution = monthlyContrib;
      balance = (balance + contribution) * (1 + monthlyRate);
    } else {
      if (!reachedStart) {
        reachedStart = true;
        balanceAtStart = balance;
      }
      if (plan.status === "active") {
        if (balance - monthlyWithdraw < minBalance) {
          firstShortfallDate = ts;
          rows.push({
            monthStart: ts,
            label: monthFmt.format(d),
            balance,
            contribution: 0,
            withdrawal: 0,
          });
          break;
        }
        withdrawal = monthlyWithdraw;
        balance = (balance - withdrawal) * (1 + monthlyRate);
        successfulWithdrawals += 1;
      } else {
        balance = balance * (1 + monthlyRate);
      }
    }

    rows.push({
      monthStart: ts,
      label: monthFmt.format(d),
      balance,
      contribution,
      withdrawal,
    });
  }

  return {
    rows,
    balanceAtStart: reachedStart ? balanceAtStart : balance,
    monthsUntilStart: Math.max(0, wStartIndex),
    successfulWithdrawals,
    firstShortfallDate,
    remainingBalance: balance,
    sustainable: firstShortfallDate === null && plan.status === "active" && reachedStart,
  };
}

/**
 * PRD §9: Cash-flow radar (receivables are NEVER added to current cash!).
 * Loans that start today are excluded from the radar's weekly scheduled total.
 */
export function computeCashFlowRadar(params: {
  currentCash: number;
  customers: Customer[];
  loans: Loan[];
  payments: Payment[];
  plans: InvestmentPlan[];
  minimumReserve: number;
  nowMs?: number;
}): CashFlowRadarResult {
  const now = params.nowMs ?? Date.now();
  const todayStart = startOfLocalDay(now);
  const safeCash = Math.max(0, toFiniteNumber(params.currentCash, 0));
  const safeReserve = Math.max(0, toFiniteNumber(params.minimumReserve, 0));

  const loansByCustomer = new Map<string, Loan[]>();
  for (const l of params.loans) {
    const list = loansByCustomer.get(l.customerId) ?? [];
    list.push(l);
    loansByCustomer.set(l.customerId, list);
  }
  const paymentsByLoan = new Map<string, Payment[]>();
  for (const p of params.payments) {
    const list = paymentsByLoan.get(p.loanId) ?? [];
    list.push(p);
    paymentsByLoan.set(p.loanId, list);
  }
  const paidToday = new Set(
    params.payments.filter((p) => isRealCollection(p) && p.date >= todayStart).map((p) => p.customerId)
  );

  let weeklyPace = 0;
  let receivables = 0;
  let openCount = 0;
  let onTimeCount = 0;

  for (const c of params.customers) {
    if (c.isBlockedTombstone) continue;
    const activeLoan = selectCurrentLoan((loansByCustomer.get(c.id) ?? []).filter((l) => l.status === "ACTIVE"));
    const loanPays = activeLoan ? (paymentsByLoan.get(activeLoan.id) ?? []) : [];
    const cls = classifyCustomerState(c, activeLoan, loanPays, paidToday, now);

    if (cls.state !== "closed") {
      openCount += 1;
      if (cls.state === "paid" || cls.state === "pending") {
        onTimeCount += 1;
      }
      if (activeLoan && activeLoan.balance > 0) {
        receivables += activeLoan.balance;
        // PRD §6.2: exclude loans started today from radar weekly pace
        if (activeLoan.startDate < todayStart) {
          weeklyPace += calculateWeeklyTarget(activeLoan.principal, activeLoan.balance);
        }
      }
    }
  }

  const onTimePercent = openCount === 0 ? 100 : Math.max(0, Math.min(100, (onTimeCount / openCount) * 100));
  const activePlans = params.plans.filter((p) => p.status === "active");

  const horizons = ([7, 30, 90] as const).map((days) => {
    const rawExpected = weeklyPace * (days / 7) * (onTimePercent / 100);
    const expectedCollections = Math.min(receivables, Math.max(0, rawExpected));

    const horizonEnd = now + days * MS_PER_DAY;
    let plannedWithdrawals = 0;
    for (const plan of activePlans) {
      if (plan.withdrawalStart <= horizonEnd && (plan.endDate === null || plan.endDate >= now)) {
        const months = Math.max(1, Math.round(days / 30));
        if (days === 7) {
          // Only count withdrawal if start falls inside the 7-day window
          if (plan.withdrawalStart >= now && plan.withdrawalStart <= horizonEnd) {
            plannedWithdrawals += Math.max(0, plan.monthlyWithdrawal);
          }
        } else {
          const activeMonths =
            plan.withdrawalStart > now
              ? Math.max(0, Math.ceil((horizonEnd - plan.withdrawalStart) / (30 * MS_PER_DAY)))
              : months;
          plannedWithdrawals += Math.max(0, plan.monthlyWithdrawal) * activeMonths;
        }
      }
    }

    const projectedCash = safeCash + expectedCollections - plannedWithdrawals;
    const belowMinimum = projectedCash < safeReserve;
    const shortfall = Math.max(0, safeReserve - projectedCash);

    return {
      days,
      expectedCollections,
      plannedWithdrawals,
      projectedCash,
      belowMinimum,
      shortfall,
    };
  });

  return {
    currentCash: safeCash,
    weeklyPace,
    onTimePercent,
    receivables,
    minimumReserve: safeReserve,
    horizons,
  };
}

/**
 * PRD §11.2: Insights portfolio counts & Risk Score (0–100) sorted descending.
 */
export function computeInsights(params: {
  customers: Customer[];
  loans: Loan[];
  payments: Payment[];
  villages: Village[];
  nowMs?: number;
}): InsightsSummary {
  const now = params.nowMs ?? Date.now();
  const monthStart = startOfLocalMonth(now);
  const weekStart = startOfLocalMondayWeek(now);
  const villagesById = new Map(params.villages.map((v) => [v.id, v]));

  const loansByCustomer = new Map<string, Loan[]>();
  for (const l of params.loans) {
    const list = loansByCustomer.get(l.customerId) ?? [];
    list.push(l);
    loansByCustomer.set(l.customerId, list);
  }
  const paymentsByLoan = new Map<string, Payment[]>();
  for (const p of params.payments) {
    const list = paymentsByLoan.get(p.loanId) ?? [];
    list.push(p);
    paymentsByLoan.set(p.loanId, list);
  }

  const activeRows: Array<{ customer: Customer; loan: Loan; payments: Payment[] }> = [];
  for (const c of params.customers) {
    if (c.isBlockedTombstone || !c.active) continue;
    const activeLoan = selectCurrentLoan((loansByCustomer.get(c.id) ?? []).filter((l) => l.status === "ACTIVE"));
    if (!activeLoan || activeLoan.balance <= 0) continue;
    activeRows.push({ customer: c, loan: activeLoan, payments: paymentsByLoan.get(activeLoan.id) ?? [] });
  }

  const avgPrincipal =
    activeRows.length > 0
      ? activeRows.reduce((s, r) => s + r.loan.principal, 0) / activeRows.length
      : 0;

  // Expected this week WITHOUT the "started before today" filter (PRD §11.2)
  const expectedThisWeek = activeRows.reduce(
    (s, r) => s + calculateWeeklyTarget(r.loan.principal, r.loan.balance),
    0
  );

  const disbursedThisMonth = params.loans
    .filter((l) => l.startDate >= monthStart)
    .reduce((s, l) => s + l.principal, 0);

  const recoveredThisMonth = params.payments
    .filter((p) => isRealCollection(p) && p.date >= monthStart)
    .reduce((s, p) => s + p.amount, 0);

  const actualThisWeek = params.payments
    .filter((p) => isRealCollection(p) && p.date >= weekStart)
    .reduce((s, p) => s + p.amount, 0);

  const dayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const weekStrip = dayNames.map((label, idx) => {
    const dStart = weekStart + idx * MS_PER_DAY;
    const dEnd = dStart + MS_PER_DAY;
    const hasCollection = params.payments.some(
      (p) => isRealCollection(p) && p.amount > 0 && p.date >= dStart && p.date < dEnd
    );
    return { dateMs: dStart, label, hasCollection };
  });

  const risks: RiskItem[] = activeRows
    .map(({ customer, loan, payments }) => {
      const dueCount = payments.filter((p) => isDuePayment(p)).length;
      const nonDuePays = payments.filter((p) => isRealCollection(p) && p.amount > 0);
      let daysOverdue = 14;
      if (nonDuePays.length > 0) {
        const lastPay = Math.max(...nonDuePays.map((p) => p.date));
        const wholeDays = Math.floor((now - lastPay) / MS_PER_DAY);
        daysOverdue = Math.max(0, wholeDays - 7);
      }

      const consistency = Math.min(35, dueCount * 10);
      const overdueScore = Math.min(45, daysOverdue * 3);
      const amountScore =
        avgPrincipal > 0 ? Math.min(20, Math.max(0, (loan.principal / avgPrincipal - 1) * 20)) : 0;
      const score = Math.round(Math.min(100, consistency + overdueScore + amountScore));
      const tone: RiskItem["tone"] = score < 40 ? "calm" : score <= 70 ? "warning" : "severe";

      return {
        customerId: customer.id,
        customerName: customer.name,
        villageId: customer.villageId,
        villageName: villagesById.get(customer.villageId)?.name ?? "",
        numericalId: customer.numericalId,
        loanId: loan.id,
        principal: loan.principal,
        balance: loan.balance,
        dueCount,
        daysOverdue,
        score,
        tone,
      };
    })
    .sort((a, b) => b.score - a.score);

  return {
    activeLoansCount: activeRows.length,
    disbursedThisMonth,
    recoveredThisMonth,
    expectedThisWeek,
    actualThisWeek,
    weekStrip,
    risks,
  };
}

/**
 * PRD §8: Strip redundant trailing "expense" suffix before grouping, case-insensitively.
 */
function normalizeExpenseLabel(desc: string): string {
  const cleaned = desc.trim().replace(/\s+expenses?$/i, "").trim();
  return cleaned || desc.trim() || "Expense";
}

/**
 * PRD §8: Period Account Statement builder (NEVER includes private wallet openings!).
 */
export function buildAccountStatement(params: {
  startMs: number;
  endMs: number;
  villageId?: string | null;
  balancingFund: number;
  accountEmail: string | null;
  villages: Village[];
  customers: Customer[];
  loans: Loan[];
  payments: Payment[];
  expenses: Expense[];
  investments: Investment[];
  periodLabel: string;
}): AccountStatement {
  const villagesById = new Map(params.villages.map((v) => [v.id, v]));
  const customersById = new Map(params.customers.map((c) => [c.id, c]));
  const filterVid = params.villageId || null;

  const invGroups = new Map<string, number>();
  let totalInvestments = 0;
  for (const inv of params.investments) {
    if (inv.date < params.startMs || inv.date > params.endMs) continue;
    const key = inv.investorName.trim() || "Investment";
    invGroups.set(key, (invGroups.get(key) ?? 0) + inv.amount);
    totalInvestments += inv.amount;
  }

  let collectionsTotal = 0;
  for (const p of params.payments) {
    if (!isRealCollection(p)) continue;
    if (p.date < params.startMs || p.date > params.endMs) continue;
    const cust = customersById.get(p.customerId);
    if (!cust || !villagesById.has(cust.villageId)) continue;
    if (filterVid && cust.villageId !== filterVid) continue;
    collectionsTotal += p.amount;
  }

  let disbursementsTotal = 0;
  for (const l of params.loans) {
    if (l.startDate < params.startMs || l.startDate > params.endMs) continue;
    const cust = customersById.get(l.customerId);
    if (!cust || !villagesById.has(cust.villageId)) continue;
    if (filterVid && cust.villageId !== filterVid) continue;
    disbursementsTotal += calculateProcessingFeeAndNet(l).netDisbursement;
  }

  const expGroups = new Map<string, number>();
  let totalExpenses = 0;
  for (const e of params.expenses) {
    if (e.date < params.startMs || e.date > params.endMs) continue;
    const key = normalizeExpenseLabel(e.description);
    expGroups.set(key, (expGroups.get(key) ?? 0) + e.amount);
    totalExpenses += e.amount;
  }

  const bf = Math.max(0, toFiniteNumber(params.balancingFund, 0));
  const subtotalAfterInvestments = bf + totalInvestments;
  const subtotalAfterOps = subtotalAfterInvestments + collectionsTotal - disbursementsTotal;
  const finalTotal = subtotalAfterOps - totalExpenses;
  const hasTransactions =
    totalInvestments > 0 || collectionsTotal > 0 || disbursementsTotal > 0 || totalExpenses > 0;

  return {
    periodLabel: params.periodLabel,
    villageLabel: filterVid ? villagesById.get(filterVid)?.name ?? "Unknown" : "All Villages",
    accountEmail: params.accountEmail,
    balancingFund: bf,
    investments: [...invGroups.entries()]
      .map(([label, amount]) => ({ label, amount }))
      .sort((a, b) => b.amount - a.amount),
    totalInvestments,
    subtotalAfterInvestments,
    collectionsTotal,
    disbursementsTotal,
    subtotalAfterOps,
    expenses: [...expGroups.entries()]
      .map(([label, amount]) => ({ label, amount }))
      .sort((a, b) => b.amount - a.amount),
    totalExpenses,
    finalTotal,
    hasTransactions,
  };
}
