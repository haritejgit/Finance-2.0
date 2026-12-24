import { maskAadhaar } from "@/lib/domain/money";
import type {
  BlockedIdentity,
  Customer,
  Expense,
  Investment,
  Loan,
  MoveMeta,
  Payment,
  PaymentKind,
  PaymentMode,
  PaymentType,
  RouteHistorySegment,
  Village,
  VillageHistorySegment,
} from "@/lib/domain/types";

export function mapVillageRow(row: Record<string, unknown>): Village {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    name: String(row.name),
    dayOfWeek: String(row.day_of_week),
    shift: row.shift === "Evening" ? "Evening" : "Morning",
    routeHistory: Array.isArray(row.route_history) ? (row.route_history as RouteHistorySegment[]) : [],
    createdAt: Number(row.created_at),
  };
}

export function mapCustomerRow(row: Record<string, unknown>): Customer {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    villageId: String(row.village_id),
    numericalId: row.numerical_id !== null && row.numerical_id !== undefined ? Number(row.numerical_id) : null,
    name: String(row.name),
    phone: String(row.phone ?? ""),
    altPhone: String(row.alt_phone ?? ""),
    aadhaar: String(row.aadhaar ?? ""),
    locationDesc: String(row.location_desc ?? ""),
    latitude: row.latitude !== null && row.latitude !== undefined ? Number(row.latitude) : null,
    longitude: row.longitude !== null && row.longitude !== undefined ? Number(row.longitude) : null,
    idDocSubmitted: Boolean(row.id_doc_submitted),
    photoSubmitted: Boolean(row.photo_submitted),
    chequeRequired: Boolean(row.cheque_required),
    chequeSubmitted: Boolean(row.cheque_submitted),
    coBorrowerName: String(row.co_borrower_name ?? ""),
    coBorrowerId: row.co_borrower_id !== null && row.co_borrower_id !== undefined ? Number(row.co_borrower_id) : null,
    active: row.active !== false,
    isBlockedTombstone: Boolean(row.is_blocked_tombstone),
    createdAt: Number(row.created_at),
    cycleStartDay: Number(row.cycle_start_day ?? 0),
    villageHistory: Array.isArray(row.village_history) ? (row.village_history as VillageHistorySegment[]) : [],
    moveMeta: row.move_meta ? (row.move_meta as MoveMeta) : null,
    customRecommendedAmount:
      row.custom_recommended_amount !== null && row.custom_recommended_amount !== undefined
        ? Number(row.custom_recommended_amount)
        : null,
    renewalRevision: Number(row.renewal_revision ?? 0),
  };
}

/**
 * Masks sensitive Aadhaar identifiers before returning customer payloads to browsers.
 */
export function mapPublicCustomerRow(row: Record<string, unknown>): Customer {
  const c = mapCustomerRow(row);
  return {
    ...c,
    aadhaar: maskAadhaar(c.aadhaar),
  };
}

export function mapLoanRow(row: Record<string, unknown>): Loan {
  const mode = (row.disbursement_mode === "PHONE" || row.payment_mode === "PHONE" ? "PHONE" : "CASH") as PaymentMode;
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    customerId: String(row.customer_id),
    principal: Number(row.principal),
    interest: Number(row.interest),
    totalPayable: Number(row.total_payable),
    balance: Number(row.balance),
    startDate: Number(row.start_date),
    status: (row.status === "CLOSED" || row.status === "RENEWED" ? row.status : "ACTIVE"),
    disbursementMode: mode,
    paymentMode: mode,
    processingFeeCharged:
      row.processing_fee_charged === null || row.processing_fee_charged === undefined
        ? null
        : Boolean(row.processing_fee_charged),
    processingFeeAmount:
      row.processing_fee_amount !== null && row.processing_fee_amount !== undefined
        ? Number(row.processing_fee_amount)
        : null,
    createdAt: Number(row.created_at),
  };
}

export function mapPaymentRow(row: Record<string, unknown>): Payment {
  const paymentMode = (row.payment_mode === "PHONE" ? "PHONE" : "CASH") as PaymentMode;
  const paymentType = (
    row.payment_type === "DUE" || row.payment_type === "RENEWAL_CLOSURE" ? row.payment_type : "REGULAR"
  ) as PaymentType;
  const type = (
    row.type === "DUE" || row.type === "PHONE" ? row.type : "CASH"
  ) as PaymentKind;

  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    loanId: String(row.loan_id),
    customerId: String(row.customer_id),
    amount: Number(row.amount),
    date: Number(row.date),
    weekNumber: Number(row.week_number ?? 0),
    paymentType,
    paymentMode,
    type,
    notes: String(row.notes ?? ""),
    nestedUserId: row.nested_user_id ? String(row.nested_user_id) : null,
    autoDue: Boolean(row.auto_due),
    createdAt: Number(row.created_at),
  };
}

export function mapExpenseRow(row: Record<string, unknown>): Expense {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    amount: Number(row.amount),
    date: Number(row.date),
    description: String(row.description ?? ""),
    mode: row.mode === "PHONE" ? "PHONE" : "CASH",
    createdAt: Number(row.created_at),
  };
}

export function mapInvestmentRow(row: Record<string, unknown>): Investment {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    amount: Number(row.amount),
    date: Number(row.date),
    investorName: String(row.investor_name ?? ""),
    mode: row.mode === "PHONE" ? "PHONE" : "CASH",
    createdAt: Number(row.created_at),
  };
}

export function mapBlockedRow(row: Record<string, unknown>): BlockedIdentity {
  return {
    ownerId: String(row.owner_id),
    aadhaar: String(row.aadhaar),
    reason: String(row.reason ?? ""),
    blockedBy: String(row.blocked_by ?? ""),
    blockedAt: Number(row.blocked_at),
  };
}
