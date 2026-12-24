import { MS_PER_DAY, startOfIstPersonalCycle, startOfLocalDay } from "./dates.ts";
import { toFiniteNumber } from "./money.ts";
import type {
  CreditScoreResult,
  Customer,
  CustomerDashboardState,
  DueAlert,
  Loan,
  Payment,
  PaymentMode,
  Village,
} from "./types.ts";

export const FLAT_INTEREST_RATE = 0.2;
export const TOTAL_PAYABLE_MULTIPLIER = 1.2;

export function normalizeMode(mode: unknown): PaymentMode {
  return mode === "PHONE" ? "PHONE" : "CASH";
}

/**
 * PRD §6.1: Flat 20% interest, total payable = principal * 1.2
 */
export function calculateLoanTotals(principal: number): {
  principal: number;
  interest: number;
  totalPayable: number;
} {
  const p = toFiniteNumber(principal, 0);
  const interest = p * FLAT_INTEREST_RATE;
  const totalPayable = p * TOTAL_PAYABLE_MULTIPLIER;
  return { principal: p, interest, totalPayable };
}

/**
 * PRD §6.3: Standard fee = floor(principal / 1000) * 20
 */
export function calculateStandardProcessingFee(principal: number): number {
  const p = Math.max(0, toFiniteNumber(principal, 0));
  return Math.floor(p / 1000) * 20;
}

/**
 * PRD §6.3: Missing processingFeeCharged means standard fee applies!
 */
export function calculateProcessingFeeAndNet(loan: {
  principal: number;
  processingFeeCharged?: boolean | null;
  processingFeeAmount?: number | null;
}): { fee: number; netDisbursement: number; feeApplied: boolean } {
  const principal = Math.max(0, toFiniteNumber(loan.principal, 0));
  const charged = loan.processingFeeCharged;

  let fee = 0;
  let feeApplied = true;

  if (charged === false) {
    fee = 0;
    feeApplied = false;
  } else if (charged === true) {
    const stored = loan.processingFeeAmount;
    fee = typeof stored === "number" && Number.isFinite(stored) && stored >= 0
      ? stored
      : calculateStandardProcessingFee(principal);
    feeApplied = true;
  } else {
    // Missing/undefined/null on legacy loan => standard fee applies
    fee = calculateStandardProcessingFee(principal);
    feeApplied = true;
  }

  return {
    fee,
    netDisbursement: Math.max(0, principal - fee),
    feeApplied,
  };
}

/**
 * PRD §6.2: Suggested weekly target = min(current balance, max(1, round(principal / 10)))
 * NOT total payable / 10!
 */
export function calculateWeeklyTarget(principal: number, balance: number): number {
  const b = Math.max(0, toFiniteNumber(balance, 0));
  const p = Math.max(0, toFiniteNumber(principal, 0));
  if (b <= 0) return 0;
  const base = Math.max(1, Math.round(p / 10));
  return Math.min(b, base);
}

/**
 * PRD §5.5: Real collection test.
 * - renewal closure, OR
 * - regular / cash / phone and not a due, OR
 * - marked due with amount > 0 (legacy anomaly)
 */
export function isRealCollection(payment: {
  paymentType?: string | null;
  type?: string | null;
  amount: number;
}): boolean {
  const pType = (payment.paymentType ?? "").toUpperCase();
  const kind = (payment.type ?? "").toUpperCase();
  const amount = toFiniteNumber(payment.amount, 0);

  if (pType === "RENEWAL_CLOSURE") return true;
  const isDue = pType === "DUE" || kind === "DUE";
  if (isDue) return amount > 0;
  if (pType === "REGULAR" || kind === "CASH" || kind === "PHONE") return true;
  return false;
}

export function isDuePayment(payment: {
  paymentType?: string | null;
  type?: string | null;
  amount: number;
}): boolean {
  const pType = (payment.paymentType ?? "").toUpperCase();
  const kind = (payment.type ?? "").toUpperCase();
  return (pType === "DUE" || kind === "DUE") && toFiniteNumber(payment.amount, 0) === 0;
}

export function getPaymentWalletMode(payment: {
  type?: string | null;
  paymentMode?: string | null;
}): PaymentMode {
  if (payment.type === "PHONE") return "PHONE";
  return payment.paymentMode === "PHONE" ? "PHONE" : "CASH";
}

/**
 * PRD §5.4: For current screens, pick the ACTIVE loan with the latest startDate;
 * if no active loan, pick the newest loan overall.
 */
export function selectCurrentLoan(loans: Loan[]): Loan | null {
  if (loans.length === 0) return null;
  const active = loans.filter((l) => l.status === "ACTIVE");
  if (active.length > 0) {
    return [...active].sort((a, b) => b.startDate - a.startDate || b.createdAt - a.createdAt)[0];
  }
  return [...loans].sort((a, b) => b.startDate - a.startDate || b.createdAt - a.createdAt)[0];
}

/**
 * PRD §6.4: Reconcile loan balance and status from real collections.
 */
export function computeReconciledLoanState(
  loan: Pick<Loan, "totalPayable" | "status" | "balance">,
  payments: Payment[]
): { balance: number; status: Loan["status"]; changed: boolean } {
  if (loan.status === "RENEWED") {
    return {
      balance: 0,
      status: "RENEWED",
      changed: Math.round(loan.balance) !== 0,
    };
  }

  const collected = payments
    .filter((p) => isRealCollection(p))
    .reduce((sum, p) => sum + toFiniteNumber(p.amount, 0), 0);

  const rawBalance = Math.max(0, toFiniteNumber(loan.totalPayable, 0) - collected);
  const nextStatus: Loan["status"] = rawBalance === 0 ? "CLOSED" : "ACTIVE";
  const changed = Math.round(rawBalance) !== Math.round(loan.balance) || nextStatus !== loan.status;
  return { balance: rawBalance, status: nextStatus, changed };
}

/**
 * PRD §5.5: Ordinary collection week number (local calendar, 1-based; 0 if before loan start day).
 */
export function computeCollectionWeekNumber(loanStartMs: number, paymentMs: number): number {
  const startDay = startOfLocalDay(loanStartMs);
  const payDay = startOfLocalDay(paymentMs);
  if (payDay < startDay) return 0;
  const dayDiff = Math.floor((payDay - startDay) / MS_PER_DAY);
  return Math.floor(dayDiff / 7) + 1;
}

/**
 * PRD §6.5: Determine customer cycle weekday (0=Sun..6=Sat).
 */
export function resolveCycleStartDay(
  customer: Pick<Customer, "cycleStartDay" | "createdAt"> | null,
  loan: Pick<Loan, "startDate"> | null
): number {
  if (customer && Number.isInteger(customer.cycleStartDay) && customer.cycleStartDay >= 0 && customer.cycleStartDay <= 6) {
    return customer.cycleStartDay;
  }
  if (loan) return new Date(loan.startDate).getDay();
  if (customer) return new Date(customer.createdAt).getDay();
  return new Date().getDay();
}

/**
 * PRD §6.5: Personal-cycle due week number (1-based from first post-grace cycle).
 * A payment on or before the first cycle boundary is week 1.
 */
export function computePersonalCycleWeekNumber(
  loanStartMs: number,
  targetMs: number,
  cycleStartDay: number
): { weekNumber: number; cycleStartMs: number } {
  const firstPostGraceStart = startOfIstPersonalCycle(loanStartMs + 7 * MS_PER_DAY, cycleStartDay);
  const targetCycleStart = startOfIstPersonalCycle(targetMs, cycleStartDay);
  const index = Math.floor((targetCycleStart - firstPostGraceStart) / (7 * MS_PER_DAY));
  const weekNumber = Math.max(1, index + 1);
  return { weekNumber, cycleStartMs: targetCycleStart };
}

export function makeDuePaymentId(loanId: string, weekNumber: number): string {
  return `due_${loanId}_w${weekNumber}`;
}

/**
 * PRD §6.5: Find missing personal-cycle auto-dues for an ACTIVE loan.
 */
export function findMissingAutoDues(
  customer: Pick<Customer, "id" | "active" | "cycleStartDay" | "createdAt">,
  loan: Loan,
  loanPayments: Payment[],
  nowMs = Date.now()
): Array<{ id: string; weekNumber: number; cycleStartMs: number }> {
  if (customer.active === false || loan.status !== "ACTIVE" || loan.balance <= 0) {
    return [];
  }

  const cycleStartDay = resolveCycleStartDay(customer, loan);
  const firstPostGraceStart = startOfIstPersonalCycle(loan.startDate + 7 * MS_PER_DAY, cycleStartDay);
  const currentCycleStart = startOfIstPersonalCycle(nowMs, cycleStartDay);

  const missing: Array<{ id: string; weekNumber: number; cycleStartMs: number }> = [];
  const existingIds = new Set(loanPayments.map((p) => p.id));

  let cycleStart = firstPostGraceStart;
  let weekNumber = 1;
  // Iterate completed cycles strictly before current ongoing cycle
  while (cycleStart + 7 * MS_PER_DAY <= currentCycleStart) {
    const cycleEnd = cycleStart + 7 * MS_PER_DAY;
    const dueId = makeDuePaymentId(loan.id, weekNumber);

    const hasRealInCycle = loanPayments.some(
      (p) => isRealCollection(p) && p.date >= cycleStart && p.date < cycleEnd
    );
    const hasDueInCycle =
      existingIds.has(dueId) ||
      loanPayments.some(
        (p) => isDuePayment(p) && (p.weekNumber === weekNumber || (p.date >= cycleStart && p.date < cycleEnd))
      );

    if (!hasRealInCycle && !hasDueInCycle) {
      missing.push({ id: dueId, weekNumber, cycleStartMs: cycleStart });
    }

    cycleStart += 7 * MS_PER_DAY;
    weekNumber += 1;
    // Safety cap (~10 years)
    if (weekNumber > 520) break;
  }

  return missing;
}

/**
 * PRD §12: Dashboard overdue clock uses loan-start weeks (separate from personal cycle!)
 * Week index: 0 if payment <= start day, else ceil(dayDiff / 7) - 1.
 */
export function computeLoanStartWeekDueInfo(
  loan: Loan,
  loanPayments: Payment[],
  nowMs = Date.now()
): { dueCount: number; dueAmount: number; lastDueDate: number | null } {
  if (loan.status !== "ACTIVE" || loan.balance <= 0) {
    return { dueCount: 0, dueAmount: 0, lastDueDate: null };
  }

  const startDay = startOfLocalDay(loan.startDate);
  const todayStart = startOfLocalDay(nowMs);
  const elapsedDays = Math.floor((todayStart - startDay) / MS_PER_DAY);
  const completedWeeks = elapsedDays >= 7 ? Math.floor(elapsedDays / 7) : 0;

  const paidWeeks = new Set<number>();
  const explicitDueWeeks = new Map<number, number>();

  for (const p of loanPayments) {
    const payDay = startOfLocalDay(p.date);
    const diff = Math.floor((payDay - startDay) / MS_PER_DAY);
    const weekIdx = diff <= 0 ? 0 : Math.ceil(diff / 7) - 1;

    if (isRealCollection(p) && p.amount > 0) {
      paidWeeks.add(weekIdx);
    } else if (isDuePayment(p)) {
      const existing = explicitDueWeeks.get(weekIdx) ?? 0;
      explicitDueWeeks.set(weekIdx, Math.max(existing, p.date));
    }
  }

  let dueCount = 0;
  let lastDueDate: number | null = null;

  // Completed unpaid weeks (0-indexed: week 0 covers days 1..7, week 1 covers 8..14, etc.)
  for (let w = 0; w < completedWeeks; w++) {
    if (!paidWeeks.has(w)) {
      dueCount += 1;
      const impliedDate = startDay + (w + 1) * 7 * MS_PER_DAY;
      const explicitDate = explicitDueWeeks.get(w);
      const effectiveDate = explicitDate ?? impliedDate;
      if (lastDueDate === null || effectiveDate > lastDueDate) {
        lastDueDate = effectiveDate;
      }
      explicitDueWeeks.delete(w);
    }
  }

  // Remaining explicit dues not already counted
  for (const [, d] of explicitDueWeeks) {
    dueCount += 1;
    if (lastDueDate === null || d > lastDueDate) {
      lastDueDate = d;
    }
  }

  const weekly = calculateWeeklyTarget(loan.principal, loan.balance);
  const dueAmount = Math.min(loan.balance, weekly * dueCount);
  return { dueCount, dueAmount, lastDueDate };
}

/**
 * PRD §12: Customer dashboard state classification.
 */
export function classifyCustomerState(
  customer: Customer,
  activeLoan: Loan | null,
  loanPayments: Payment[],
  recentCustomerIdsToday: Set<string>,
  nowMs = Date.now()
): { state: CustomerDashboardState; dueCount: number; dueAmount: number; lastDueDate: number | null } {
  if (!customer.active || !activeLoan || activeLoan.status !== "ACTIVE" || activeLoan.balance <= 0) {
    return { state: "closed", dueCount: 0, dueAmount: 0, lastDueDate: null };
  }

  const dueInfo = computeLoanStartWeekDueInfo(activeLoan, loanPayments, nowMs);
  const thirtyDaysAgo = nowMs - 30 * MS_PER_DAY;

  if (dueInfo.dueCount > 0 && dueInfo.lastDueDate !== null && dueInfo.lastDueDate >= thirtyDaysAgo) {
    return { state: "overdue", ...dueInfo };
  }

  if (recentCustomerIdsToday.has(customer.id)) {
    return { state: "paid", ...dueInfo };
  }

  return { state: "pending", ...dueInfo };
}

/**
 * PRD §12: Build sorted due alerts (capped at 80).
 */
export function buildDueAlerts(
  customers: Customer[],
  loansByCustomer: Map<string, Loan[]>,
  paymentsByLoan: Map<string, Payment[]>,
  villagesById: Map<string, Village>,
  nowMs = Date.now(),
  limit = 80
): DueAlert[] {
  const alerts: DueAlert[] = [];

  for (const customer of customers) {
    if (customer.isBlockedTombstone || !customer.active) continue;
    const loans = loansByCustomer.get(customer.id) ?? [];
    const activeLoan = selectCurrentLoan(loans.filter((l) => l.status === "ACTIVE"));
    if (!activeLoan || activeLoan.balance <= 0) continue;

    const loanPayments = paymentsByLoan.get(activeLoan.id) ?? [];
    const info = computeLoanStartWeekDueInfo(activeLoan, loanPayments, nowMs);
    if (info.dueCount <= 0 || info.lastDueDate === null) continue;

    const village = villagesById.get(customer.villageId);
    alerts.push({
      customerId: customer.id,
      customerName: customer.name,
      villageId: customer.villageId,
      villageName: village?.name ?? "",
      numericalId: customer.numericalId,
      loanId: activeLoan.id,
      balance: activeLoan.balance,
      weeklyAmount: calculateWeeklyTarget(activeLoan.principal, activeLoan.balance),
      dueCount: info.dueCount,
      dueAmount: info.dueAmount,
      lastDueDate: info.lastDueDate,
    });
  }

  alerts.sort((a, b) => b.dueCount - a.dueCount || b.lastDueDate - a.lastDueDate);
  return alerts.slice(0, limit);
}

/**
 * PRD §11.1: Credit score (300–900) for customer profile.
 */
export function calculateCreditScore(
  activeLoan: Loan | null,
  allCustomerPayments: Payment[],
  nowMs = Date.now()
): CreditScoreResult {
  const paidEventsList = allCustomerPayments.filter((p) => isRealCollection(p) && p.amount > 0);
  const dueEventsList = allCustomerPayments.filter((p) => isDuePayment(p));
  const paidEvents = paidEventsList.length;
  const dueCount = dueEventsList.length;

  let score: number;

  if (paidEvents === 0 && dueCount === 0) {
    score = activeLoan && activeLoan.status === "ACTIVE" && activeLoan.balance > 0 ? 680 : 750;
  } else {
    score = 720;
    score += Math.min(95, paidEvents * 9);

    let progress = 0;
    if (activeLoan && activeLoan.status === "ACTIVE" && activeLoan.totalPayable > 0) {
      progress = Math.max(0, Math.min(1, (activeLoan.totalPayable - activeLoan.balance) / activeLoan.totalPayable));
    } else if (paidEvents > 0) {
      progress = 1;
    }
    score += Math.round(progress * 80);

    const totalEvents = paidEvents + dueCount;
    const dueRate = totalEvents > 0 ? dueCount / totalEvents : 0;
    score -= Math.round(dueRate * 260);
    score -= Math.min(90, dueCount * 18);

    if (dueCount > 0) {
      const latestDue = Math.max(...dueEventsList.map((d) => d.date));
      const daysSinceDue = (nowMs - latestDue) / MS_PER_DAY;
      if (daysSinceDue <= 14) {
        score -= 55;
      } else if (daysSinceDue > 45) {
        score += 25;
      }
    }

    if (!activeLoan || activeLoan.status !== "ACTIVE" || activeLoan.balance <= 0) {
      score += 35;
    }
  }

  score = Math.round(Math.max(300, Math.min(900, score)));
  const band: CreditScoreResult["band"] =
    score >= 800 ? "excellent" : score >= 700 ? "good" : score >= 600 ? "fair" : "attention";

  let summary: string;
  if (dueCount === 0 && paidEvents > 0) {
    summary = "Clean repayment behavior with no due marks.";
  } else if (dueCount > 0) {
    summary = `${dueCount} due mark(s) found in repayment history.`;
  } else {
    summary = "No repayment events yet; score uses the active loan baseline.";
  }

  return { score, band, summary, paidEvents, dueCount };
}
