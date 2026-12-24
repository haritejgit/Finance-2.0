import {
  calculateProcessingFeeAndNet,
  getPaymentWalletMode,
  isRealCollection,
  normalizeMode,
} from "./loans.ts";
import { toFiniteNumber } from "./money.ts";
import type { Expense, Investment, Loan, Payment, WalletsSummary } from "./types.ts";

/**
 * PRD §7: Live Cash and PhonePe wallet formula from opening snapshot forward.
 * current = opening + real collections + investments - net disbursements - expenses
 * Missing or unrecognized mode counts as Cash. PhonePe is explicit PHONE only.
 * Dues do not move wallets. Do not round intermediate math.
 */
export function computeWallets(params: {
  cashOpeningBalance: number;
  phonepeOpeningBalance: number;
  walletOpeningDate: number | null;
  loans: Loan[];
  payments: Payment[];
  expenses: Expense[];
  investments: Investment[];
}): WalletsSummary {
  const openingDate =
    typeof params.walletOpeningDate === "number" && Number.isFinite(params.walletOpeningDate)
      ? params.walletOpeningDate
      : 0;

  const cash = {
    opening: Math.max(0, toFiniteNumber(params.cashOpeningBalance, 0)),
    collections: 0,
    investments: 0,
    disbursements: 0,
    expenses: 0,
    current: 0,
  };

  const phone = {
    opening: Math.max(0, toFiniteNumber(params.phonepeOpeningBalance, 0)),
    collections: 0,
    investments: 0,
    disbursements: 0,
    expenses: 0,
    current: 0,
  };

  for (const p of params.payments) {
    if (!isRealCollection(p)) continue;
    if (p.date < openingDate) continue;
    const mode = getPaymentWalletMode(p);
    const amt = Math.max(0, toFiniteNumber(p.amount, 0));
    if (mode === "PHONE") phone.collections += amt;
    else cash.collections += amt;
  }

  for (const inv of params.investments) {
    if (inv.date < openingDate) continue;
    const mode = normalizeMode(inv.mode);
    const amt = Math.max(0, toFiniteNumber(inv.amount, 0));
    if (mode === "PHONE") phone.investments += amt;
    else cash.investments += amt;
  }

  for (const loan of params.loans) {
    if (loan.startDate < openingDate) continue;
    const mode = normalizeMode(loan.disbursementMode ?? loan.paymentMode);
    const { netDisbursement } = calculateProcessingFeeAndNet(loan);
    if (mode === "PHONE") phone.disbursements += netDisbursement;
    else cash.disbursements += netDisbursement;
  }

  for (const exp of params.expenses) {
    if (exp.date < openingDate) continue;
    const mode = normalizeMode(exp.mode);
    const amt = Math.max(0, toFiniteNumber(exp.amount, 0));
    if (mode === "PHONE") phone.expenses += amt;
    else cash.expenses += amt;
  }

  cash.current = cash.opening + cash.collections + cash.investments - cash.disbursements - cash.expenses;
  phone.current = phone.opening + phone.collections + phone.investments - phone.disbursements - phone.expenses;

  return {
    cash,
    phone,
    totalAvailable: cash.current + phone.current,
    openingDate: params.walletOpeningDate,
  };
}
