import {
  applyActionCode,
  confirmPasswordReset,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  verifyPasswordResetCode,
  type User,
} from "firebase/auth";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
} from "firebase/firestore";
import { z } from "zod";
import {
  getIsoWeekLabel,
  parseStrictYmd,
  startOfIstPersonalCycle,
  startOfLocalDay,
  startOfLocalMondayWeek,
  startOfLocalMonth,
  toDateInputValue,
} from "@/lib/domain/dates";
import { computeCashFlowRadar, type InvestmentPlan } from "@/lib/domain/analytics";
import {
  buildDueAlerts,
  calculateCreditScore,
  calculateLoanTotals,
  calculateProcessingFeeAndNet,
  calculateStandardProcessingFee,
  calculateWeeklyTarget,
  classifyCustomerState,
  computeCollectionWeekNumber,
  computePersonalCycleWeekNumber,
  computeReconciledLoanState,
  findMissingAutoDues,
  isDuePayment,
  isRealCollection,
  makeDuePaymentId,
  resolveCycleStartDay,
  selectCurrentLoan,
} from "@/lib/domain/loans";
import { formatBookNumber, maskAadhaar } from "@/lib/domain/money";
import type {
  Customer,
  Expense,
  Investment,
  Loan,
  MoveMeta,
  Payment,
  Profile,
  PublicProfile,
  RouteHistorySegment,
  Village,
  VillageHistorySegment,
} from "@/lib/domain/types";
import {
  blockedIdentitySchema,
  customerUpdateSchema,
  customerWithLoanCreateSchema,
  dueCreateSchema,
  expenseSchema,
  investmentSchema,
  paymentCreateSchema,
  paymentUpdateSchema,
  renewLoanSchema,
  villageCreateSchema,
  villageUpdateSchema,
  walletSettingsSchema,
} from "@/lib/domain/validation";
import { computeWallets } from "@/lib/domain/wallets";
import {
  clearCachedWorkspace,
  loadCachedWorkspace,
  saveCachedWorkspace,
  type WorkspaceCacheSnapshot,
} from "./cache";
import { getFirebaseAuth, getFirebaseDb, withSecondaryAuth } from "./config";
import {
  BackendHttpError,
  exportOwnerBackup,
  importLegacyFirebaseJson,
  restoreOwnerBackup,
} from "./backup";

const PLAN_INVALID_MSG =
  "Review the plan fields. Amounts must be valid and the annual return must be between −99% and 100%.";

const investmentPlanSchema = z.object({
  name: z.string().trim().min(1, PLAN_INVALID_MSG).max(120, PLAN_INVALID_MSG),
  currentBalance: z.number().finite().min(0, PLAN_INVALID_MSG).max(1e12, PLAN_INVALID_MSG),
  monthlyContribution: z.number().finite().min(0, PLAN_INVALID_MSG).max(1e12, PLAN_INVALID_MSG),
  annualReturnPercent: z.number().finite().min(-99, PLAN_INVALID_MSG).max(100, PLAN_INVALID_MSG),
  withdrawalStart: z.number().finite().gt(0, PLAN_INVALID_MSG),
  monthlyWithdrawal: z.number().finite().gt(0, PLAN_INVALID_MSG).max(1e12, PLAN_INVALID_MSG),
  endDate: z.number().finite().nullable().optional().default(null),
  minimumBalance: z.number().finite().min(0, PLAN_INVALID_MSG).max(1e12, PLAN_INVALID_MSG),
  notes: z.string().max(1000, PLAN_INVALID_MSG).optional().default(""),
  status: z.enum(["active", "paused"]).optional().default("active"),
});

const accountSettingsSchema = z.object({
  wallets: walletSettingsSchema.optional(),
  accountNotes: z.string().max(20_000, "Account notes cannot exceed 20,000 characters.").optional(),
});

const moveSchema = z.object({
  targetVillageId: z.string().trim().min(1).max(80),
});

const bulkSchema = z.object({
  date: z.number().finite().min(0),
  items: z
    .array(
      z.object({
        loanId: z.string().trim().min(1).max(80),
        customerId: z.string().trim().min(1).max(80),
        action: z.enum(["CASH", "PHONE", "DUE"]),
        amount: z.number().finite().min(0).optional().default(0),
      })
    )
    .min(1, "Select at least one entry."),
});

const createNestedSchema = z.object({
  email: z.string().trim().email("Enter a valid email address.").max(240),
  password: z.string().min(8, "Password must be at least 8 characters.").max(128),
  label: z.string().trim().max(120).optional().default("Vacation Cover"),
  openingFund: z.number().finite().min(0).optional().default(0),
});

const updateNestedSchema = z.object({
  active: z.boolean().optional(),
  label: z.string().trim().min(1).max(120).optional(),
  openingFund: z.number().finite().min(0).optional(),
});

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

const nestedExpenseSchema = z.object({
  amount: z.number().finite().gt(0).max(1e12),
  date: z.number().finite().min(0),
  note: z.string().trim().max(1000).optional().default(""),
});

const advisorSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(4000),
      })
    )
    .min(1)
    .max(20),
});

function genId(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 14)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${rand}`;
}

function safeIdemSuffix(key: string): string {
  return key.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
}

function toPublicProfile(profile: Profile): PublicProfile {
  return {
    id: profile.id,
    email: profile.email,
    emailVerified: profile.emailVerified,
    role: profile.role,
    parentOwnerId: profile.parentOwnerId,
    active: profile.active,
    displayName: profile.displayName,
  };
}

function sanitizeCustomer(c: Customer): Customer {
  return {
    ...c,
    aadhaar: maskAadhaar(c.aadhaar),
  };
}

function mapProfileDoc(uid: string, authUser: User, data: DocumentData): Profile {
  return {
    id: uid,
    email: String(data.email ?? authUser.email ?? ""),
    emailVerified: authUser.emailVerified,
    role: data.role === "nested" ? "nested" : "owner",
    parentOwnerId: data.parentOwnerId ? String(data.parentOwnerId) : null,
    active: data.active !== false,
    displayName: String(data.displayName ?? authUser.displayName ?? ""),
    accountNotes: String(data.accountNotes ?? ""),
    cashOpeningBalance: Number(data.cashOpeningBalance ?? 0),
    phonepeOpeningBalance: Number(data.phonepeOpeningBalance ?? 0),
    walletOpeningDate:
      data.walletOpeningDate !== null && data.walletOpeningDate !== undefined
        ? Number(data.walletOpeningDate)
        : null,
    createdAt: Number(data.createdAt ?? Date.now()),
    updatedAt: Number(data.updatedAt ?? Date.now()),
  };
}

function mapVillageDoc(id: string, data: DocumentData): Village {
  return {
    id,
    ownerId: String(data.ownerId ?? ""),
    name: String(data.name ?? ""),
    dayOfWeek: String(data.dayOfWeek ?? "Monday"),
    shift: data.shift === "Evening" ? "Evening" : "Morning",
    routeHistory: Array.isArray(data.routeHistory) ? (data.routeHistory as RouteHistorySegment[]) : [],
    createdAt: Number(data.createdAt ?? Date.now()),
  };
}

function mapCustomerDoc(id: string, data: DocumentData): Customer {
  return {
    id,
    ownerId: String(data.ownerId ?? ""),
    villageId: String(data.villageId ?? ""),
    numericalId:
      data.numericalId !== null && data.numericalId !== undefined ? Number(data.numericalId) : null,
    name: String(data.name ?? ""),
    phone: String(data.phone ?? ""),
    altPhone: String(data.altPhone ?? ""),
    aadhaar: String(data.aadhaar ?? ""),
    locationDesc: String(data.locationDesc ?? ""),
    latitude: data.latitude !== null && data.latitude !== undefined ? Number(data.latitude) : null,
    longitude: data.longitude !== null && data.longitude !== undefined ? Number(data.longitude) : null,
    idDocSubmitted: Boolean(data.idDocSubmitted),
    photoSubmitted: Boolean(data.photoSubmitted),
    chequeRequired: Boolean(data.chequeRequired),
    chequeSubmitted: Boolean(data.chequeSubmitted),
    coBorrowerName: String(data.coBorrowerName ?? ""),
    coBorrowerId:
      data.coBorrowerId !== null && data.coBorrowerId !== undefined ? Number(data.coBorrowerId) : null,
    active: data.active !== false,
    isBlockedTombstone: Boolean(data.isBlockedTombstone),
    createdAt: Number(data.createdAt ?? Date.now()),
    cycleStartDay: Number(data.cycleStartDay ?? 0),
    villageHistory: Array.isArray(data.villageHistory)
      ? (data.villageHistory as VillageHistorySegment[])
      : [],
    moveMeta: data.moveMeta && typeof data.moveMeta === "object" ? (data.moveMeta as MoveMeta) : null,
    customRecommendedAmount:
      data.customRecommendedAmount !== null && data.customRecommendedAmount !== undefined
        ? Number(data.customRecommendedAmount)
        : null,
    renewalRevision: Number(data.renewalRevision ?? 0),
  };
}

function mapLoanDoc(id: string, data: DocumentData): Loan {
  const mode = data.disbursementMode === "PHONE" ? "PHONE" : "CASH";
  return {
    id,
    ownerId: String(data.ownerId ?? ""),
    customerId: String(data.customerId ?? ""),
    principal: Number(data.principal ?? 0),
    interest: Number(data.interest ?? 0),
    totalPayable: Number(data.totalPayable ?? 0),
    balance: Number(data.balance ?? 0),
    startDate: Number(data.startDate ?? 0),
    status: data.status === "CLOSED" || data.status === "RENEWED" ? data.status : "ACTIVE",
    disbursementMode: mode,
    paymentMode: data.paymentMode === "PHONE" ? "PHONE" : mode,
    processingFeeCharged:
      data.processingFeeCharged === null || data.processingFeeCharged === undefined
        ? null
        : Boolean(data.processingFeeCharged),
    processingFeeAmount:
      data.processingFeeAmount !== null && data.processingFeeAmount !== undefined
        ? Number(data.processingFeeAmount)
        : null,
    createdAt: Number(data.createdAt ?? Date.now()),
  };
}

function mapPaymentDoc(id: string, data: DocumentData): Payment {
  return {
    id,
    ownerId: String(data.ownerId ?? ""),
    loanId: String(data.loanId ?? ""),
    customerId: String(data.customerId ?? ""),
    amount: Number(data.amount ?? 0),
    date: Number(data.date ?? 0),
    weekNumber: Number(data.weekNumber ?? 0),
    paymentType:
      data.paymentType === "DUE" || data.paymentType === "RENEWAL_CLOSURE"
        ? data.paymentType
        : "REGULAR",
    paymentMode: data.paymentMode === "PHONE" ? "PHONE" : "CASH",
    type: data.type === "PHONE" || data.type === "DUE" ? data.type : "CASH",
    notes: String(data.notes ?? ""),
    nestedUserId: data.nestedUserId ? String(data.nestedUserId) : null,
    autoDue: Boolean(data.autoDue),
    createdAt: Number(data.createdAt ?? Date.now()),
  };
}

function mapExpenseDoc(id: string, data: DocumentData): Expense {
  return {
    id,
    ownerId: String(data.ownerId ?? ""),
    amount: Number(data.amount ?? 0),
    date: Number(data.date ?? 0),
    description: String(data.description ?? ""),
    mode: data.mode === "PHONE" ? "PHONE" : "CASH",
    createdAt: Number(data.createdAt ?? Date.now()),
  };
}

function mapInvestmentDoc(id: string, data: DocumentData): Investment {
  return {
    id,
    ownerId: String(data.ownerId ?? ""),
    amount: Number(data.amount ?? 0),
    date: Number(data.date ?? 0),
    investorName: String(data.investorName ?? ""),
    mode: data.mode === "PHONE" ? "PHONE" : "CASH",
    createdAt: Number(data.createdAt ?? Date.now()),
  };
}

function mapPlanDoc(id: string, data: DocumentData): InvestmentPlan {
  return {
    id,
    ownerId: String(data.ownerId ?? ""),
    name: String(data.name ?? ""),
    currentBalance: Number(data.currentBalance ?? 0),
    monthlyContribution: Number(data.monthlyContribution ?? 0),
    annualReturnPercent: Number(data.annualReturnPercent ?? 0),
    withdrawalStart: Number(data.withdrawalStart ?? 0),
    monthlyWithdrawal: Number(data.monthlyWithdrawal ?? 0),
    endDate: data.endDate !== null && data.endDate !== undefined ? Number(data.endDate) : null,
    minimumBalance: Number(data.minimumBalance ?? 0),
    notes: String(data.notes ?? ""),
    status: data.status === "paused" ? "paused" : "active",
    updatedAt: Number(data.updatedAt ?? Date.now()),
  };
}

function mergeById<T extends { id: string }>(existing: T[], incoming: T[]): T[] {
  if (incoming.length === 0) return existing;
  const map = new Map(existing.map((item) => [item.id, item]));
  for (const item of incoming) {
    map.set(item.id, item);
  }
  return [...map.values()];
}

function removeById<T extends { id: string }>(existing: T[], id: string): T[] {
  return existing.filter((item) => item.id !== id);
}

async function waitForAuthUser(): Promise<User | null> {
  const auth = getFirebaseAuth();
  if (auth.currentUser) return auth.currentUser;
  return new Promise((resolve) => {
    const unsub = onAuthStateChanged(auth, (u) => {
      unsub();
      resolve(u);
    });
  });
}

async function requireSessionContext(): Promise<{
  authUser: User;
  profile: Profile;
  ownerId: string;
  isOwner: boolean;
}> {
  const authUser = await waitForAuthUser();
  if (!authUser) {
    throw new BackendHttpError(401, "Please sign in to continue.");
  }

  const db = getFirebaseDb();
  const profRef = doc(db, "profiles", authUser.uid);
  const profSnap = await getDoc(profRef);

  let profile: Profile;
  if (!profSnap.exists()) {
    const now = Date.now();
    const initialDoc = {
      id: authUser.uid,
      email: (authUser.email ?? "").toLowerCase(),
      role: "owner",
      parentOwnerId: null,
      active: true,
      displayName: authUser.displayName ?? (authUser.email?.split("@")[0] || "Owner"),
      accountNotes: "",
      cashOpeningBalance: 0,
      phonepeOpeningBalance: 0,
      walletOpeningDate: null,
      createdAt: now,
      updatedAt: now,
    };
    await setDoc(profRef, initialDoc);
    profile = mapProfileDoc(authUser.uid, authUser, initialDoc);
  } else {
    profile = mapProfileDoc(authUser.uid, authUser, profSnap.data());
  }

  if (!profile.active) {
    throw new BackendHttpError(403, "This account has been deactivated by the owner.");
  }

  const ownerId = profile.role === "nested" && profile.parentOwnerId ? profile.parentOwnerId : profile.id;
  return {
    authUser,
    profile,
    ownerId,
    isOwner: profile.role === "owner",
  };
}

function assertOwnerRole(profile: Profile) {
  if (profile.role !== "owner") {
    throw new BackendHttpError(403, "This action is restricted to the account owner.");
  }
}

async function runAutoDuesIfNeededClient(
  snapshot: WorkspaceCacheSnapshot,
  ownerId: string
): Promise<{ createdPayments: Payment[]; deletedIds: string[] }> {
  const db = getFirebaseDb();
  const now = Date.now();
  const ONE_HOUR = 60 * 60 * 1000;
  const metaRef = doc(db, "appMeta", `${ownerId}_last_auto_due_run`);
  const metaSnap = await getDoc(metaRef);
  if (metaSnap.exists()) {
    const lastRun = Number(metaSnap.data().value ?? 0);
    if (Number.isFinite(lastRun) && now - lastRun < ONE_HOUR) {
      return { createdPayments: [], deletedIds: [] };
    }
  }

  const customersById = new Map(snapshot.customers.map((c) => [c.id, c]));
  const firstActiveLoanByCustomer = new Map<string, Loan>();
  for (const l of snapshot.loans) {
    if (l.status === "ACTIVE" && !firstActiveLoanByCustomer.has(l.customerId)) {
      firstActiveLoanByCustomer.set(l.customerId, l);
    }
  }

  const paymentsByLoan = new Map<string, Payment[]>();
  for (const p of snapshot.payments) {
    const list = paymentsByLoan.get(p.loanId) ?? [];
    list.push(p);
    paymentsByLoan.set(p.loanId, list);
  }

  const deletedIds: string[] = [];
  const cleanupRef = doc(db, "appMeta", `${ownerId}_coexisting_due_cleanup_done`);
  const cleanupSnap = await getDoc(cleanupRef);
  if (!cleanupSnap.exists()) {
    for (const [loanId, list] of paymentsByLoan) {
      const loan = [...firstActiveLoanByCustomer.values()].find((l) => l.id === loanId);
      if (!loan) continue;
      const cust = customersById.get(loan.customerId) ?? null;
      const cycleDay = resolveCycleStartDay(cust, loan);
      const regularStarts = new Set(
        list
          .filter((p) => isRealCollection(p) && p.paymentType === "REGULAR")
          .map((p) => startOfIstPersonalCycle(p.date, cycleDay))
      );
      for (const p of list) {
        if (isDuePayment(p) && regularStarts.has(startOfIstPersonalCycle(p.date, cycleDay))) {
          deletedIds.push(p.id);
        }
      }
    }
    if (deletedIds.length > 0) {
      for (let i = 0; i < deletedIds.length; i += 400) {
        const batch = writeBatch(db);
        deletedIds.slice(i, i + 400).forEach((pid) => batch.delete(doc(db, "payments", pid)));
        await batch.commit();
      }
      const delSet = new Set(deletedIds);
      for (const [loanId, list] of paymentsByLoan) {
        paymentsByLoan.set(loanId, list.filter((p) => !delSet.has(p.id)));
      }
    }
    await setDoc(cleanupRef, {
      ownerId,
      key: "coexisting_due_cleanup_done",
      value: String(now),
      updatedAt: now,
    });
  }

  const createdPayments: Payment[] = [];
  for (const cust of snapshot.customers) {
    if (!cust.active || cust.isBlockedTombstone) continue;
    const loan = firstActiveLoanByCustomer.get(cust.id);
    if (!loan) continue;
    const missing = findMissingAutoDues(cust, loan, paymentsByLoan.get(loan.id) ?? [], now);
    for (const m of missing) {
      const dueId = makeDuePaymentId(loan.id, m.weekNumber);
      const payObj: Payment = {
        id: dueId,
        ownerId,
        loanId: loan.id,
        customerId: cust.id,
        amount: 0,
        date: m.cycleStartMs,
        weekNumber: m.weekNumber,
        paymentType: "DUE",
        paymentMode: "CASH",
        type: "DUE",
        notes: "Auto Due Marked",
        nestedUserId: null,
        autoDue: true,
        createdAt: now,
      };
      createdPayments.push(payObj);
    }
  }

  if (createdPayments.length > 0) {
    for (let i = 0; i < createdPayments.length; i += 400) {
      const batch = writeBatch(db);
      createdPayments.slice(i, i + 400).forEach((p) => {
        batch.set(doc(db, "payments", p.id), {
          ...p,
          idempotencyKey: null,
          updatedAt: now,
        });
      });
      await batch.commit();
    }
  }

  await setDoc(metaRef, {
    ownerId,
    key: "last_auto_due_run",
    value: String(now),
    updatedAt: now,
  });

  return { createdPayments, deletedIds };
}

async function fetchOrDeltaSyncSnapshot(fresh = false): Promise<{
  snapshot: WorkspaceCacheSnapshot;
  isOwner: boolean;
}> {
  const { profile, ownerId, isOwner } = await requireSessionContext();
  const db = getFirebaseDb();
  let cached = fresh ? null : await loadCachedWorkspace(profile.id);
  const now = Date.now();

  if (!cached || cached.ownerId !== ownerId) {
    const [vSnap, cSnap, lSnap, pSnap, expSnap, invSnap, plSnap, cfSnap, blkSnap] = await Promise.all([
      getDocs(query(collection(db, "villages"), where("ownerId", "==", ownerId))),
      getDocs(query(collection(db, "customers"), where("ownerId", "==", ownerId))),
      getDocs(query(collection(db, "loans"), where("ownerId", "==", ownerId))),
      getDocs(query(collection(db, "payments"), where("ownerId", "==", ownerId))),
      isOwner
        ? getDocs(query(collection(db, "expenses"), where("ownerId", "==", ownerId)))
        : Promise.resolve(null),
      isOwner
        ? getDocs(query(collection(db, "investments"), where("ownerId", "==", ownerId)))
        : Promise.resolve(null),
      isOwner
        ? getDocs(query(collection(db, "investmentPlans"), where("ownerId", "==", ownerId)))
        : Promise.resolve(null),
      isOwner ? getDoc(doc(db, "cashflowSettings", ownerId)) : Promise.resolve(null),
      isOwner
        ? getDocs(query(collection(db, "blockedIdentities"), where("ownerId", "==", ownerId)))
        : Promise.resolve(null),
    ]);

    cached = {
      version: 2,
      uid: profile.id,
      ownerId,
      lastSyncAt: now - 2000,
      profile,
      villages: vSnap.docs.map((d) => mapVillageDoc(d.id, d.data())),
      customers: cSnap.docs.map((d) => mapCustomerDoc(d.id, d.data())),
      loans: lSnap.docs.map((d) => mapLoanDoc(d.id, d.data())),
      payments: pSnap.docs.map((d) => mapPaymentDoc(d.id, d.data())),
      expenses: expSnap ? expSnap.docs.map((d) => mapExpenseDoc(d.id, d.data())) : [],
      investments: invSnap ? invSnap.docs.map((d) => mapInvestmentDoc(d.id, d.data())) : [],
      plans: plSnap ? plSnap.docs.map((d) => mapPlanDoc(d.id, d.data())) : [],
      minimumReserve: cfSnap && cfSnap.exists() ? Number(cfSnap.data().minimumCashReserve ?? 0) : 0,
      blockedCount: blkSnap ? blkSnap.size : 0,
    };

    if (isOwner) {
      const autoRes = await runAutoDuesIfNeededClient(cached, ownerId).catch(() => ({
        createdPayments: [] as Payment[],
        deletedIds: [] as string[],
      }));
      if (autoRes.deletedIds.length > 0) {
        const del = new Set(autoRes.deletedIds);
        cached.payments = cached.payments.filter((p) => !del.has(p.id));
      }
      if (autoRes.createdPayments.length > 0) {
        cached.payments = mergeById(cached.payments, autoRes.createdPayments);
      }
    }

    await saveCachedWorkspace(cached);
  } else {
    const since = cached.lastSyncAt;
    const deltaQuery = (colName: string) =>
      getDocs(
        query(collection(db, colName), where("ownerId", "==", ownerId), where("updatedAt", ">", since))
      );

    const [vDelta, cDelta, lDelta, pDelta, expDelta, invDelta, plDelta, cfSnap] = await Promise.all([
      deltaQuery("villages"),
      deltaQuery("customers"),
      deltaQuery("loans"),
      deltaQuery("payments"),
      isOwner ? deltaQuery("expenses") : Promise.resolve(null),
      isOwner ? deltaQuery("investments") : Promise.resolve(null),
      isOwner ? deltaQuery("investmentPlans") : Promise.resolve(null),
      isOwner ? getDoc(doc(db, "cashflowSettings", ownerId)) : Promise.resolve(null),
    ]);

    cached = {
      ...cached,
      profile,
      lastSyncAt: now - 2000,
      villages: mergeById(cached.villages, vDelta.docs.map((d) => mapVillageDoc(d.id, d.data()))),
      customers: mergeById(cached.customers, cDelta.docs.map((d) => mapCustomerDoc(d.id, d.data()))),
      loans: mergeById(cached.loans, lDelta.docs.map((d) => mapLoanDoc(d.id, d.data()))),
      payments: mergeById(cached.payments, pDelta.docs.map((d) => mapPaymentDoc(d.id, d.data()))),
      expenses: expDelta
        ? mergeById(cached.expenses, expDelta.docs.map((d) => mapExpenseDoc(d.id, d.data())))
        : cached.expenses,
      investments: invDelta
        ? mergeById(cached.investments, invDelta.docs.map((d) => mapInvestmentDoc(d.id, d.data())))
        : cached.investments,
      plans: plDelta
        ? mergeById(cached.plans, plDelta.docs.map((d) => mapPlanDoc(d.id, d.data())))
        : cached.plans,
      minimumReserve: cfSnap && cfSnap.exists() ? Number(cfSnap.data().minimumCashReserve ?? 0) : cached.minimumReserve,
    };

    await saveCachedWorkspace(cached);
  }

  return { snapshot: cached, isOwner };
}

async function mutateSnapshot(
  uid: string,
  updater: (snap: WorkspaceCacheSnapshot) => WorkspaceCacheSnapshot
): Promise<void> {
  const existing = await loadCachedWorkspace(uid);
  if (!existing) return;
  const next = updater({ ...existing, lastSyncAt: Date.now() - 2000 });
  await saveCachedWorkspace(next);
}

async function assertAadhaarAllowedClient(
  ownerId: string,
  aadhaar: string,
  excludeCustomerId?: string
): Promise<void> {
  if (!aadhaar || aadhaar.length !== 12) return;
  const db = getFirebaseDb();
  const blkSnap = await getDoc(doc(db, "blockedIdentities", `${ownerId}_${aadhaar}`));
  if (blkSnap.exists()) {
    throw new BackendHttpError(
      400,
      "This Aadhaar number is blocked and cannot be used for registration or renewal."
    );
  }
  const dupSnap = await getDocs(
    query(
      collection(db, "customers"),
      where("ownerId", "==", ownerId),
      where("aadhaar", "==", aadhaar),
      limit(5)
    )
  );
  for (const d of dupSnap.docs) {
    if (d.id === excludeCustomerId) continue;
    const data = d.data();
    if (!data.isBlockedTombstone) {
      throw new BackendHttpError(
        400,
        `A customer (${String(data.name ?? "")}) already exists with this Aadhaar number.`
      );
    }
  }
}

async function handleGetWorkspace(fresh = false) {
  const { snapshot, isOwner } = await fetchOrDeltaSyncSnapshot(fresh);
  const { profile, ownerId } = snapshot;
  const db = getFirebaseDb();

  const [stagingSnap, tempCustSnap, nestedAccSnap, stagingExpSnap] = await Promise.all([
    isOwner
      ? getDocs(
          query(
            collection(db, "nestedStagingTransactions"),
            where("ownerId", "==", ownerId),
            where("exported", "==", false),
            orderBy("date", "desc")
          )
        )
      : getDocs(
          query(
            collection(db, "nestedStagingTransactions"),
            where("ownerId", "==", ownerId),
            where("nestedUserId", "==", profile.id),
            where("exported", "==", false)
          )
        ),
    isOwner
      ? Promise.resolve(null)
      : getDocs(
          query(
            collection(db, "nestedTempCustomers"),
            where("ownerId", "==", ownerId),
            where("nestedUserId", "==", profile.id)
          )
        ),
    isOwner ? getDocs(query(collection(db, "nestedAccounts"), where("ownerId", "==", ownerId))) : Promise.resolve(null),
    isOwner
      ? Promise.resolve(null)
      : getDocs(
          query(
            collection(db, "nestedStagingExpenses"),
            where("ownerId", "==", ownerId),
            where("nestedUserId", "==", profile.id)
          )
        ),
  ]);

  const accountLabels = new Map<string, string>();
  nestedAccSnap?.docs.forEach((d) => {
    const data = d.data();
    accountLabels.set(d.id, String(data.label || data.email || "Nested Account"));
  });

  const villages = [...snapshot.villages].sort((a, b) => a.name.localeCompare(b.name));
  const customers = [...snapshot.customers]
    .sort((a, b) => (a.numericalId ?? 1e9) - (b.numericalId ?? 1e9) || a.name.localeCompare(b.name))
    .map(sanitizeCustomer);
  const loans = [...snapshot.loans].sort((a, b) => b.startDate - a.startDate || b.createdAt - a.createdAt);
  const payments = [...snapshot.payments].sort((a, b) => b.date - a.date || b.createdAt - a.createdAt);
  const expenses = [...snapshot.expenses].sort((a, b) => b.date - a.date);
  const investments = [...snapshot.investments].sort((a, b) => b.date - a.date);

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
          plans: snapshot.plans,
          minimumReserve: snapshot.minimumReserve,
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
    blockedCount: snapshot.blockedCount,
    nestedActivity: stagingSnap.docs.map((d) => {
      const r = d.data();
      const nestedUid = String(r.nestedUserId ?? "");
      return {
        id: d.id,
        nestedUserId: nestedUid,
        groupLabel: isOwner ? accountLabels.get(nestedUid) ?? "Nested Account" : "My Staging",
        customerName: String(r.customerName ?? ""),
        amount: Number(r.amount ?? 0),
        date: Number(r.date ?? 0),
        type: String(r.type ?? "payment"),
      };
    }),
    tempCustomers: (tempCustSnap?.docs ?? [])
      .map((d) => ({ id: d.id, ...d.data() }) as Record<string, unknown>)
      .filter((r) => !r.realCustomerId)
      .sort((a, b) => Number(b.createdAt ?? 0) - Number(a.createdAt ?? 0))
      .map((r) => ({
        id: String(r.id),
        name: String(r.name ?? ""),
        phone: String(r.phone ?? ""),
        villageId: String(r.villageId ?? ""),
        principal: Number(r.principal ?? 0),
        createdAt: Number(r.createdAt ?? 0),
      })),
    nestedExpenses: (stagingExpSnap?.docs ?? [])
      .map((d) => ({ id: d.id, ...d.data() }) as Record<string, unknown>)
      .sort((a, b) => Number(b.date ?? 0) - Number(a.date ?? 0))
      .slice(0, 10)
      .map((r) => ({
        id: String(r.id),
        amount: Number(r.amount ?? 0),
        date: Number(r.date ?? 0),
        note: String(r.note ?? ""),
      })),
  };
}

async function handleGetSummary(url: URL) {
  const fresh = url.searchParams.get("fresh") === "1";
  const { snapshot, isOwner } = await fetchOrDeltaSyncSnapshot(fresh);
  const { profile, villages, customers, loans, payments, expenses, investments } = snapshot;

  const periodParam = url.searchParams.get("period");
  const period = periodParam === "week" || periodParam === "month" ? periodParam : "today";
  const villageFilter = url.searchParams.get("villageId")?.trim() || "all";
  const shiftParam = url.searchParams.get("shift");
  const shiftFilter = shiftParam === "Morning" || shiftParam === "Evening" ? shiftParam : "all";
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

  const matchingVillages = villages.filter((v) => {
    if (villageFilter !== "all" && v.id !== villageFilter) return false;
    if (shiftFilter !== "all" && v.shift !== shiftFilter) return false;
    return true;
  });
  const matchingVillageIds = new Set(matchingVillages.map((v) => v.id));

  const customersById = new Map(customers.map((c) => [c.id, c]));
  const villagesById = new Map(villages.map((v) => [v.id, v]));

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

  const sortedRealCollections = payments
    .filter((p) => isRealCollection(p) && matchingCustomerIds.has(p.customerId))
    .sort((a, b) => b.date - a.date || b.createdAt - a.createdAt);

  const paidTodayCustomerIds = new Set(
    sortedRealCollections.filter((p) => p.date >= todayStart).map((p) => p.customerId)
  );
  const collectedToday = sortedRealCollections
    .filter((p) => p.date >= todayStart)
    .reduce((sum, p) => sum + p.amount, 0);
  const collectedPeriod = sortedRealCollections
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

  const villageStatsMap = new Map(
    matchingVillages.map((v) => [
      v.id,
      {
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
      },
    ])
  );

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

  for (const p of sortedRealCollections) {
    if (p.date < periodStart) continue;
    const cust = customersById.get(p.customerId);
    const vRow = cust ? villageStatsMap.get(cust.villageId) : undefined;
    if (vRow) vRow.collected += p.amount;
  }

  for (const l of matchingLoans) {
    if (l.startDate < periodStart) continue;
    const cust = customersById.get(l.customerId);
    const vRow = cust ? villageStatsMap.get(cust.villageId) : undefined;
    if (vRow) vRow.disbursed += calculateProcessingFeeAndNet(l).netDisbursement;
  }

  const periodCollections = sortedRealCollections.filter((p) => p.date >= periodStart);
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

  return {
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
  };
}

function buildLocalAdvisorResponse(
  prompt: string,
  aggregates: {
    activeLoans: number;
    outstandingReceivables: number;
    collectedToday: number;
    collectedThisMonth: number;
    disbursedThisMonth: number;
    totalExpenses: number;
    cashBalance: number;
    phonepeBalance: number;
    overdueCount: number;
    overdueExposure: number;
  }
): string {
  const fmt = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
  const lower = prompt.toLowerCase();
  const totalLiquid = aggregates.cashBalance + aggregates.phonepeBalance;

  const lines = [
    "Karthikeya Finance On-Device Advisor (0$ Free Mode — no PII shared):",
    `• Active Loans: ${aggregates.activeLoans} | Receivables: ${fmt(aggregates.outstandingReceivables)}`,
    `• Available Funds: Cash ${fmt(aggregates.cashBalance)} + PhonePe ${fmt(aggregates.phonepeBalance)} = ${fmt(totalLiquid)}`,
    `• Today Collected: ${fmt(aggregates.collectedToday)} | Month Collected: ${fmt(aggregates.collectedThisMonth)}`,
    `• Month Disbursed: ${fmt(aggregates.disbursedThisMonth)} | Total Expenses: ${fmt(aggregates.totalExpenses)}`,
  ];

  if (lower.includes("overdue") || lower.includes("due") || lower.includes("risk")) {
    lines.push(
      `• Overdue Focus: Top overdue accounts checked: ${aggregates.overdueCount} carrying ~${fmt(aggregates.overdueExposure)} balance. Prioritize clearing missed-week balances before issuing new disbursements.`
    );
  } else if (lower.includes("cash") || lower.includes("disburse") || lower.includes("lend")) {
    const safeCap = Math.max(0, Math.round(totalLiquid * 0.75));
    lines.push(
      `• Liquidity Suggestion: Keeping a 25% buffer leaves ~${fmt(safeCap)} comfortably available for fresh lending today without straining reserve.`
    );
  } else {
    lines.push(
      "• Tip: Ask about cash capacity, overdue focus, or collection vs disbursement pace for tailored recommendations."
    );
  }
  return lines.join("\n");
}

function getIdempotencyHeader(init?: RequestInit): string | null {
  if (!init?.headers) return null;
  if (init.headers instanceof Headers) {
    return init.headers.get("Idempotency-Key") || init.headers.get("idempotency-key");
  }
  if (Array.isArray(init.headers)) {
    const found = init.headers.find(([k]) => k.toLowerCase() === "idempotency-key");
    return found ? found[1] : null;
  }
  const obj = init.headers as Record<string, string>;
  return obj["Idempotency-Key"] ?? obj["idempotency-key"] ?? null;
}

function parseJsonBody(init?: RequestInit): unknown {
  if (!init?.body || typeof init.body !== "string") return {};
  try {
    return JSON.parse(init.body);
  } catch {
    throw new BackendHttpError(400, "Invalid JSON request body.");
  }
}

export async function firebaseApiRouter<T>(path: string, init?: RequestInit): Promise<T> {
  const url = new URL(path, "https://kfinance-v2.web.app");
  const pathname = url.pathname;
  const method = (init?.method ?? "GET").toUpperCase();
  const db = getFirebaseDb();

  // Workspace & Dashboard Summary
  if (pathname === "/api/workspace" && method === "GET") {
    return (await handleGetWorkspace(url.searchParams.get("fresh") === "1")) as T;
  }
  if (pathname === "/api/summary" && method === "GET") {
    return (await handleGetSummary(url)) as T;
  }

  // Account settings
  if (pathname === "/api/account/settings" && method === "PATCH") {
    const { profile } = await requireSessionContext();
    assertOwnerRole(profile);
    const body = accountSettingsSchema.parse(parseJsonBody(init));
    const now = Date.now();
    const nextCash = body.wallets?.cashOpeningBalance ?? profile.cashOpeningBalance;
    const nextPhone = body.wallets?.phonepeOpeningBalance ?? profile.phonepeOpeningBalance;
    const nextDate = body.wallets !== undefined ? body.wallets.walletOpeningDate : profile.walletOpeningDate;
    const nextNotes = body.accountNotes !== undefined ? body.accountNotes : profile.accountNotes;

    await updateDoc(doc(db, "profiles", profile.id), {
      cashOpeningBalance: nextCash,
      phonepeOpeningBalance: nextPhone,
      walletOpeningDate: nextDate,
      accountNotes: nextNotes,
      updatedAt: now,
    });

    await mutateSnapshot(profile.id, (s) => ({
      ...s,
      profile: {
        ...s.profile,
        cashOpeningBalance: nextCash,
        phonepeOpeningBalance: nextPhone,
        walletOpeningDate: nextDate,
        accountNotes: nextNotes,
        updatedAt: now,
      },
    }));

    return {
      privateSettings: {
        cashOpeningBalance: nextCash,
        phonepeOpeningBalance: nextPhone,
        walletOpeningDate: nextDate,
        accountNotes: nextNotes,
      },
    } as T;
  }

  // Villages
  if (pathname === "/api/villages" && method === "POST") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const body = villageCreateSchema.parse(parseJsonBody(init));
    const now = Date.now();
    const id = genId("vil");
    const routeHistory: RouteHistorySegment[] = [
      { dayOfWeek: body.dayOfWeek, shift: body.shift, from: now, to: null },
    ];
    const docData = {
      id,
      ownerId,
      name: body.name,
      dayOfWeek: body.dayOfWeek,
      shift: body.shift,
      routeHistory,
      createdAt: now,
      updatedAt: now,
    };
    await setDoc(doc(db, "villages", id), docData);
    const village = mapVillageDoc(id, docData);
    await mutateSnapshot(profile.id, (s) => ({ ...s, villages: mergeById(s.villages, [village]) }));
    return { village } as T;
  }

  const villageMatch = pathname.match(/^\/api\/villages\/([^/]+)$/);
  if (villageMatch) {
    const villageId = decodeURIComponent(villageMatch[1]);
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const vRef = doc(db, "villages", villageId);
    if (method === "PATCH") {
      const body = villageUpdateSchema.parse(parseJsonBody(init));
      const snap = await getDoc(vRef);
      if (!snap.exists() || snap.data().ownerId !== ownerId) {
        throw new BackendHttpError(404, "Village not found.");
      }
      const existing = mapVillageDoc(snap.id, snap.data());
      const nextName = body.name ?? existing.name;
      const nextDay = body.dayOfWeek ?? existing.dayOfWeek;
      const nextShift = body.shift ?? existing.shift;
      const history = [...existing.routeHistory];
      if (nextDay !== existing.dayOfWeek || nextShift !== existing.shift) {
        const eff = startOfLocalDay(Date.now());
        if (history.length > 0) {
          const last = history[history.length - 1];
          if (last.dayOfWeek !== nextDay || last.shift !== nextShift) {
            if (last.to === null) history[history.length - 1] = { ...last, to: eff };
            history.push({ dayOfWeek: nextDay, shift: nextShift, from: eff, to: null });
          }
        } else {
          history.push({ dayOfWeek: existing.dayOfWeek, shift: existing.shift, from: existing.createdAt, to: eff });
          history.push({ dayOfWeek: nextDay, shift: nextShift, from: eff, to: null });
        }
      }
      const now = Date.now();
      await updateDoc(vRef, {
        name: nextName,
        dayOfWeek: nextDay,
        shift: nextShift,
        routeHistory: history.slice(0, 100),
        updatedAt: now,
      });
      const village = { ...existing, name: nextName, dayOfWeek: nextDay, shift: nextShift, routeHistory: history };
      await mutateSnapshot(profile.id, (s) => ({ ...s, villages: mergeById(s.villages, [village]) }));
      return { village } as T;
    }
    if (method === "DELETE") {
      const snap = await getDoc(vRef);
      if (!snap.exists() || snap.data().ownerId !== ownerId) {
        throw new BackendHttpError(404, "Village not found.");
      }
      await deleteDoc(vRef);
      await mutateSnapshot(profile.id, (s) => ({ ...s, villages: removeById(s.villages, villageId) }));
      return { ok: true } as T;
    }
  }

  // Customers Create
  if (pathname === "/api/customers" && method === "POST") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const idem = getIdempotencyHeader(init);
    const body = customerWithLoanCreateSchema.parse(parseJsonBody(init));

    const vSnap = await getDoc(doc(db, "villages", body.villageId));
    if (!vSnap.exists() || vSnap.data().ownerId !== ownerId) {
      throw new BackendHttpError(404, "Village not found.");
    }
    const villageName = String(vSnap.data().name ?? "");
    await assertAadhaarAllowedClient(ownerId, body.aadhaar);

    const existingVillageCustSnap = await getDocs(
      query(
        collection(db, "customers"),
        where("ownerId", "==", ownerId),
        where("villageId", "==", body.villageId)
      )
    );
    let bookNumber: number;
    if (body.numericalId !== null && body.numericalId !== undefined) {
      const dup = existingVillageCustSnap.docs.find((d) => Number(d.data().numericalId) === body.numericalId);
      if (dup) {
        throw new BackendHttpError(
          400,
          `Book number #${String(body.numericalId).padStart(4, "0")} is already taken in this village.`
        );
      }
      bookNumber = body.numericalId;
    } else {
      const maxNum = existingVillageCustSnap.docs.reduce(
        (max, d) => Math.max(max, Number(d.data().numericalId ?? 0) || 0),
        0
      );
      bookNumber = maxNum + 1;
    }

    const now = Date.now();
    const customerId = idem ? `cus_idemp_${safeIdemSuffix(idem)}` : genId("cus");
    const loanId = idem ? `ln_idemp_${safeIdemSuffix(idem)}` : genId("ln");
    const { principal, interest, totalPayable } = calculateLoanTotals(body.principal);
    const feeCharged = body.processingFeeCharged !== false;
    const feeAmount = feeCharged
      ? body.processingFeeAmount !== null && body.processingFeeAmount !== undefined
        ? body.processingFeeAmount
        : calculateStandardProcessingFee(principal)
      : 0;

    const custData = {
      id: customerId,
      ownerId,
      villageId: body.villageId,
      numericalId: bookNumber,
      name: body.name,
      phone: body.phone,
      altPhone: body.altPhone,
      aadhaar: body.aadhaar,
      locationDesc: body.locationDesc,
      latitude: body.latitude,
      longitude: body.longitude,
      idDocSubmitted: body.idDocSubmitted,
      photoSubmitted: body.photoSubmitted,
      chequeRequired: body.chequeRequired,
      chequeSubmitted: body.chequeSubmitted,
      coBorrowerName: body.coBorrowerName,
      coBorrowerId: body.coBorrowerId,
      active: true,
      isBlockedTombstone: false,
      createdAt: now,
      updatedAt: now,
      cycleStartDay: new Date(body.startDate).getDay(),
      villageHistory: [
        {
          villageId: body.villageId,
          villageName,
          fromIsoWeek: getIsoWeekLabel(body.startDate),
          toIsoWeek: null,
          bookNumber,
        },
      ],
      moveMeta: null,
      customRecommendedAmount: null,
      renewalRevision: 0,
    };

    const loanData = {
      id: loanId,
      ownerId,
      customerId,
      principal,
      interest,
      totalPayable,
      balance: totalPayable,
      startDate: body.startDate,
      status: "ACTIVE",
      disbursementMode: body.disbursementMode,
      paymentMode: body.disbursementMode,
      processingFeeCharged: feeCharged,
      processingFeeAmount: feeAmount,
      createdAt: now,
      updatedAt: now,
    };

    await runTransaction(db, async (tx) => {
      const cRef = doc(db, "customers", customerId);
      const cExisting = await tx.get(cRef);
      if (cExisting.exists()) return;
      tx.set(cRef, custData);
      tx.set(doc(db, "loans", loanId), loanData);
    });

    const customer = sanitizeCustomer(mapCustomerDoc(customerId, custData));
    const loan = mapLoanDoc(loanId, loanData);
    await mutateSnapshot(profile.id, (s) => ({
      ...s,
      customers: mergeById(s.customers, [customer]),
      loans: mergeById(s.loans, [loan]),
    }));

    return { customer, loan } as T;
  }

  // Customer Move
  const moveMatch = pathname.match(/^\/api\/customers\/([^/]+)\/move$/);
  if (moveMatch && method === "POST") {
    const customerId = decodeURIComponent(moveMatch[1]);
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const { targetVillageId } = moveSchema.parse(parseJsonBody(init));

    const custRef = doc(db, "customers", customerId);
    const custSnap = await getDoc(custRef);
    if (!custSnap.exists() || custSnap.data().ownerId !== ownerId) {
      throw new BackendHttpError(404, "Customer not found.");
    }
    const customer = mapCustomerDoc(custSnap.id, custSnap.data());
    if (customer.villageId === targetVillageId) {
      throw new BackendHttpError(400, "Customer is already in this village.");
    }

    const [oldVilSnap, newVilSnap, destCustSnap] = await Promise.all([
      getDoc(doc(db, "villages", customer.villageId)),
      getDoc(doc(db, "villages", targetVillageId)),
      getDocs(
        query(
          collection(db, "customers"),
          where("ownerId", "==", ownerId),
          where("villageId", "==", targetVillageId)
        )
      ),
    ]);
    if (!newVilSnap.exists() || newVilSnap.data().ownerId !== ownerId) {
      throw new BackendHttpError(404, "Destination village not found.");
    }
    const oldVillageName = oldVilSnap.exists() ? String(oldVilSnap.data().name ?? "") : "";
    const newVillageName = String(newVilSnap.data().name ?? "");
    const nextBookNumber =
      destCustSnap.docs.reduce((m, d) => Math.max(m, Number(d.data().numericalId ?? 0) || 0), 0) + 1;

    const now = Date.now();
    const isoWeek = getIsoWeekLabel(now);
    const history: VillageHistorySegment[] = [...customer.villageHistory];
    if (history.length > 0 && history[history.length - 1].toIsoWeek === null) {
      history[history.length - 1] = { ...history[history.length - 1], toIsoWeek: isoWeek };
    }
    history.push({
      villageId: targetVillageId,
      villageName: newVillageName,
      fromIsoWeek: isoWeek,
      toIsoWeek: null,
      bookNumber: nextBookNumber,
    });

    const moveMeta: MoveMeta = {
      movedAt: now,
      previousVillageId: customer.villageId,
      previousVillageName: oldVillageName,
      previousBookNumber: customer.numericalId,
      fromVillageId: customer.villageId,
      toVillageId: targetVillageId,
      movedOnPersonalWeekDate: toDateInputValue(now),
      movedFromBookNumber: customer.numericalId,
    };

    const batch = writeBatch(db);
    let tombstone: Customer | null = null;
    if (customer.numericalId !== null) {
      const tmbId = genId("tmb");
      const tmbData = {
        id: tmbId,
        ownerId,
        villageId: customer.villageId,
        numericalId: customer.numericalId,
        name: "[Blocked ID]",
        phone: "",
        altPhone: "",
        aadhaar: "",
        locationDesc: "",
        latitude: null,
        longitude: null,
        idDocSubmitted: false,
        photoSubmitted: false,
        chequeRequired: false,
        chequeSubmitted: false,
        coBorrowerName: "",
        coBorrowerId: null,
        active: false,
        isBlockedTombstone: true,
        createdAt: now,
        updatedAt: now,
        cycleStartDay: 0,
        villageHistory: [],
        moveMeta: null,
        customRecommendedAmount: null,
        renewalRevision: 0,
      };
      batch.set(doc(db, "customers", tmbId), tmbData);
      tombstone = mapCustomerDoc(tmbId, tmbData);
    }

    batch.update(custRef, {
      villageId: targetVillageId,
      numericalId: nextBookNumber,
      villageHistory: history.slice(0, 100),
      moveMeta,
      updatedAt: now,
    });
    await batch.commit();

    const updatedCustomer = sanitizeCustomer({
      ...customer,
      villageId: targetVillageId,
      numericalId: nextBookNumber,
      villageHistory: history,
      moveMeta,
    });
    await mutateSnapshot(profile.id, (s) => ({
      ...s,
      customers: mergeById(s.customers, tombstone ? [updatedCustomer, tombstone] : [updatedCustomer]),
    }));

    return { customer: updatedCustomer } as T;
  }

  // Customer Get / Patch / Delete
  const custMatch = pathname.match(/^\/api\/customers\/([^/]+)$/);
  if (custMatch) {
    const customerId = decodeURIComponent(custMatch[1]);
    const { profile, ownerId } = await requireSessionContext();

    if (method === "GET") {
      const { snapshot } = await fetchOrDeltaSyncSnapshot(false);
      const cust = snapshot.customers.find((c) => c.id === customerId && c.ownerId === ownerId);
      if (!cust) {
        const snap = await getDoc(doc(db, "customers", customerId));
        if (!snap.exists() || snap.data().ownerId !== ownerId) {
          throw new BackendHttpError(404, "Customer not found.");
        }
        const [vSnap, lSnap, pSnap] = await Promise.all([
          getDocs(query(collection(db, "villages"), where("ownerId", "==", ownerId))),
          getDocs(
            query(
              collection(db, "loans"),
              where("ownerId", "==", ownerId),
              where("customerId", "==", customerId)
            )
          ),
          getDocs(
            query(
              collection(db, "payments"),
              where("ownerId", "==", ownerId),
              where("customerId", "==", customerId)
            )
          ),
        ]);
        const cObj = sanitizeCustomer(mapCustomerDoc(snap.id, snap.data()));
        const villages = vSnap.docs
          .map((d) => mapVillageDoc(d.id, d.data()))
          .sort((a, b) => a.name.localeCompare(b.name));
        const loans = lSnap.docs
          .map((d) => mapLoanDoc(d.id, d.data()))
          .sort((a, b) => b.startDate - a.startDate || b.createdAt - a.createdAt);
        const payments = pSnap.docs
          .map((d) => mapPaymentDoc(d.id, d.data()))
          .sort((a, b) => b.date - a.date || b.createdAt - a.createdAt);
        const selectedLoan = selectCurrentLoan(loans);
        const creditScore = calculateCreditScore(
          selectedLoan && selectedLoan.status === "ACTIVE" ? selectedLoan : null,
          payments
        );
        return {
          customer: cObj,
          village: villages.find((v) => v.id === cObj.villageId) ?? null,
          villages,
          loans,
          selectedLoan,
          payments,
          creditScore,
        } as T;
      }

      const villages = [...snapshot.villages].sort((a, b) => a.name.localeCompare(b.name));
      const loans = snapshot.loans
        .filter((l) => l.customerId === customerId)
        .sort((a, b) => b.startDate - a.startDate || b.createdAt - a.createdAt);
      const payments = snapshot.payments
        .filter((p) => p.customerId === customerId)
        .sort((a, b) => b.date - a.date || b.createdAt - a.createdAt);
      const selectedLoan = selectCurrentLoan(loans);
      const creditScore = calculateCreditScore(
        selectedLoan && selectedLoan.status === "ACTIVE" ? selectedLoan : null,
        payments
      );

      return {
        customer: sanitizeCustomer(cust),
        village: villages.find((v) => v.id === cust.villageId) ?? null,
        villages,
        loans,
        selectedLoan,
        payments,
        creditScore,
      } as T;
    }

    if (method === "PATCH") {
      assertOwnerRole(profile);
      const body = customerUpdateSchema.parse(parseJsonBody(init));
      const custRef = doc(db, "customers", customerId);
      const custSnap = await getDoc(custRef);
      if (!custSnap.exists() || custSnap.data().ownerId !== ownerId) {
        throw new BackendHttpError(404, "Customer not found.");
      }
      const existing = mapCustomerDoc(custSnap.id, custSnap.data());

      if (body.aadhaar !== undefined && body.aadhaar !== existing.aadhaar) {
        await assertAadhaarAllowedClient(ownerId, body.aadhaar, customerId);
      }

      if (body.numericalId !== undefined && body.numericalId !== existing.numericalId) {
        const dupSnap = await getDocs(
          query(
            collection(db, "customers"),
            where("ownerId", "==", ownerId),
            where("villageId", "==", existing.villageId)
          )
        );
        const conflict = dupSnap.docs.find(
          (d) => d.id !== customerId && Number(d.data().numericalId) === body.numericalId
        );
        if (conflict) {
          throw new BackendHttpError(
            400,
            `Book number #${String(body.numericalId).padStart(4, "0")} is already taken in this village.`
          );
        }
      }

      const nextLat = body.latitude !== undefined ? body.latitude : existing.latitude;
      const nextLng = body.longitude !== undefined ? body.longitude : existing.longitude;
      if ((nextLat === null) !== (nextLng === null)) {
        throw new BackendHttpError(400, "Provide both latitude and longitude, or omit both.");
      }

      const now = Date.now();
      const updatedCustData = {
        numericalId: body.numericalId ?? existing.numericalId,
        name: body.name ?? existing.name,
        phone: body.phone ?? existing.phone,
        altPhone: body.altPhone ?? existing.altPhone,
        aadhaar: body.aadhaar !== undefined ? body.aadhaar : existing.aadhaar,
        locationDesc: body.locationDesc ?? existing.locationDesc,
        latitude: nextLat,
        longitude: nextLng,
        idDocSubmitted: body.idDocSubmitted ?? existing.idDocSubmitted,
        photoSubmitted: body.photoSubmitted ?? existing.photoSubmitted,
        chequeRequired: body.chequeRequired ?? existing.chequeRequired,
        chequeSubmitted: body.chequeSubmitted ?? existing.chequeSubmitted,
        coBorrowerName: body.coBorrowerName ?? existing.coBorrowerName,
        coBorrowerId: body.coBorrowerId !== undefined ? body.coBorrowerId : existing.coBorrowerId,
        active: body.active ?? existing.active,
        customRecommendedAmount:
          body.customRecommendedAmount !== undefined
            ? body.customRecommendedAmount
            : existing.customRecommendedAmount,
        updatedAt: now,
      };
      await updateDoc(custRef, updatedCustData);
      const updatedCustomer = sanitizeCustomer({ ...existing, ...updatedCustData });

      let updatedLoan: Loan | null = null;
      if (
        body.loanId &&
        (body.principal !== undefined || body.startDate !== undefined || body.disbursementMode !== undefined)
      ) {
        const lRef = doc(db, "loans", body.loanId);
        const lSnap = await getDoc(lRef);
        if (lSnap.exists() && lSnap.data().ownerId === ownerId && lSnap.data().customerId === customerId) {
          const loan = mapLoanDoc(lSnap.id, lSnap.data());
          if (loan.status === "ACTIVE") {
            const nextPrincipal = body.principal ?? loan.principal;
            const { interest, totalPayable } = calculateLoanTotals(nextPrincipal);
            const nextStart = body.startDate ?? loan.startDate;
            const nextMode = body.disbursementMode ?? loan.disbursementMode;
            const paySnap = await getDocs(
              query(collection(db, "payments"), where("ownerId", "==", ownerId), where("loanId", "==", loan.id))
            );
            const loanPays = paySnap.docs.map((d) => mapPaymentDoc(d.id, d.data()));
            const provisionalLoan: Loan = {
              ...loan,
              principal: nextPrincipal,
              interest,
              totalPayable,
              balance: body.principal !== undefined && body.principal !== loan.principal ? totalPayable : loan.balance,
              startDate: nextStart,
              disbursementMode: nextMode,
              paymentMode: nextMode,
            };
            const rec =
              body.principal !== undefined && body.principal !== loan.principal
                ? computeReconciledLoanState(provisionalLoan, loanPays)
                : { balance: provisionalLoan.balance, status: provisionalLoan.status };

            await updateDoc(lRef, {
              principal: nextPrincipal,
              interest,
              totalPayable,
              balance: rec.balance,
              status: rec.status,
              startDate: nextStart,
              disbursementMode: nextMode,
              paymentMode: nextMode,
              updatedAt: now,
            });
            updatedLoan = {
              ...provisionalLoan,
              balance: rec.balance,
              status: rec.status,
            };
          }
        }
      }

      await mutateSnapshot(profile.id, (s) => ({
        ...s,
        customers: mergeById(s.customers, [updatedCustomer]),
        loans: updatedLoan ? mergeById(s.loans, [updatedLoan]) : s.loans,
      }));
      return { customer: updatedCustomer, loan: updatedLoan } as T;
    }

    if (method === "DELETE") {
      assertOwnerRole(profile);
      const cRef = doc(db, "customers", customerId);
      const cSnap = await getDoc(cRef);
      if (!cSnap.exists() || cSnap.data().ownerId !== ownerId) {
        throw new BackendHttpError(404, "Customer not found.");
      }
      const [lSnap, pSnap] = await Promise.all([
        getDocs(
          query(collection(db, "loans"), where("ownerId", "==", ownerId), where("customerId", "==", customerId))
        ),
        getDocs(
          query(collection(db, "payments"), where("ownerId", "==", ownerId), where("customerId", "==", customerId))
        ),
      ]);
      const delRefs = [cRef, ...lSnap.docs.map((d) => d.ref), ...pSnap.docs.map((d) => d.ref)];
      for (let i = 0; i < delRefs.length; i += 400) {
        const batch = writeBatch(db);
        delRefs.slice(i, i + 400).forEach((r) => batch.delete(r));
        await batch.commit();
      }
      await mutateSnapshot(profile.id, (s) => ({
        ...s,
        customers: removeById(s.customers, customerId),
        loans: s.loans.filter((l) => l.customerId !== customerId),
        payments: s.payments.filter((p) => p.customerId !== customerId),
      }));
      return { ok: true } as T;
    }
  }

  // Renew Loan
  if (pathname === "/api/loans/renew" && method === "POST") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const idem = getIdempotencyHeader(init);
    const body = renewLoanSchema.parse(parseJsonBody(init));

    const allLoansSnap = await getDocs(
      query(
        collection(db, "loans"),
        where("ownerId", "==", ownerId),
        where("customerId", "==", body.customerId)
      )
    );
    const now = Date.now();
    const closureId = idem ? `pay_renew_${safeIdemSuffix(idem)}` : genId("pay");
    const newLoanId = idem ? `ln_renew_${safeIdemSuffix(idem)}` : genId("ln");

    const result = await runTransaction(db, async (tx) => {
      const custRef = doc(db, "customers", body.customerId);
      const custSnap = await tx.get(custRef);
      if (!custSnap.exists() || custSnap.data().ownerId !== ownerId) {
        throw new BackendHttpError(
          404,
          "Unable to verify the customer's current loan state. Check your connection and try again."
        );
      }
      const customer = mapCustomerDoc(custSnap.id, custSnap.data());

      if (customer.aadhaar && customer.aadhaar.length === 12) {
        const blkSnap = await tx.get(doc(db, "blockedIdentities", `${ownerId}_${customer.aadhaar}`));
        if (blkSnap.exists()) {
          throw new BackendHttpError(400, "This customer's Aadhaar number is blocked and cannot be renewed.");
        }
      }

      if (idem) {
        const existingNew = await tx.get(doc(db, "loans", newLoanId));
        if (existingNew.exists()) {
          return {
            customer: sanitizeCustomer(customer),
            oldLoanId: body.loanId,
            closurePayment: null,
            newLoan: mapLoanDoc(existingNew.id, existingNew.data()),
          };
        }
      }

      if (customer.renewalRevision !== body.expectedRevision) {
        throw new BackendHttpError(
          409,
          "This customer was already updated or renewed on another device. Please reload and try again."
        );
      }

      const targetSnap = await tx.get(doc(db, "loans", body.loanId));
      if (!targetSnap.exists() || targetSnap.data().ownerId !== ownerId || targetSnap.data().customerId !== body.customerId) {
        throw new BackendHttpError(404, "Loan not found for this customer.");
      }
      const targetLoan = mapLoanDoc(targetSnap.id, targetSnap.data());
      if (targetLoan.status === "RENEWED") {
        throw new BackendHttpError(409, "This loan has already been renewed. Please reload.");
      }
      if (targetLoan.status === "CLOSED" && targetLoan.balance > 0) {
        throw new BackendHttpError(409, "Loan state is inconsistent (closed with positive balance). Please reload.");
      }

      const otherActive = allLoansSnap.docs.filter(
        (d) => d.id !== body.loanId && d.data().status === "ACTIVE"
      );
      if (otherActive.length > 0) {
        throw new BackendHttpError(409, "Another active loan already exists for this customer. Please reload.");
      }

      let closurePayment: Payment | null = null;
      if (targetLoan.balance > 0) {
        const closureData = {
          id: closureId,
          ownerId,
          loanId: targetLoan.id,
          customerId: customer.id,
          amount: targetLoan.balance,
          date: body.date,
          weekNumber: 0,
          paymentType: "RENEWAL_CLOSURE",
          paymentMode: body.mode,
          type: body.mode,
          notes: "Loan renewed - old balance cleared",
          nestedUserId: null,
          autoDue: false,
          idempotencyKey: idem ?? null,
          createdAt: now,
          updatedAt: now,
        };
        tx.set(doc(db, "payments", closureId), closureData);
        closurePayment = mapPaymentDoc(closureId, closureData);
      }

      tx.update(targetSnap.ref, { balance: 0, status: "RENEWED", updatedAt: now });

      const nextCheque = body.chequeSubmitted !== undefined ? body.chequeSubmitted : customer.chequeSubmitted;
      const nextRev = customer.renewalRevision + 1;
      tx.update(custRef, {
        active: true,
        renewalRevision: nextRev,
        chequeSubmitted: nextCheque,
        updatedAt: now,
      });

      const { principal, interest, totalPayable } = calculateLoanTotals(body.newPrincipal);
      const feeCharged = body.processingFeeCharged !== false;
      const feeAmount = feeCharged
        ? body.processingFeeAmount !== null && body.processingFeeAmount !== undefined
          ? body.processingFeeAmount
          : calculateStandardProcessingFee(principal)
        : 0;

      const newLoanData = {
        id: newLoanId,
        ownerId,
        customerId: customer.id,
        principal,
        interest,
        totalPayable,
        balance: totalPayable,
        startDate: body.date,
        status: "ACTIVE",
        disbursementMode: body.mode,
        paymentMode: body.mode,
        processingFeeCharged: feeCharged,
        processingFeeAmount: feeAmount,
        createdAt: now,
        updatedAt: now,
      };
      tx.set(doc(db, "loans", newLoanId), newLoanData);

      return {
        customer: sanitizeCustomer({ ...customer, active: true, renewalRevision: nextRev, chequeSubmitted: nextCheque }),
        oldLoanId: targetLoan.id,
        oldLoanUpdated: { ...targetLoan, balance: 0, status: "RENEWED" as const },
        closurePayment,
        newLoan: mapLoanDoc(newLoanId, newLoanData),
      };
    });

    await mutateSnapshot(profile.id, (s) => ({
      ...s,
      customers: mergeById(s.customers, [result.customer]),
      loans: mergeById(
        s.loans,
        "oldLoanUpdated" in result && result.oldLoanUpdated
          ? [result.oldLoanUpdated, result.newLoan]
          : [result.newLoan]
      ),
      payments: result.closurePayment ? mergeById(s.payments, [result.closurePayment]) : s.payments,
    }));

    return {
      customer: result.customer,
      oldLoanId: result.oldLoanId,
      closurePayment: result.closurePayment,
      newLoan: result.newLoan,
    } as T;
  }

  // Payments Create
  if (pathname === "/api/payments" && method === "POST") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const idem = getIdempotencyHeader(init);
    const body = paymentCreateSchema.parse(parseJsonBody(init));

    const payId = idem ? `pay_idemp_${safeIdemSuffix(idem)}` : genId("pay");
    const loanPaysSnap = await getDocs(
      query(collection(db, "payments"), where("ownerId", "==", ownerId), where("loanId", "==", body.loanId))
    );
    const existingPayments = loanPaysSnap.docs.map((d) => mapPaymentDoc(d.id, d.data()));
    const existingClosures = loanPaysSnap.docs.filter((d) => d.data().paymentType === "RENEWAL_CLOSURE");

    const now = Date.now();
    const res = await runTransaction(db, async (tx) => {
      const payRef = doc(db, "payments", payId);
      const dupSnap = await tx.get(payRef);
      const loanRef = doc(db, "loans", body.loanId);
      const loanSnap = await tx.get(loanRef);

      if (!loanSnap.exists() || loanSnap.data().ownerId !== ownerId || loanSnap.data().customerId !== body.customerId) {
        throw new BackendHttpError(404, "Loan not found.");
      }
      const loan = mapLoanDoc(loanSnap.id, loanSnap.data());

      if (dupSnap.exists()) {
        return {
          payment: mapPaymentDoc(dupSnap.id, dupSnap.data()),
          loan,
          replay: true,
        };
      }

      if (loan.status === "ACTIVE" && loan.balance <= 0) {
        throw new BackendHttpError(400, "This loan is already fully paid. Close or renew it instead.");
      }

      const weekNumber = computeCollectionWeekNumber(loan.startDate, body.date);
      const payData = {
        id: payId,
        ownerId,
        loanId: loan.id,
        customerId: body.customerId,
        amount: body.amount,
        date: body.date,
        weekNumber,
        paymentType: "REGULAR",
        paymentMode: body.mode,
        type: body.mode,
        notes: body.notes.slice(0, 500),
        nestedUserId: null,
        autoDue: false,
        idempotencyKey: idem ?? null,
        createdAt: now,
        updatedAt: now,
      };
      tx.set(payRef, payData);

      let updatedLoan = loan;
      let updatedClosure: Payment | null = null;
      if (loan.status === "RENEWED") {
        if (existingClosures.length > 0) {
          const latestClosure = existingClosures
            .map((d) => mapPaymentDoc(d.id, d.data()))
            .sort((a, b) => b.createdAt - a.createdAt)[0];
          const nextAmount = Math.max(0, latestClosure.amount - body.amount);
          tx.update(doc(db, "payments", latestClosure.id), { amount: nextAmount, updatedAt: now });
          updatedClosure = { ...latestClosure, amount: nextAmount };
        }
      } else {
        const paymentObj = mapPaymentDoc(payId, payData);
        const next = computeReconciledLoanState(loan, [...existingPayments, paymentObj]);
        if (next.changed) {
          tx.update(loanRef, { balance: next.balance, status: next.status, updatedAt: now });
          updatedLoan = { ...loan, balance: next.balance, status: next.status };
        }
      }

      return {
        payment: mapPaymentDoc(payId, payData),
        loan: updatedLoan,
        updatedClosure,
        replay: false,
      };
    });

    if (!res.replay) {
      await mutateSnapshot(profile.id, (s) => ({
        ...s,
        payments: mergeById(
          s.payments,
          res.updatedClosure ? [res.payment, res.updatedClosure] : [res.payment]
        ),
        loans: mergeById(s.loans, [res.loan]),
      }));
    }

    return { payment: res.payment, loan: res.loan } as T;
  }

  // Payments Patch / Delete
  const payMatch = pathname.match(/^\/api\/payments\/([^/]+)$/);
  if (payMatch) {
    const paymentId = decodeURIComponent(payMatch[1]);
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);

    if (method === "PATCH") {
      const body = paymentUpdateSchema.parse(parseJsonBody(init));
      const payRef = doc(db, "payments", paymentId);
      const paySnap = await getDoc(payRef);
      if (!paySnap.exists() || paySnap.data().ownerId !== ownerId) {
        throw new BackendHttpError(404, "Payment not found.");
      }
      const existing = mapPaymentDoc(paySnap.id, paySnap.data());
      if (isDuePayment(existing)) {
        throw new BackendHttpError(400, "Due marks cannot be edited as payments.");
      }

      const loanSnap = await getDoc(doc(db, "loans", existing.loanId));
      if (!loanSnap.exists() || loanSnap.data().ownerId !== ownerId) {
        throw new BackendHttpError(404, "Loan not found.");
      }
      const loan = mapLoanDoc(loanSnap.id, loanSnap.data());
      const loanPaysSnap = await getDocs(
        query(collection(db, "payments"), where("ownerId", "==", ownerId), where("loanId", "==", loan.id))
      );
      const allLoanPays = loanPaysSnap.docs.map((d) => mapPaymentDoc(d.id, d.data()));
      const weekNumber = computeCollectionWeekNumber(loan.startDate, body.date);
      const now = Date.now();
      const updatedPay: Payment = {
        ...existing,
        amount: body.amount,
        date: body.date,
        weekNumber,
        paymentMode: body.mode,
        type: body.mode,
        notes: body.notes.slice(0, 500),
      };

      const batch = writeBatch(db);
      batch.update(payRef, {
        amount: body.amount,
        date: body.date,
        weekNumber,
        paymentMode: body.mode,
        type: body.mode,
        notes: body.notes.slice(0, 500),
        updatedAt: now,
      });

      let updatedLoan = loan;
      let updatedClosure: Payment | null = null;
      const delta = body.amount - existing.amount;
      if (loan.status === "RENEWED" && existing.paymentType !== "RENEWAL_CLOSURE") {
        const closures = allLoanPays
          .filter((p) => p.paymentType === "RENEWAL_CLOSURE")
          .sort((a, b) => b.createdAt - a.createdAt);
        if (closures.length > 0) {
          const nextAmount = Math.max(0, closures[0].amount - delta);
          batch.update(doc(db, "payments", closures[0].id), { amount: nextAmount, updatedAt: now });
          updatedClosure = { ...closures[0], amount: nextAmount };
        }
      } else {
        const replaced = allLoanPays.map((p) => (p.id === paymentId ? updatedPay : p));
        const next = computeReconciledLoanState(loan, replaced);
        if (next.changed) {
          batch.update(loanSnap.ref, { balance: next.balance, status: next.status, updatedAt: now });
          updatedLoan = { ...loan, balance: next.balance, status: next.status };
        }
      }
      await batch.commit();

      await mutateSnapshot(profile.id, (s) => ({
        ...s,
        payments: mergeById(s.payments, updatedClosure ? [updatedPay, updatedClosure] : [updatedPay]),
        loans: mergeById(s.loans, [updatedLoan]),
      }));
      return { payment: updatedPay, loan: updatedLoan } as T;
    }

    if (method === "DELETE") {
      const dueOnly = url.searchParams.get("dueOnly") === "1";
      const payRef = doc(db, "payments", paymentId);
      const paySnap = await getDoc(payRef);
      if (!paySnap.exists() || paySnap.data().ownerId !== ownerId) {
        throw new BackendHttpError(404, "Record not found.");
      }
      const existing = mapPaymentDoc(paySnap.id, paySnap.data());
      const isDue = isDuePayment(existing);
      if (dueOnly && !isDue) {
        throw new BackendHttpError(400, "This delete action only allows due marks.");
      }

      if (isDue) {
        await deleteDoc(payRef);
        await mutateSnapshot(profile.id, (s) => ({ ...s, payments: removeById(s.payments, paymentId) }));
        return { ok: true, deletedDue: true } as T;
      }

      const loanSnap = await getDoc(doc(db, "loans", existing.loanId));
      if (!loanSnap.exists() || loanSnap.data().ownerId !== ownerId) {
        await deleteDoc(payRef);
        await mutateSnapshot(profile.id, (s) => ({ ...s, payments: removeById(s.payments, paymentId) }));
        return { ok: true } as T;
      }
      const loan = mapLoanDoc(loanSnap.id, loanSnap.data());
      const loanPaysSnap = await getDocs(
        query(collection(db, "payments"), where("ownerId", "==", ownerId), where("loanId", "==", loan.id))
      );
      const remainingPays = loanPaysSnap.docs
        .filter((d) => d.id !== paymentId)
        .map((d) => mapPaymentDoc(d.id, d.data()));
      const now = Date.now();
      const batch = writeBatch(db);
      batch.delete(payRef);

      let updatedLoan = loan;
      let updatedClosure: Payment | null = null;
      if (loan.status === "RENEWED" && isRealCollection(existing) && existing.paymentType !== "RENEWAL_CLOSURE") {
        const closures = remainingPays
          .filter((p) => p.paymentType === "RENEWAL_CLOSURE")
          .sort((a, b) => b.createdAt - a.createdAt);
        if (closures.length > 0) {
          const nextAmount = closures[0].amount + existing.amount;
          batch.update(doc(db, "payments", closures[0].id), { amount: nextAmount, updatedAt: now });
          updatedClosure = { ...closures[0], amount: nextAmount };
        }
      } else {
        const next = computeReconciledLoanState(loan, remainingPays);
        if (next.changed) {
          batch.update(loanSnap.ref, { balance: next.balance, status: next.status, updatedAt: now });
          updatedLoan = { ...loan, balance: next.balance, status: next.status };
        }
      }
      await batch.commit();

      await mutateSnapshot(profile.id, (s) => ({
        ...s,
        payments: mergeById(removeById(s.payments, paymentId), updatedClosure ? [updatedClosure] : []),
        loans: mergeById(s.loans, [updatedLoan]),
      }));
      return { ok: true, loan: updatedLoan } as T;
    }
  }

  // Dues Create
  if (pathname === "/api/dues" && method === "POST") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const idem = getIdempotencyHeader(init);
    const body = dueCreateSchema.parse(parseJsonBody(init));

    const [custSnap, loanSnap] = await Promise.all([
      getDoc(doc(db, "customers", body.customerId)),
      getDoc(doc(db, "loans", body.loanId)),
    ]);
    if (
      !custSnap.exists() ||
      !loanSnap.exists() ||
      custSnap.data().ownerId !== ownerId ||
      loanSnap.data().ownerId !== ownerId ||
      loanSnap.data().customerId !== body.customerId
    ) {
      throw new BackendHttpError(404, "Customer or loan not found.");
    }
    const customer = mapCustomerDoc(custSnap.id, custSnap.data());
    const loan = mapLoanDoc(loanSnap.id, loanSnap.data());
    const cycleStartDay = resolveCycleStartDay(customer, loan);
    const { weekNumber } = computePersonalCycleWeekNumber(loan.startDate, body.date, cycleStartDay);
    const dueId = makeDuePaymentId(loan.id, weekNumber);
    const dueRef = doc(db, "payments", dueId);
    const existingDue = await getDoc(dueRef);
    if (existingDue.exists()) {
      throw new BackendHttpError(409, `A due mark is already recorded for week ${weekNumber}.`);
    }

    const now = Date.now();
    const dueData = {
      id: dueId,
      ownerId,
      loanId: loan.id,
      customerId: customer.id,
      amount: 0,
      date: body.date,
      weekNumber,
      paymentType: "DUE",
      paymentMode: "CASH",
      type: "DUE",
      notes: (body.notes || "Due Marked").slice(0, 500),
      nestedUserId: null,
      autoDue: false,
      idempotencyKey: idem ?? null,
      createdAt: now,
      updatedAt: now,
    };
    await setDoc(dueRef, dueData);
    const payment = mapPaymentDoc(dueId, dueData);
    await mutateSnapshot(profile.id, (s) => ({ ...s, payments: mergeById(s.payments, [payment]) }));
    return { payment } as T;
  }

  // Bulk Collection
  if (pathname === "/api/bulk-collection" && method === "POST") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const idem = getIdempotencyHeader(init);
    const body = bulkSchema.parse(parseJsonBody(init));
    const dayStart = startOfLocalDay(body.date);
    const dayEnd = dayStart + 24 * 60 * 60 * 1000 - 1;

    const { snapshot } = await fetchOrDeltaSyncSnapshot(false);
    const customersById = new Map(snapshot.customers.map((c) => [c.id, c]));
    const loansById = new Map(snapshot.loans.map((l) => [l.id, l]));

    const duplicateNames: string[] = [];
    const prepared: Payment[] = [];
    const now = Date.now();

    for (const item of body.items) {
      if (item.action !== "DUE" && item.amount <= 0) {
        throw new BackendHttpError(400, "Payment amount must be a positive number.");
      }
      const cust = customersById.get(item.customerId);
      const loan = loansById.get(item.loanId);
      if (!cust || !loan || loan.customerId !== cust.id) {
        throw new BackendHttpError(404, "One or more selected loans could not be found.");
      }
      const sameDay = snapshot.payments.some(
        (p) => p.loanId === loan.id && p.date >= dayStart && p.date <= dayEnd
      );
      if (sameDay) {
        duplicateNames.push(cust.name);
        continue;
      }

      if (item.action === "DUE") {
        const cycleDay = resolveCycleStartDay(cust, loan);
        const { weekNumber } = computePersonalCycleWeekNumber(loan.startDate, body.date, cycleDay);
        const dueId = makeDuePaymentId(loan.id, weekNumber);
        if (snapshot.payments.some((p) => p.id === dueId)) {
          duplicateNames.push(cust.name);
          continue;
        }
        prepared.push({
          id: dueId,
          ownerId,
          loanId: loan.id,
          customerId: cust.id,
          amount: 0,
          date: dayStart + 12 * 3600 * 1000,
          weekNumber,
          paymentType: "DUE",
          paymentMode: "CASH",
          type: "DUE",
          notes: "Due Marked",
          nestedUserId: null,
          autoDue: false,
          createdAt: now,
        });
      } else {
        const suffix = item.action === "PHONE" ? "phone" : "cash";
        const bulkId = `bulk_${loan.id}_${dayStart}_${suffix}`;
        if (snapshot.payments.some((p) => p.id === bulkId)) {
          duplicateNames.push(cust.name);
          continue;
        }
        prepared.push({
          id: bulkId,
          ownerId,
          loanId: loan.id,
          customerId: cust.id,
          amount: item.amount,
          date: dayStart + 12 * 3600 * 1000,
          weekNumber: computeCollectionWeekNumber(loan.startDate, body.date),
          paymentType: "REGULAR",
          paymentMode: item.action,
          type: item.action,
          notes: "Bulk Entry",
          nestedUserId: null,
          autoDue: false,
          createdAt: now,
        });
      }
    }

    if (duplicateNames.length > 0) {
      throw new BackendHttpError(
        409,
        `A payment or due is already recorded for ${[...new Set(duplicateNames)].join(", ")} on this date.`
      );
    }

    const updatedLoans: Loan[] = [];
    for (let i = 0; i < prepared.length; i += 200) {
      const batch = writeBatch(db);
      for (const p of prepared.slice(i, i + 200)) {
        batch.set(doc(db, "payments", p.id), {
          ...p,
          idempotencyKey: idem ?? null,
          updatedAt: now,
        });
        if (p.paymentType === "REGULAR") {
          const loan = loansById.get(p.loanId);
          if (loan) {
            const loanPays = [...snapshot.payments.filter((x) => x.loanId === loan.id), p];
            const next = computeReconciledLoanState(loan, loanPays);
            if (next.changed) {
              batch.update(doc(db, "loans", loan.id), { balance: next.balance, status: next.status, updatedAt: now });
              updatedLoans.push({ ...loan, balance: next.balance, status: next.status });
            }
          }
        }
      }
      await batch.commit();
    }

    await mutateSnapshot(profile.id, (s) => ({
      ...s,
      payments: mergeById(s.payments, prepared),
      loans: mergeById(s.loans, updatedLoans),
    }));

    return { count: prepared.length } as T;
  }

  // Expenses
  if (pathname === "/api/expenses" && method === "POST") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const body = expenseSchema.parse(parseJsonBody(init));
    const id = genId("exp");
    const now = Date.now();
    const data = {
      id,
      ownerId,
      amount: body.amount,
      date: body.date,
      description: body.description,
      mode: body.mode,
      createdAt: now,
      updatedAt: now,
    };
    await setDoc(doc(db, "expenses", id), data);
    const expense = mapExpenseDoc(id, data);
    await mutateSnapshot(profile.id, (s) => ({ ...s, expenses: mergeById(s.expenses, [expense]) }));
    return { expense } as T;
  }
  const expMatch = pathname.match(/^\/api\/expenses\/([^/]+)$/);
  if (expMatch && method === "DELETE") {
    const expId = decodeURIComponent(expMatch[1]);
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const ref = doc(db, "expenses", expId);
    const snap = await getDoc(ref);
    if (!snap.exists() || snap.data().ownerId !== ownerId) {
      throw new BackendHttpError(404, "Expense not found.");
    }
    await deleteDoc(ref);
    await mutateSnapshot(profile.id, (s) => ({ ...s, expenses: removeById(s.expenses, expId) }));
    return { ok: true } as T;
  }

  // Investments
  if (pathname === "/api/investments" && method === "POST") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const body = investmentSchema.parse(parseJsonBody(init));
    const id = genId("inv");
    const now = Date.now();
    const data = {
      id,
      ownerId,
      amount: body.amount,
      date: body.date,
      investorName: body.investorName,
      mode: body.mode,
      createdAt: now,
      updatedAt: now,
    };
    await setDoc(doc(db, "investments", id), data);
    const investment = mapInvestmentDoc(id, data);
    await mutateSnapshot(profile.id, (s) => ({ ...s, investments: mergeById(s.investments, [investment]) }));
    return { investment } as T;
  }
  const invMatch = pathname.match(/^\/api\/investments\/([^/]+)$/);
  if (invMatch && method === "DELETE") {
    const invId = decodeURIComponent(invMatch[1]);
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const ref = doc(db, "investments", invId);
    const snap = await getDoc(ref);
    if (!snap.exists() || snap.data().ownerId !== ownerId) {
      throw new BackendHttpError(404, "Investment not found.");
    }
    await deleteDoc(ref);
    await mutateSnapshot(profile.id, (s) => ({ ...s, investments: removeById(s.investments, invId) }));
    return { ok: true } as T;
  }

  // Investment Plans
  if (pathname === "/api/plans") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    if (method === "GET") {
      const snap = await getDocs(query(collection(db, "investmentPlans"), where("ownerId", "==", ownerId)));
      const plans = snap.docs
        .map((d) => mapPlanDoc(d.id, d.data()))
        .sort((a, b) => b.updatedAt - a.updatedAt);
      return { plans } as T;
    }
    if (method === "POST") {
      const body = investmentPlanSchema.parse(parseJsonBody(init));
      if (body.endDate !== null && body.endDate < body.withdrawalStart) {
        throw new BackendHttpError(400, PLAN_INVALID_MSG);
      }
      const id = genId("pln");
      const now = Date.now();
      const data = { id, ownerId, ...body, updatedAt: now };
      await setDoc(doc(db, "investmentPlans", id), data);
      const plan = mapPlanDoc(id, data);
      await mutateSnapshot(profile.id, (s) => ({ ...s, plans: mergeById(s.plans, [plan]) }));
      return { plan } as T;
    }
  }
  const planMatch = pathname.match(/^\/api\/plans\/([^/]+)$/);
  if (planMatch) {
    const planId = decodeURIComponent(planMatch[1]);
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const ref = doc(db, "investmentPlans", planId);
    const snap = await getDoc(ref);
    if (!snap.exists() || snap.data().ownerId !== ownerId) {
      throw new BackendHttpError(404, "Plan not found.");
    }
    if (method === "PATCH") {
      const body = investmentPlanSchema.parse(parseJsonBody(init));
      if (body.endDate !== null && body.endDate < body.withdrawalStart) {
        throw new BackendHttpError(400, PLAN_INVALID_MSG);
      }
      const now = Date.now();
      const data = { id: planId, ownerId, ...body, updatedAt: now };
      await setDoc(ref, data);
      const plan = mapPlanDoc(planId, data);
      await mutateSnapshot(profile.id, (s) => ({ ...s, plans: mergeById(s.plans, [plan]) }));
      return { plan } as T;
    }
    if (method === "DELETE") {
      await deleteDoc(ref);
      await mutateSnapshot(profile.id, (s) => ({ ...s, plans: removeById(s.plans, planId) }));
      return { ok: true } as T;
    }
  }

  // Cashflow Settings
  if (pathname === "/api/cashflow-settings") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const ref = doc(db, "cashflowSettings", ownerId);
    if (method === "GET") {
      const snap = await getDoc(ref);
      return {
        minimumCashReserve: snap.exists() ? Number(snap.data().minimumCashReserve ?? 0) : 0,
        updatedAt: snap.exists() ? Number(snap.data().updatedAt ?? null) : null,
      } as T;
    }
    if (method === "PATCH") {
      const parsed = z.object({ minimumCashReserve: z.number().finite().min(0).max(1e12) }).parse(parseJsonBody(init));
      const now = Date.now();
      await setDoc(ref, { ownerId, minimumCashReserve: parsed.minimumCashReserve, updatedAt: now });
      await mutateSnapshot(profile.id, (s) => ({ ...s, minimumReserve: parsed.minimumCashReserve }));
      return { minimumCashReserve: parsed.minimumCashReserve, updatedAt: now } as T;
    }
  }

  // Blocked Identities
  if (pathname === "/api/blocked") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    if (method === "GET") {
      const snap = await getDocs(query(collection(db, "blockedIdentities"), where("ownerId", "==", ownerId)));
      const blocked = snap.docs
        .map((d) => {
          const r = d.data();
          const raw = String(r.aadhaar ?? "");
          return {
            ownerId,
            aadhaar: maskAadhaar(raw),
            token: raw,
            reason: String(r.reason ?? ""),
            blockedBy: String(r.blockedBy ?? ""),
            blockedAt: Number(r.blockedAt ?? 0),
          };
        })
        .sort((a, b) => b.blockedAt - a.blockedAt);
      return { blocked } as T;
    }
    if (method === "POST") {
      const body = blockedIdentitySchema.parse(parseJsonBody(init));
      const docRef = doc(db, "blockedIdentities", `${ownerId}_${body.aadhaar}`);
      const existing = await getDoc(docRef);
      if (existing.exists()) {
        throw new BackendHttpError(409, "This Aadhaar number is already blocked.");
      }
      const now = Date.now();
      const row = {
        ownerId,
        aadhaar: body.aadhaar,
        reason: body.reason,
        blockedBy: profile.id,
        blockedAt: now,
      };
      await setDoc(docRef, row);
      await mutateSnapshot(profile.id, (s) => ({ ...s, blockedCount: s.blockedCount + 1 }));
      return {
        blocked: {
          ownerId,
          aadhaar: maskAadhaar(body.aadhaar),
          token: body.aadhaar,
          reason: body.reason,
          blockedBy: profile.id,
          blockedAt: now,
        },
      } as T;
    }
  }
  const blkMatch = pathname.match(/^\/api\/blocked\/([^/]+)$/);
  if (blkMatch && method === "DELETE") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const digits = decodeURIComponent(blkMatch[1]).replace(/\D/g, "");
    const ref = doc(db, "blockedIdentities", `${ownerId}_${digits}`);
    const snap = await getDoc(ref);
    if (!snap.exists() || snap.data().ownerId !== ownerId) {
      throw new BackendHttpError(404, "Blocked identity not found.");
    }
    await deleteDoc(ref);
    await mutateSnapshot(profile.id, (s) => ({ ...s, blockedCount: Math.max(0, s.blockedCount - 1) }));
    return { ok: true } as T;
  }

  // Balancing Fund
  if (pathname === "/api/balancing-fund") {
    const { profile, ownerId } = await requireSessionContext();
    const isNested = profile.role === "nested";
    if (method === "GET") {
      const dateKey = url.searchParams.get("dateKey")?.trim() || null;
      if (isNested) {
        if (dateKey) {
          const snap = await getDoc(doc(db, "balancingFunds", `${ownerId}_nested_${profile.id}_${dateKey}`));
          if (snap.exists()) {
            const d = snap.data();
            return { amount: Number(d.amount ?? 0), dateKey, updatedAt: Number(d.updatedAt ?? 0) } as T;
          }
        }
        const snap = await getDocs(
          query(
            collection(db, "balancingFunds"),
            where("ownerId", "==", ownerId),
            where("nestedUserId", "==", profile.id)
          )
        );
        const items = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }) as Record<string, unknown>)
          .sort((a, b) => String(b.dateKey ?? "").localeCompare(String(a.dateKey ?? "")));
        return { amount: items.length > 0 ? Number(items[0].amount ?? 0) : 0, items } as T;
      }

      if (dateKey) {
        const snap = await getDoc(doc(db, "balancingFunds", `${ownerId}_${dateKey}`));
        if (snap.exists()) {
          const d = snap.data();
          return { amount: Number(d.amount ?? 0), dateKey, updatedAt: Number(d.updatedAt ?? 0) } as T;
        }
      }
      const defSnap = await getDoc(doc(db, "balancingFunds", `${ownerId}_default`));
      const allSnap = await getDocs(
        query(collection(db, "balancingFunds"), where("ownerId", "==", ownerId), where("isNested", "==", false))
      );
      return {
        amount: defSnap.exists() ? Number(defSnap.data().amount ?? 0) : 0,
        items: allSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
      } as T;
    }

    if (method === "POST") {
      const body = z
        .object({
          amount: z.number().finite().min(0, "Balancing fund must be 0 or greater."),
          dateKey: z.string().trim().optional().nullable(),
        })
        .parse(parseJsonBody(init));
      const dateKey = body.dateKey?.trim() || null;
      if (dateKey && !parseStrictYmd(dateKey)) {
        throw new BackendHttpError(400, "Invalid date key. Use YYYY-MM-DD.");
      }
      const id = isNested
        ? `${ownerId}_nested_${profile.id}_${dateKey ?? "default"}`
        : dateKey
          ? `${ownerId}_${dateKey}`
          : `${ownerId}_default`;
      const now = Date.now();
      await setDoc(doc(db, "balancingFunds", id), {
        id,
        ownerId,
        nestedUserId: isNested ? profile.id : null,
        dateKey,
        amount: body.amount,
        isNested,
        updatedAt: now,
      });
      return { amount: body.amount, dateKey, updatedAt: now } as T;
    }
  }

  // Backup Export / Restore / Legacy Firebase JSON Import
  if (pathname === "/api/backup" && method === "GET") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    return (await exportOwnerBackup(db, ownerId)) as T;
  }
  if (pathname === "/api/backup/restore" && method === "POST") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const res = await restoreOwnerBackup(db, ownerId, parseJsonBody(init));
    await clearCachedWorkspace(profile.id);
    return res as T;
  }
  if (pathname === "/api/backup/import-firebase" && method === "POST") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const body = parseJsonBody(init) as { mode?: string; data?: unknown };
    if (body?.mode === "firestore") {
      throw new BackendHttpError(
        400,
        "Direct server-to-server service account pulls are disabled on Spark mode. Upload your Firebase export JSON file instead."
      );
    }
    const res = await importLegacyFirebaseJson(db, ownerId, body?.data ?? body);
    await clearCachedWorkspace(profile.id);
    return res as T;
  }

  // Nested Accounts
  if (pathname === "/api/nested/accounts") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    if (method === "GET") {
      const snap = await getDocs(query(collection(db, "nestedAccounts"), where("ownerId", "==", ownerId)));
      const accounts = snap.docs
        .map((d) => ({
          id: d.id,
          ownerId: String(d.data().ownerId ?? ownerId),
          email: String(d.data().email ?? ""),
          label: String(d.data().label ?? "Vacation Cover"),
          openingFund: Number(d.data().openingFund ?? 0),
          active: Boolean(d.data().active),
          createdAt: Number(d.data().createdAt ?? 0),
        }))
        .sort((a, b) => b.createdAt - a.createdAt);
      return { accounts } as T;
    }
    if (method === "POST") {
      const body = createNestedSchema.parse(parseJsonBody(init));
      const email = body.email.toLowerCase();
      const label = body.label.trim() || "Vacation Cover";
      const now = Date.now();

      const cred = await withSecondaryAuth((secAuth) =>
        createUserWithEmailAndPassword(secAuth, email, body.password)
      ).catch((err) => {
        const msg = err instanceof Error ? err.message : "Failed to create collector login.";
        if (msg.includes("email-already-in-use")) {
          throw new BackendHttpError(409, "An account with this email already exists.");
        }
        throw new BackendHttpError(400, msg);
      });

      const nestedUid = cred.user.uid;
      const batch = writeBatch(db);
      batch.set(doc(db, "profiles", nestedUid), {
        id: nestedUid,
        email,
        role: "nested",
        parentOwnerId: ownerId,
        active: true,
        displayName: label,
        createdAt: now,
        updatedAt: now,
      });
      const accountDoc = {
        id: nestedUid,
        ownerId,
        email,
        label,
        openingFund: body.openingFund,
        active: true,
        createdAt: now,
        updatedAt: now,
      };
      batch.set(doc(db, "nestedAccounts", nestedUid), accountDoc);
      if (body.openingFund > 0) {
        const dateKey = toDateInputValue(now);
        batch.set(doc(db, "balancingFunds", `${ownerId}_nested_${nestedUid}_${dateKey}`), {
          id: `${ownerId}_nested_${nestedUid}_${dateKey}`,
          ownerId,
          nestedUserId: nestedUid,
          dateKey,
          amount: body.openingFund,
          isNested: true,
          updatedAt: now,
        });
      }
      await batch.commit();
      return { account: accountDoc } as T;
    }
  }

  const nestedAccMatch = pathname.match(/^\/api\/nested\/accounts\/([^/]+)$/);
  if (nestedAccMatch) {
    const nestedUid = decodeURIComponent(nestedAccMatch[1]);
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const accRef = doc(db, "nestedAccounts", nestedUid);
    const accSnap = await getDoc(accRef);
    if (!accSnap.exists() || accSnap.data().ownerId !== ownerId) {
      throw new BackendHttpError(404, "Nested account not found.");
    }
    if (method === "PATCH") {
      const body = updateNestedSchema.parse(parseJsonBody(init));
      const now = Date.now();
      const data = accSnap.data();
      const nextActive = body.active ?? Boolean(data.active);
      const nextLabel = body.label ?? String(data.label);
      const nextFund = body.openingFund ?? Number(data.openingFund ?? 0);

      const batch = writeBatch(db);
      batch.update(accRef, { active: nextActive, label: nextLabel, openingFund: nextFund, updatedAt: now });
      batch.update(doc(db, "profiles", nestedUid), {
        active: nextActive,
        displayName: nextLabel,
        updatedAt: now,
      });
      await batch.commit();
      return {
        account: {
          id: nestedUid,
          ownerId,
          email: String(data.email ?? ""),
          label: nextLabel,
          openingFund: nextFund,
          active: nextActive,
          createdAt: Number(data.createdAt ?? now),
        },
      } as T;
    }
    if (method === "DELETE") {
      const batch = writeBatch(db);
      batch.delete(accRef);
      batch.delete(doc(db, "profiles", nestedUid));
      await batch.commit();
      return { ok: true } as T;
    }
  }

  // Nested Staging Transactions
  if (pathname === "/api/nested/staging") {
    const { profile, ownerId, isOwner } = await requireSessionContext();
    if (method === "GET") {
      const stgSnap = isOwner
        ? await getDocs(
            query(
              collection(db, "nestedStagingTransactions"),
              where("ownerId", "==", ownerId),
              where("exported", "==", false),
              orderBy("date", "asc")
            )
          )
        : await getDocs(
            query(
              collection(db, "nestedStagingTransactions"),
              where("ownerId", "==", ownerId),
              where("nestedUserId", "==", profile.id),
              where("exported", "==", false)
            )
          );
      const accLabels = new Map<string, string>();
      if (isOwner) {
        const accSnap = await getDocs(query(collection(db, "nestedAccounts"), where("ownerId", "==", ownerId)));
        accSnap.docs.forEach((d) => accLabels.set(d.id, String(d.data().label || d.data().email || "Nested Account")));
      }
      const items = stgSnap.docs
        .map((d) => {
          const r = d.data();
          const nestedUid = String(r.nestedUserId ?? "");
          return {
            id: d.id,
            ownerId,
            nestedUserId: nestedUid,
            accountLabel: isOwner ? accLabels.get(nestedUid) ?? "Nested Account" : "My Staging",
            customerId: String(r.customerId ?? ""),
            customerName: String(r.customerName ?? ""),
            amount: Number(r.amount ?? 0),
            date: Number(r.date ?? 0),
            type: String(r.type ?? "payment"),
            notes: String(r.notes ?? ""),
            exported: Boolean(r.exported),
            createdAt: Number(r.createdAt ?? 0),
          };
        })
        .sort((a, b) => (isOwner ? a.date - b.date : b.date - a.date));
      return { items } as T;
    }

    if (method === "POST") {
      if (profile.role !== "nested") {
        throw new BackendHttpError(403, "Only nested collectors create staging rows.");
      }
      const body = stagingCreateSchema.parse(parseJsonBody(init));
      if (body.customerId.startsWith("temp_cust_")) {
        const tSnap = await getDoc(doc(db, "nestedTempCustomers", body.customerId));
        if (!tSnap.exists() || tSnap.data().ownerId !== ownerId || tSnap.data().nestedUserId !== profile.id) {
          throw new BackendHttpError(404, "Temporary customer not found.");
        }
      } else {
        const cSnap = await getDoc(doc(db, "customers", body.customerId));
        if (!cSnap.exists() || cSnap.data().ownerId !== ownerId) {
          throw new BackendHttpError(404, "Customer not found.");
        }
      }

      const id = genId("stg");
      const now = Date.now();
      const row = {
        id,
        ownerId,
        nestedUserId: profile.id,
        customerId: body.customerId,
        customerName: body.customerName,
        amount: body.amount,
        date: body.date,
        type: body.type,
        notes: body.notes.slice(0, 1000),
        exported: false,
        processingFeeCharged: body.processingFeeCharged ?? null,
        processingFeeAmount: body.processingFeeAmount ?? null,
        createdAt: now,
      };
      await setDoc(doc(db, "nestedStagingTransactions", id), row);
      return { item: row } as T;
    }
  }

  if (pathname === "/api/nested/staging/export" && method === "POST") {
    const { profile, ownerId } = await requireSessionContext();
    assertOwnerRole(profile);
    const { ids } = z.object({ ids: z.array(z.string().trim().min(1)).min(1) }).parse(parseJsonBody(init));
    const { snapshot } = await fetchOrDeltaSyncSnapshot(false);
    const now = Date.now();

    const stgSnaps = await Promise.all(ids.map((id) => getDoc(doc(db, "nestedStagingTransactions", id))));
    const pendingRows = stgSnaps
      .filter((s) => s.exists() && s.data().ownerId === ownerId && s.data().exported === false)
      .map((s) => ({ id: s.id, ...s.data() }) as Record<string, unknown>)
      .sort((a, b) => Number(a.date ?? 0) - Number(b.date ?? 0));

    let processed = 0;
    let skipped = 0;
    const newCustomers: Customer[] = [];
    const newLoans: Loan[] = [];
    const newPayments: Payment[] = [];
    const localLoans = [...snapshot.loans];
    const localCustomers = [...snapshot.customers];
    const localPayments = [...snapshot.payments];
    const villagesById = new Map(snapshot.villages.map((v) => [v.id, v]));

    for (const row of pendingRows) {
      let customerId = String(row.customerId ?? "");
      const nestedUserId = String(row.nestedUserId ?? "");
      const amount = Number(row.amount ?? 0);
      const date = Number(row.date ?? now);
      const type = String(row.type ?? "payment");
      const notes = String(row.notes ?? "");

      if (customerId.startsWith("temp_cust_")) {
        const tempSnap = await getDoc(doc(db, "nestedTempCustomers", customerId));
        if (tempSnap.exists() && tempSnap.data().ownerId === ownerId) {
          const temp = tempSnap.data();
          if (temp.realCustomerId) {
            customerId = String(temp.realCustomerId);
          } else {
            const newCustId = genId("cus");
            const newLoanId = genId("ln");
            const bookNumber = Number(temp.numericalId) > 0 ? Number(temp.numericalId) : 999999;
            const principal = Number(temp.principal ?? 0);
            const { interest, totalPayable } = calculateLoanTotals(principal);
            const feeCharged = temp.processingFeeCharged !== false;
            const feeAmt = feeCharged
              ? Number(temp.processingFeeAmount ?? calculateStandardProcessingFee(principal))
              : 0;
            const mode = temp.disbursementMode === "PHONE" ? "PHONE" : "CASH";
            const createdAt = Number(temp.createdAt ?? now);
            const vilName = villagesById.get(String(temp.villageId ?? ""))?.name ?? "";

            const custData = {
              id: newCustId,
              ownerId,
              villageId: String(temp.villageId),
              numericalId: bookNumber,
              name: String(temp.name ?? "Customer"),
              phone: String(temp.phone ?? ""),
              altPhone: String(temp.altPhone ?? ""),
              aadhaar: String(temp.aadhaar ?? ""),
              locationDesc: String(temp.locationDesc ?? ""),
              latitude: temp.latitude !== undefined ? temp.latitude : null,
              longitude: temp.longitude !== undefined ? temp.longitude : null,
              idDocSubmitted: false,
              photoSubmitted: false,
              chequeRequired: false,
              chequeSubmitted: false,
              coBorrowerName: String(temp.coBorrowerName ?? ""),
              coBorrowerId: temp.coBorrowerId !== undefined ? temp.coBorrowerId : null,
              active: true,
              isBlockedTombstone: false,
              createdAt,
              updatedAt: now,
              cycleStartDay: new Date(createdAt).getDay(),
              villageHistory: [
                {
                  villageId: String(temp.villageId),
                  villageName: vilName,
                  fromIsoWeek: getIsoWeekLabel(createdAt),
                  toIsoWeek: null,
                  bookNumber,
                },
              ],
              moveMeta: null,
              customRecommendedAmount: null,
              renewalRevision: 0,
            };
            const loanData = {
              id: newLoanId,
              ownerId,
              customerId: newCustId,
              principal,
              interest,
              totalPayable,
              balance: totalPayable,
              startDate: createdAt,
              status: "ACTIVE",
              disbursementMode: mode,
              paymentMode: mode,
              processingFeeCharged: feeCharged,
              processingFeeAmount: feeAmt,
              createdAt: now,
              updatedAt: now,
            };
            const b = writeBatch(db);
            b.set(doc(db, "customers", newCustId), custData);
            b.set(doc(db, "loans", newLoanId), loanData);
            b.update(tempSnap.ref, { realCustomerId: newCustId, realLoanId: newLoanId });
            await b.commit();

            const mappedC = sanitizeCustomer(mapCustomerDoc(newCustId, custData));
            const mappedL = mapLoanDoc(newLoanId, loanData);
            newCustomers.push(mappedC);
            newLoans.push(mappedL);
            localCustomers.push(mappedC);
            localLoans.push(mappedL);
            customerId = newCustId;
          }
        }
      }

      const cust = localCustomers.find((c) => c.id === customerId) ?? null;
      const activeLoan =
        localLoans
          .filter((l) => l.customerId === customerId && l.status === "ACTIVE")
          .sort((a, b) => b.startDate - a.startDate)[0] ?? null;

      if (type === "payment" && activeLoan) {
        const mode = /phonepe/i.test(notes) ? "PHONE" : "CASH";
        const payId = genId("pay");
        const payData = {
          id: payId,
          ownerId,
          loanId: activeLoan.id,
          customerId,
          amount,
          date,
          weekNumber: computeCollectionWeekNumber(activeLoan.startDate, date),
          paymentType: "REGULAR",
          paymentMode: mode,
          type: mode,
          notes: notes.slice(0, 500),
          nestedUserId,
          autoDue: false,
          idempotencyKey: null,
          createdAt: now,
          updatedAt: now,
        };
        const mappedP = mapPaymentDoc(payId, payData);
        localPayments.push(mappedP);
        const next = computeReconciledLoanState(
          activeLoan,
          localPayments.filter((p) => p.loanId === activeLoan.id)
        );
        const b = writeBatch(db);
        b.set(doc(db, "payments", payId), payData);
        if (next.changed) {
          b.update(doc(db, "loans", activeLoan.id), { balance: next.balance, status: next.status, updatedAt: now });
          activeLoan.balance = next.balance;
          activeLoan.status = next.status;
          newLoans.push({ ...activeLoan });
        }
        await b.commit();
        newPayments.push(mappedP);
        processed += 1;
      } else if (type === "DUE" && activeLoan && cust) {
        const cycleDay = resolveCycleStartDay(cust, activeLoan);
        const { weekNumber } = computePersonalCycleWeekNumber(activeLoan.startDate, date, cycleDay);
        const dueId = makeDuePaymentId(activeLoan.id, weekNumber);
        const dueData = {
          id: dueId,
          ownerId,
          loanId: activeLoan.id,
          customerId,
          amount: 0,
          date,
          weekNumber,
          paymentType: "DUE",
          paymentMode: "CASH",
          type: "DUE",
          notes: (notes || "Due Marked").slice(0, 500),
          nestedUserId,
          autoDue: false,
          idempotencyKey: null,
          createdAt: now,
          updatedAt: now,
        };
        await setDoc(doc(db, "payments", dueId), dueData);
        const mappedP = mapPaymentDoc(dueId, dueData);
        localPayments.push(mappedP);
        newPayments.push(mappedP);
        processed += 1;
      } else if (type === "RENEWAL_CLOSURE" && activeLoan) {
        const b = writeBatch(db);
        if (activeLoan.balance > 0) {
          const payId = genId("pay");
          const payData = {
            id: payId,
            ownerId,
            loanId: activeLoan.id,
            customerId,
            amount: activeLoan.balance,
            date,
            weekNumber: 0,
            paymentType: "RENEWAL_CLOSURE",
            paymentMode: "CASH",
            type: "CASH",
            notes: (notes || "Loan renewed - old balance cleared").slice(0, 500),
            nestedUserId,
            autoDue: false,
            idempotencyKey: null,
            createdAt: now,
            updatedAt: now,
          };
          b.set(doc(db, "payments", payId), payData);
          const mappedP = mapPaymentDoc(payId, payData);
          newPayments.push(mappedP);
          localPayments.push(mappedP);
        }
        b.update(doc(db, "loans", activeLoan.id), { status: "CLOSED", balance: 0, updatedAt: now });
        await b.commit();
        activeLoan.status = "CLOSED";
        activeLoan.balance = 0;
        newLoans.push({ ...activeLoan });
        processed += 1;
      } else if (type === "RENEWAL_DISBURSEMENT" && cust && amount > 0) {
        const newLoanId = genId("ln");
        const { interest, totalPayable } = calculateLoanTotals(amount);
        const feeCharged = row.processingFeeCharged === null ? true : Boolean(row.processingFeeCharged);
        const feeAmt = feeCharged
          ? row.processingFeeAmount !== null && row.processingFeeAmount !== undefined
            ? Number(row.processingFeeAmount)
            : calculateStandardProcessingFee(amount)
          : 0;
        const loanData = {
          id: newLoanId,
          ownerId,
          customerId,
          principal: amount,
          interest,
          totalPayable,
          balance: totalPayable,
          startDate: date,
          status: "ACTIVE",
          disbursementMode: "CASH",
          paymentMode: "CASH",
          processingFeeCharged: feeCharged,
          processingFeeAmount: feeAmt,
          createdAt: now,
          updatedAt: now,
        };
        await setDoc(doc(db, "loans", newLoanId), loanData);
        const mappedL = mapLoanDoc(newLoanId, loanData);
        newLoans.push(mappedL);
        localLoans.push(mappedL);
        processed += 1;
      } else {
        skipped += 1;
      }

      await updateDoc(doc(db, "nestedStagingTransactions", String(row.id)), { exported: true });
    }

    await mutateSnapshot(profile.id, (s) => ({
      ...s,
      customers: mergeById(s.customers, newCustomers),
      loans: mergeById(s.loans, newLoans),
      payments: mergeById(s.payments, newPayments),
    }));

    return { processed, skipped } as T;
  }

  const stgMatch = pathname.match(/^\/api\/nested\/staging\/([^/]+)$/);
  if (stgMatch && method === "DELETE") {
    const stgId = decodeURIComponent(stgMatch[1]);
    const { profile, ownerId, isOwner } = await requireSessionContext();
    const ref = doc(db, "nestedStagingTransactions", stgId);
    const snap = await getDoc(ref);
    if (!snap.exists() || snap.data().ownerId !== ownerId) {
      throw new BackendHttpError(404, "Staging transaction not found.");
    }
    if (!isOwner && (snap.data().nestedUserId !== profile.id || snap.data().exported === true)) {
      throw new BackendHttpError(403, "Cannot delete this staging record.");
    }
    await deleteDoc(ref);
    return { ok: true } as T;
  }

  // Nested Temp Customers
  if (pathname === "/api/nested/temp-customers") {
    const { profile, ownerId, isOwner } = await requireSessionContext();
    if (method === "GET") {
      const snap = isOwner
        ? await getDocs(query(collection(db, "nestedTempCustomers"), where("ownerId", "==", ownerId)))
        : await getDocs(
            query(
              collection(db, "nestedTempCustomers"),
              where("ownerId", "==", ownerId),
              where("nestedUserId", "==", profile.id)
            )
          );
      return {
        tempCustomers: snap.docs
          .map((d) => ({ id: d.id, ...d.data() }) as Record<string, unknown>)
          .sort((a, b) => Number(b.createdAt ?? 0) - Number(a.createdAt ?? 0)),
      } as T;
    }
    if (method === "POST") {
      if (profile.role !== "nested") {
        throw new BackendHttpError(403, "Only nested collectors create temporary customers.");
      }
      const body = tempCustSchema.parse(parseJsonBody(init));
      const vSnap = await getDoc(doc(db, "villages", body.villageId));
      if (!vSnap.exists() || vSnap.data().ownerId !== ownerId) {
        throw new BackendHttpError(404, "Village not found.");
      }
      const id = genId("temp_cust");
      const now = Date.now();
      const feeAmt = body.processingFeeCharged
        ? Math.min(body.principal, body.processingFeeAmount ?? calculateStandardProcessingFee(body.principal))
        : 0;
      const docData = {
        id,
        numericalId: body.numericalId,
        name: body.name,
        phone: body.phone,
        altPhone: body.altPhone,
        aadhaar: body.aadhaar,
        coBorrowerName: body.coBorrowerName,
        coBorrowerId: body.coBorrowerId,
        locationDesc: body.locationDesc,
        latitude: body.latitude,
        longitude: body.longitude,
        villageId: body.villageId,
        ownerId,
        nestedUserId: profile.id,
        createdAt: now,
        active: true,
        temporary: true,
        principal: body.principal,
        processingFeeCharged: body.processingFeeCharged,
        processingFeeAmount: feeAmt,
        disbursementMode: body.disbursementMode,
        realCustomerId: null,
        realLoanId: null,
      };
      await setDoc(doc(db, "nestedTempCustomers", id), docData);
      return { tempCustomer: docData } as T;
    }
  }

  // Nested Expenses
  if (pathname === "/api/nested/expenses") {
    const { profile, ownerId, isOwner } = await requireSessionContext();
    if (method === "GET") {
      const snap = isOwner
        ? await getDocs(query(collection(db, "nestedStagingExpenses"), where("ownerId", "==", ownerId)))
        : await getDocs(
            query(
              collection(db, "nestedStagingExpenses"),
              where("ownerId", "==", ownerId),
              where("nestedUserId", "==", profile.id)
            )
          );
      return {
        expenses: snap.docs
          .map((d) => ({ id: d.id, ...d.data() }) as Record<string, unknown>)
          .sort((a, b) => Number(b.date ?? 0) - Number(a.date ?? 0)),
      } as T;
    }
    if (method === "POST") {
      if (profile.role !== "nested") {
        throw new BackendHttpError(403, "Only nested collectors record field expenses.");
      }
      const body = nestedExpenseSchema.parse(parseJsonBody(init));
      const id = genId("nexp");
      const now = Date.now();
      const docData = {
        id,
        ownerId,
        nestedUserId: profile.id,
        amount: body.amount,
        date: body.date,
        note: body.note,
        createdAt: now,
      };
      await setDoc(doc(db, "nestedStagingExpenses", id), docData);
      return { expense: docData } as T;
    }
  }
  const nexpMatch = pathname.match(/^\/api\/nested\/expenses\/([^/]+)$/);
  if (nexpMatch && method === "DELETE") {
    const expId = decodeURIComponent(nexpMatch[1]);
    const { profile, ownerId, isOwner } = await requireSessionContext();
    const ref = doc(db, "nestedStagingExpenses", expId);
    const snap = await getDoc(ref);
    if (!snap.exists() || snap.data().ownerId !== ownerId) {
      throw new BackendHttpError(404, "Expense not found.");
    }
    if (!isOwner && snap.data().nestedUserId !== profile.id) {
      throw new BackendHttpError(403, "Cannot delete this expense.");
    }
    await deleteDoc(ref);
    return { ok: true } as T;
  }

  // On-Device Anonymized Advisor (0$ Free Tier)
  if (pathname === "/api/advisor" && method === "POST") {
    const { snapshot, isOwner } = await fetchOrDeltaSyncSnapshot(false);
    if (!isOwner) {
      throw new BackendHttpError(403, "AI Advisor is restricted to the account owner.");
    }
    const body = advisorSchema.parse(parseJsonBody(init));
    const { profile, villages, customers, loans, payments, expenses, investments } = snapshot;
    const now = Date.now();
    const todayStart = startOfLocalDay(now);
    const monthStart = startOfLocalMonth(now);
    const realCollections = payments.filter((p) => isRealCollection(p));
    const wallets = computeWallets({
      cashOpeningBalance: profile.cashOpeningBalance,
      phonepeOpeningBalance: profile.phonepeOpeningBalance,
      walletOpeningDate: profile.walletOpeningDate,
      loans,
      payments,
      expenses,
      investments,
    });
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
    const villagesById = new Map(villages.map((v) => [v.id, v]));
    const topDueAlerts = buildDueAlerts(customers, loansByCustomer, paymentsByLoan, villagesById, now, 5);
    const lastUserMessage = body.messages[body.messages.length - 1]?.content ?? "";

    const reply = buildLocalAdvisorResponse(lastUserMessage, {
      activeLoans: loans.filter((l) => l.status === "ACTIVE" && l.balance > 0).length,
      outstandingReceivables: loans.filter((l) => l.status === "ACTIVE").reduce((s, l) => s + l.balance, 0),
      collectedToday: realCollections.filter((p) => p.date >= todayStart).reduce((s, p) => s + p.amount, 0),
      collectedThisMonth: realCollections.filter((p) => p.date >= monthStart).reduce((s, p) => s + p.amount, 0),
      disbursedThisMonth: loans.filter((l) => l.startDate >= monthStart).reduce((s, l) => s + l.principal, 0),
      totalExpenses: expenses.reduce((s, e) => s + e.amount, 0),
      cashBalance: wallets.cash.current,
      phonepeBalance: wallets.phone.current,
      overdueCount: topDueAlerts.length,
      overdueExposure: topDueAlerts.reduce((s, a) => s + a.balance, 0),
    });

    return { configured: true, reply } as T;
  }

  throw new BackendHttpError(404, `Unknown endpoint: ${method} ${pathname}`);
}

export async function firebaseSignIn(email: string, password: string) {
  const auth = getFirebaseAuth();
  try {
    const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
    return cred.user;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid email or password.";
    if (
      msg.includes("invalid-credential") ||
      msg.includes("wrong-password") ||
      msg.includes("user-not-found") ||
      msg.includes("invalid-email")
    ) {
      throw new BackendHttpError(401, "Invalid email or password.");
    }
    if (msg.includes("too-many-requests")) {
      throw new BackendHttpError(429, "Too many failed attempts. Please wait briefly and try again.");
    }
    throw new BackendHttpError(400, msg);
  }
}

export async function firebaseSignUp(email: string, password: string, displayName: string) {
  const auth = getFirebaseAuth();
  const db = getFirebaseDb();
  try {
    const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
    const now = Date.now();
    await setDoc(doc(db, "profiles", cred.user.uid), {
      id: cred.user.uid,
      email: email.trim().toLowerCase(),
      role: "owner",
      parentOwnerId: null,
      active: true,
      displayName: displayName.trim() || email.split("@")[0] || "Owner",
      accountNotes: "",
      cashOpeningBalance: 0,
      phonepeOpeningBalance: 0,
      walletOpeningDate: null,
      createdAt: now,
      updatedAt: now,
    });
    await sendEmailVerification(cred.user).catch(() => {});
    return {
      user: cred.user,
      verificationEmailSent: true,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Registration failed.";
    if (msg.includes("email-already-in-use")) {
      throw new BackendHttpError(409, "An account with this email already exists.");
    }
    if (msg.includes("weak-password")) {
      throw new BackendHttpError(400, "Password must be at least 6 characters (use 8+ for stronger security).");
    }
    throw new BackendHttpError(400, msg);
  }
}

export async function firebaseSendResetEmail(email: string) {
  const auth = getFirebaseAuth();
  const origin = typeof window !== "undefined" ? window.location.origin : "https://kfinance-v2.web.app";
  await sendPasswordResetEmail(auth, email.trim(), {
    url: `${origin}/auth`,
    handleCodeInApp: false,
  });
  return { emailSent: true };
}

export async function firebaseVerifyResetCode(oobCode: string): Promise<string> {
  const auth = getFirebaseAuth();
  return await verifyPasswordResetCode(auth, oobCode);
}

export async function firebaseConfirmResetPassword(oobCode: string, newPassword: string): Promise<void> {
  const auth = getFirebaseAuth();
  await confirmPasswordReset(auth, oobCode, newPassword);
}

export async function firebaseApplyEmailVerification(oobCode: string): Promise<void> {
  const auth = getFirebaseAuth();
  await applyActionCode(auth, oobCode);
}

export async function firebaseResendVerificationEmail() {
  const auth = getFirebaseAuth();
  if (!auth.currentUser) {
    throw new BackendHttpError(401, "Sign in first to resend verification.");
  }
  const origin = typeof window !== "undefined" ? window.location.origin : "https://kfinance-v2.web.app";
  await sendEmailVerification(auth.currentUser, {
    url: `${origin}/auth?verified=1`,
    handleCodeInApp: false,
  });
  return { emailSent: true };
}

export async function firebaseSignOut() {
  const auth = getFirebaseAuth();
  const uid = auth.currentUser?.uid;
  await signOut(auth);
  if (uid) {
    await clearCachedWorkspace(uid);
  }
}
