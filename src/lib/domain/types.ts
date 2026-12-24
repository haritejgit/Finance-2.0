export type UserRole = "owner" | "nested";
export type Shift = "Morning" | "Evening";
export type PaymentMode = "CASH" | "PHONE";
export type PaymentKind = "CASH" | "PHONE" | "DUE";
export type PaymentType = "REGULAR" | "DUE" | "RENEWAL_CLOSURE";
export type LoanStatus = "ACTIVE" | "CLOSED" | "RENEWED";

export const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export type Weekday = (typeof WEEKDAYS)[number];

export interface RouteHistorySegment {
  dayOfWeek: string;
  shift: Shift;
  from: number;
  to: number | null;
}

export interface VillageHistorySegment {
  villageId: string;
  villageName: string;
  fromIsoWeek: string;
  toIsoWeek: string | null;
  bookNumber: number | null;
}

export interface MoveMeta {
  movedAt: number;
  previousVillageId: string;
  previousVillageName: string;
  previousBookNumber: number | null;
  fromVillageId: string;
  toVillageId: string;
  movedOnPersonalWeekDate: string;
  movedFromBookNumber: number | null;
}

export interface Profile {
  id: string;
  email: string | null;
  emailVerified: boolean;
  role: UserRole;
  parentOwnerId: string | null;
  active: boolean;
  displayName: string;
  accountNotes: string;
  cashOpeningBalance: number;
  phonepeOpeningBalance: number;
  walletOpeningDate: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface PublicProfile {
  id: string;
  email: string | null;
  emailVerified: boolean;
  role: UserRole;
  parentOwnerId: string | null;
  active: boolean;
  displayName: string;
}

export interface Village {
  id: string;
  ownerId: string;
  name: string;
  dayOfWeek: string;
  shift: Shift;
  routeHistory: RouteHistorySegment[];
  createdAt: number;
}

export interface Customer {
  id: string;
  ownerId: string;
  villageId: string;
  numericalId: number | null;
  name: string;
  phone: string;
  altPhone: string;
  aadhaar: string;
  locationDesc: string;
  latitude: number | null;
  longitude: number | null;
  idDocSubmitted: boolean;
  photoSubmitted: boolean;
  chequeRequired: boolean;
  chequeSubmitted: boolean;
  coBorrowerName: string;
  coBorrowerId: number | null;
  active: boolean;
  isBlockedTombstone: boolean;
  createdAt: number;
  cycleStartDay: number;
  villageHistory: VillageHistorySegment[];
  moveMeta: MoveMeta | null;
  customRecommendedAmount: number | null;
  renewalRevision: number;
}

export interface Loan {
  id: string;
  ownerId: string;
  customerId: string;
  principal: number;
  interest: number;
  totalPayable: number;
  balance: number;
  startDate: number;
  status: LoanStatus;
  disbursementMode: PaymentMode;
  paymentMode?: PaymentMode;
  processingFeeCharged: boolean | null;
  processingFeeAmount: number | null;
  createdAt: number;
}

export interface Payment {
  id: string;
  ownerId: string;
  loanId: string;
  customerId: string;
  amount: number;
  date: number;
  weekNumber: number;
  paymentType: PaymentType;
  paymentMode: PaymentMode;
  type: PaymentKind;
  notes: string;
  nestedUserId: string | null;
  autoDue: boolean;
  createdAt: number;
}

export interface Expense {
  id: string;
  ownerId: string;
  amount: number;
  date: number;
  description: string;
  mode: PaymentMode;
  createdAt: number;
}

export interface Investment {
  id: string;
  ownerId: string;
  amount: number;
  date: number;
  investorName: string;
  mode: PaymentMode;
  createdAt: number;
}

export interface BlockedIdentity {
  ownerId: string;
  aadhaar: string;
  reason: string;
  blockedBy: string;
  blockedAt: number;
}

export type CustomerDashboardState = "closed" | "overdue" | "pending" | "paid";

export interface DueAlert {
  customerId: string;
  customerName: string;
  villageId: string;
  villageName: string;
  numericalId: number | null;
  loanId: string;
  balance: number;
  weeklyAmount: number;
  dueCount: number;
  dueAmount: number;
  lastDueDate: number;
}

export interface WalletBreakdown {
  opening: number;
  collections: number;
  investments: number;
  disbursements: number;
  expenses: number;
  current: number;
}

export interface WalletsSummary {
  cash: WalletBreakdown;
  phone: WalletBreakdown;
  totalAvailable: number;
  openingDate: number | null;
}

export interface CreditScoreResult {
  score: number;
  band: "excellent" | "good" | "fair" | "attention";
  summary: string;
  paidEvents: number;
  dueCount: number;
}
