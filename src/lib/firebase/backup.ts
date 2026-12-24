import {
  collection,
  doc,
  getDocs,
  query,
  where,
  writeBatch,
  type Firestore,
} from "firebase/firestore";
import { z } from "zod";
import { calculateLoanTotals, normalizeMode } from "@/lib/domain/loans";

export class BackendHttpError extends Error {
  status: number;
  data?: unknown;
  constructor(status: number, message: string, data?: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

const strId = z.string().trim().min(1).max(160);
const numFinite = z.number().finite();

const backupSchema = z.object({
  version: z.literal(1, { error: "Unsupported backup version. Expected version 1." }),
  ownerId: strId,
  villages: z.array(
    z.object({
      id: strId.max(80),
      ownerId: strId,
      name: z.string().trim().min(1).max(120),
      dayOfWeek: z.string().trim().min(1).max(20),
      shift: z.enum(["Morning", "Evening"]),
      routeHistory: z.array(z.unknown()).optional().default([]),
      createdAt: numFinite.optional(),
    })
  ),
  customers: z.array(
    z.object({
      id: strId.max(80),
      ownerId: strId,
      villageId: strId.max(80),
      numericalId: z.number().int().min(0).nullable().optional(),
      name: z.string().trim().min(1).max(160),
      phone: z.string().max(24).optional().default(""),
      altPhone: z.string().max(24).optional().default(""),
      aadhaar: z.string().max(20).optional().default(""),
      locationDesc: z.string().max(300).optional().default(""),
      latitude: numFinite.min(-90).max(90).nullable().optional(),
      longitude: numFinite.min(-180).max(180).nullable().optional(),
      idDocSubmitted: z.boolean().optional().default(false),
      photoSubmitted: z.boolean().optional().default(false),
      chequeRequired: z.boolean().optional().default(false),
      chequeSubmitted: z.boolean().optional().default(false),
      coBorrowerName: z.string().max(160).optional().default(""),
      coBorrowerId: numFinite.min(0).nullable().optional(),
      active: z.boolean().optional().default(true),
      isBlockedTombstone: z.boolean().optional().default(false),
      createdAt: numFinite.optional(),
      cycleStartDay: z.number().int().min(0).max(6).optional().default(0),
      villageHistory: z.array(z.unknown()).optional().default([]),
      moveMeta: z.record(z.string(), z.unknown()).nullable().optional(),
      customRecommendedAmount: z.number().int().positive().max(50_000_000).nullable().optional(),
      renewalRevision: z.number().int().min(0).optional().default(0),
    })
  ),
  loans: z.array(
    z.object({
      id: strId.max(80),
      ownerId: strId,
      customerId: strId.max(80),
      principal: numFinite.positive().max(1e12),
      interest: numFinite.min(0).max(1e12),
      totalPayable: numFinite.min(0).max(1e12),
      balance: numFinite.min(0).max(1e12),
      startDate: numFinite.min(0),
      status: z.enum(["ACTIVE", "CLOSED", "RENEWED"]),
      disbursementMode: z.enum(["CASH", "PHONE"]).optional().default("CASH"),
      processingFeeCharged: z.boolean().nullable().optional(),
      processingFeeAmount: numFinite.min(0).nullable().optional(),
      createdAt: numFinite.optional(),
    })
  ),
  payments: z.array(
    z.object({
      id: strId.max(80),
      ownerId: strId,
      loanId: strId.max(80),
      customerId: strId.max(80),
      amount: numFinite.min(0).max(1e12),
      date: numFinite.min(0),
      weekNumber: z.number().int().min(0).optional().default(0),
      paymentType: z.enum(["REGULAR", "DUE", "RENEWAL_CLOSURE"]),
      paymentMode: z.enum(["CASH", "PHONE"]).optional().default("CASH"),
      type: z.enum(["CASH", "PHONE", "DUE"]),
      notes: z.string().max(500).optional().default(""),
      nestedUserId: z.string().max(120).nullable().optional(),
      autoDue: z.boolean().optional().default(false),
      createdAt: numFinite.optional(),
    })
  ),
  balancingFunds: z.array(
    z.object({
      id: strId,
      ownerId: strId,
      nestedUserId: z.string().max(120).nullable().optional(),
      dateKey: z.string().max(16).nullable().optional(),
      amount: numFinite.min(0).max(1e12),
      isNested: z.boolean().optional().default(false),
      updatedAt: numFinite.optional(),
    })
  ),
  investments: z.array(
    z.object({
      id: strId.max(80),
      ownerId: strId,
      amount: numFinite.positive().max(1e12),
      date: numFinite.min(0),
      investorName: z.string().max(160).optional().default(""),
      mode: z.enum(["CASH", "PHONE"]).optional().default("CASH"),
      createdAt: numFinite.optional(),
    })
  ),
  expenses: z.array(
    z.object({
      id: strId.max(80),
      ownerId: strId,
      amount: numFinite.positive().max(1e12),
      date: numFinite.min(0),
      description: z.string().min(1).max(500),
      mode: z.enum(["CASH", "PHONE"]).optional().default("CASH"),
      createdAt: numFinite.optional(),
    })
  ),
});

async function commitOperations(
  db: Firestore,
  ops: Array<{ col: string; id: string; data: Record<string, unknown> }>
) {
  const CHUNK_SIZE = 400;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const batch = writeBatch(db);
    const slice = ops.slice(i, i + CHUNK_SIZE);
    for (const op of slice) {
      batch.set(doc(db, op.col, op.id), op.data, { merge: true });
    }
    await batch.commit();
  }
}

export async function exportOwnerBackup(db: Firestore, ownerId: string) {
  const qByOwner = (colName: string) =>
    getDocs(query(collection(db, colName), where("ownerId", "==", ownerId)));

  const [vSnap, cSnap, lSnap, pSnap, bfSnap, invSnap, expSnap] = await Promise.all([
    qByOwner("villages"),
    qByOwner("customers"),
    qByOwner("loans"),
    qByOwner("payments"),
    qByOwner("balancingFunds"),
    qByOwner("investments"),
    qByOwner("expenses"),
  ]);

  return {
    version: 1,
    ownerId,
    exportedAt: new Date().toISOString(),
    villages: vSnap.docs.map((d) => ({ ...d.data(), id: d.id })),
    customers: cSnap.docs.map((d) => ({ ...d.data(), id: d.id })),
    loans: lSnap.docs.map((d) => ({ ...d.data(), id: d.id })),
    payments: pSnap.docs.map((d) => ({ ...d.data(), id: d.id })),
    balancingFunds: bfSnap.docs.map((d) => ({ ...d.data(), id: d.id })),
    investments: invSnap.docs.map((d) => ({ ...d.data(), id: d.id })),
    expenses: expSnap.docs.map((d) => ({ ...d.data(), id: d.id })),
  };
}

export async function restoreOwnerBackup(db: Firestore, ownerId: string, raw: unknown) {
  if (!raw || typeof raw !== "object") {
    throw new BackendHttpError(400, "Invalid backup file.");
  }
  const parsed = backupSchema.parse(raw);
  if (parsed.ownerId !== ownerId) {
    throw new BackendHttpError(403, "This backup belongs to a different account.");
  }

  for (const [label, rows] of [
    ["villages", parsed.villages],
    ["customers", parsed.customers],
    ["loans", parsed.loans],
    ["payments", parsed.payments],
    ["balancingFunds", parsed.balancingFunds],
    ["investments", parsed.investments],
    ["expenses", parsed.expenses],
  ] as const) {
    for (const item of rows) {
      if (item.ownerId !== ownerId) {
        throw new BackendHttpError(403, `Record owner ID mismatch in ${label}.`);
      }
    }
  }

  const now = Date.now();
  const ownedVillageIds = new Set(parsed.villages.map((v) => v.id));
  const ownedCustomerIds = new Set(parsed.customers.map((c) => c.id));
  const existingVSnap = await getDocs(query(collection(db, "villages"), where("ownerId", "==", ownerId)));
  existingVSnap.docs.forEach((d) => ownedVillageIds.add(d.id));
  const existingCSnap = await getDocs(query(collection(db, "customers"), where("ownerId", "==", ownerId)));
  existingCSnap.docs.forEach((d) => ownedCustomerIds.add(d.id));

  for (const c of parsed.customers) {
    if (!ownedVillageIds.has(c.villageId)) {
      throw new BackendHttpError(403, `Customer "${c.name}" references a village not owned by your account.`);
    }
  }

  const ownedLoanCustomers = new Map<string, string>();
  const existingLSnap = await getDocs(query(collection(db, "loans"), where("ownerId", "==", ownerId)));
  existingLSnap.docs.forEach((d) => ownedLoanCustomers.set(d.id, String(d.data().customerId ?? "")));

  for (const l of parsed.loans) {
    if (!ownedCustomerIds.has(l.customerId)) {
      throw new BackendHttpError(403, `Loan "${l.id}" references a customer not owned by your account.`);
    }
    ownedLoanCustomers.set(l.id, l.customerId);
  }

  for (const p of parsed.payments) {
    const loanCustomer = ownedLoanCustomers.get(p.loanId);
    if (!loanCustomer || !ownedCustomerIds.has(p.customerId) || loanCustomer !== p.customerId) {
      throw new BackendHttpError(403, `Payment "${p.id}" references a loan or customer not owned by your account.`);
    }
  }

  const ops: Array<{ col: string; id: string; data: Record<string, unknown> }> = [];
  for (const v of parsed.villages) {
    ops.push({
      col: "villages",
      id: v.id,
      data: {
        id: v.id,
        ownerId,
        name: v.name,
        dayOfWeek: v.dayOfWeek,
        shift: v.shift,
        routeHistory: v.routeHistory.slice(0, 100),
        createdAt: Number(v.createdAt ?? now),
        updatedAt: now,
      },
    });
  }
  for (const c of parsed.customers) {
    const hasCoords = c.latitude !== undefined && c.latitude !== null && c.longitude !== undefined && c.longitude !== null;
    ops.push({
      col: "customers",
      id: c.id,
      data: {
        id: c.id,
        ownerId,
        villageId: c.villageId,
        numericalId: c.numericalId ?? null,
        name: c.name,
        phone: c.phone,
        altPhone: c.altPhone,
        aadhaar: c.aadhaar.includes("*") ? "" : c.aadhaar,
        locationDesc: c.locationDesc,
        latitude: hasCoords ? c.latitude : null,
        longitude: hasCoords ? c.longitude : null,
        idDocSubmitted: c.idDocSubmitted,
        photoSubmitted: c.photoSubmitted,
        chequeRequired: c.chequeRequired,
        chequeSubmitted: c.chequeSubmitted,
        coBorrowerName: c.coBorrowerName,
        coBorrowerId: c.coBorrowerId ?? null,
        active: c.active,
        isBlockedTombstone: c.isBlockedTombstone,
        createdAt: Number(c.createdAt ?? now),
        updatedAt: now,
        cycleStartDay: c.cycleStartDay,
        villageHistory: c.villageHistory.slice(0, 100),
        moveMeta: c.moveMeta ?? null,
        customRecommendedAmount: c.customRecommendedAmount ?? null,
        renewalRevision: c.renewalRevision,
      },
    });
  }
  for (const l of parsed.loans) {
    ops.push({
      col: "loans",
      id: l.id,
      data: {
        id: l.id,
        ownerId,
        customerId: l.customerId,
        principal: l.principal,
        interest: l.interest,
        totalPayable: l.totalPayable,
        balance: l.balance,
        startDate: l.startDate,
        status: l.status,
        disbursementMode: l.disbursementMode,
        paymentMode: l.disbursementMode,
        processingFeeCharged: l.processingFeeCharged ?? null,
        processingFeeAmount: l.processingFeeAmount ?? null,
        createdAt: Number(l.createdAt ?? now),
        updatedAt: now,
      },
    });
  }
  for (const p of parsed.payments) {
    ops.push({
      col: "payments",
      id: p.id,
      data: {
        id: p.id,
        ownerId,
        loanId: p.loanId,
        customerId: p.customerId,
        amount: p.amount,
        date: p.date,
        weekNumber: p.weekNumber,
        paymentType: p.paymentType,
        paymentMode: p.paymentMode,
        type: p.type,
        notes: p.notes.slice(0, 500),
        nestedUserId: p.nestedUserId ?? null,
        autoDue: p.autoDue,
        idempotencyKey: null,
        createdAt: Number(p.createdAt ?? now),
        updatedAt: now,
      },
    });
  }
  for (const bf of parsed.balancingFunds) {
    ops.push({
      col: "balancingFunds",
      id: bf.id,
      data: {
        id: bf.id,
        ownerId,
        nestedUserId: bf.nestedUserId ?? null,
        dateKey: bf.dateKey ?? null,
        amount: bf.amount,
        isNested: bf.isNested,
        updatedAt: Number(bf.updatedAt ?? now),
      },
    });
  }
  for (const inv of parsed.investments) {
    ops.push({
      col: "investments",
      id: inv.id,
      data: {
        id: inv.id,
        ownerId,
        amount: inv.amount,
        date: inv.date,
        investorName: inv.investorName,
        mode: inv.mode,
        createdAt: Number(inv.createdAt ?? now),
        updatedAt: now,
      },
    });
  }
  for (const e of parsed.expenses) {
    ops.push({
      col: "expenses",
      id: e.id,
      data: {
        id: e.id,
        ownerId,
        amount: e.amount,
        date: e.date,
        description: e.description,
        mode: e.mode,
        createdAt: Number(e.createdAt ?? now),
        updatedAt: now,
      },
    });
  }

  await commitOperations(db, ops);

  return {
    ok: true,
    merged: {
      villages: parsed.villages.length,
      customers: parsed.customers.length,
      loans: parsed.loans.length,
      payments: parsed.payments.length,
      balancingFunds: parsed.balancingFunds.length,
      investments: parsed.investments.length,
      expenses: parsed.expenses.length,
    },
  };
}

function parseTs(val: unknown, fallback: number): number {
  if (typeof val === "number" && Number.isFinite(val)) {
    return val < 1e11 && val > 0 ? Math.round(val * 1000) : Math.round(val);
  }
  if (typeof val === "string" && val.trim()) {
    const num = Number(val);
    if (Number.isFinite(num)) return parseTs(num, fallback);
    const ms = Date.parse(val);
    if (Number.isFinite(ms)) return ms;
  }
  if (val && typeof val === "object") {
    const obj = val as Record<string, unknown>;
    const sec = obj._seconds ?? obj.seconds;
    if (typeof sec === "number" && Number.isFinite(sec)) {
      return Math.round(sec * 1000);
    }
  }
  return fallback;
}

function normalizeCollectionArray(raw: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(raw)) {
    return raw.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"));
  }
  if (raw && typeof raw === "object") {
    return Object.entries(raw as Record<string, unknown>)
      .filter(([, v]) => Boolean(v && typeof v === "object"))
      .map(([id, v]) => ({ id, ...(v as Record<string, unknown>) }));
  }
  return [];
}

export async function importLegacyFirebaseJson(
  db: Firestore,
  ownerId: string,
  rawJson: unknown
): Promise<{ imported: Record<string, number> }> {
  if (!rawJson || typeof rawJson !== "object") {
    throw new BackendHttpError(400, "Upload a valid JSON export file.");
  }
  const obj = rawJson as Record<string, unknown>;
  const root = (obj.__collections__ && typeof obj.__collections__ === "object"
    ? obj.__collections__
    : obj) as Record<string, unknown>;

  const villagesRaw = normalizeCollectionArray(root.villages);
  const customersRaw = normalizeCollectionArray(root.customers);
  const loansRaw = normalizeCollectionArray(root.loans);
  const paymentsRaw = normalizeCollectionArray(root.payments);
  const expensesRaw = normalizeCollectionArray(root.expenses);
  const investmentsRaw = normalizeCollectionArray(root.investments);
  const blockedRaw = normalizeCollectionArray(root.blockedIdentities ?? root.blocked_identities);

  const now = Date.now();
  const ops: Array<{ col: string; id: string; data: Record<string, unknown> }> = [];
  const counts: Record<string, number> = {
    villages: 0,
    customers: 0,
    loans: 0,
    payments: 0,
    expenses: 0,
    investments: 0,
    blockedIdentities: 0,
  };

  for (const v of villagesRaw) {
    const id = String(v.id ?? "").trim();
    const name = String(v.name ?? "").trim();
    if (!id || !name) continue;
    ops.push({
      col: "villages",
      id,
      data: {
        id,
        ownerId,
        name: name.slice(0, 120),
        dayOfWeek: String(v.dayOfWeek ?? v.day ?? "Monday").slice(0, 20),
        shift: v.shift === "Evening" ? "Evening" : "Morning",
        routeHistory: Array.isArray(v.routeHistory) ? v.routeHistory.slice(0, 100) : [],
        createdAt: parseTs(v.createdAt, now),
        updatedAt: now,
      },
    });
    counts.villages += 1;
  }

  for (const c of customersRaw) {
    const id = String(c.id ?? "").trim();
    const villageId = String(c.villageId ?? "").trim();
    const name = String(c.name ?? "").trim();
    if (!id || !villageId || !name) continue;
    const lat = typeof c.latitude === "number" ? c.latitude : null;
    const lng = typeof c.longitude === "number" ? c.longitude : null;
    const hasCoords = lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng);
    const aadhaarRaw = String(c.aadhaar ?? c.aadhar ?? "").replace(/\D/g, "").slice(0, 12);
    const active = c.active !== undefined ? Boolean(c.active) : c.isActive !== false;
    ops.push({
      col: "customers",
      id,
      data: {
        id,
        ownerId,
        villageId,
        numericalId: typeof c.numericalId === "number" && Number.isInteger(c.numericalId) ? c.numericalId : null,
        name: name.slice(0, 160),
        phone: String(c.phone ?? "").slice(0, 24),
        altPhone: String(c.altPhone ?? "").slice(0, 24),
        aadhaar: aadhaarRaw,
        locationDesc: String(c.locationDesc ?? "").slice(0, 300),
        latitude: hasCoords ? lat : null,
        longitude: hasCoords ? lng : null,
        idDocSubmitted: Boolean(c.idDocSubmitted ?? c.aadharSubmitted),
        photoSubmitted: Boolean(c.photoSubmitted ?? c.passportPhotoSubmitted),
        chequeRequired: Boolean(c.chequeRequired),
        chequeSubmitted: Boolean(c.chequeSubmitted),
        coBorrowerName: String(c.coBorrowerName ?? c.coName ?? "").slice(0, 160),
        coBorrowerId: typeof c.coBorrowerId === "number" && Number.isFinite(c.coBorrowerId) ? c.coBorrowerId : null,
        active,
        isBlockedTombstone: Boolean(c.isBlockedTombstone) || name === "[Blocked ID]",
        createdAt: parseTs(c.createdAt, now),
        updatedAt: now,
        cycleStartDay: typeof c.cycleStartDay === "number" && c.cycleStartDay >= 0 && c.cycleStartDay <= 6 ? Math.trunc(c.cycleStartDay) : 0,
        villageHistory: Array.isArray(c.villageHistory) ? c.villageHistory.slice(0, 100) : [],
        moveMeta: c.moveMeta && typeof c.moveMeta === "object" ? c.moveMeta : null,
        customRecommendedAmount:
          typeof c.customRecommendedAmount === "number" && c.customRecommendedAmount > 0
            ? Math.round(c.customRecommendedAmount)
            : null,
        renewalRevision: typeof c.renewalRevision === "number" && c.renewalRevision >= 0 ? Math.trunc(c.renewalRevision) : 0,
      },
    });
    counts.customers += 1;
  }

  for (const l of loansRaw) {
    const id = String(l.id ?? "").trim();
    const customerId = String(l.customerId ?? "").trim();
    const principal = Number(l.principal ?? l.principalAmount ?? 0);
    if (!id || !customerId || !Number.isFinite(principal) || principal <= 0) continue;
    const calc = calculateLoanTotals(principal);
    const interest = Number.isFinite(Number(l.interest ?? l.interestAmount))
      ? Number(l.interest ?? l.interestAmount)
      : calc.interest;
    const totalPayable = Number.isFinite(Number(l.totalPayable)) ? Number(l.totalPayable) : calc.totalPayable;
    const rawBalance = l.balance ?? l.balanceAmount;
    const balance = Math.max(0, Number.isFinite(Number(rawBalance)) ? Number(rawBalance) : totalPayable);
    const status = l.status === "CLOSED" || l.status === "RENEWED" ? l.status : "ACTIVE";
    const mode = normalizeMode(l.disbursementMode ?? l.disbursement_mode ?? l.paymentMode);
    ops.push({
      col: "loans",
      id,
      data: {
        id,
        ownerId,
        customerId,
        principal,
        interest,
        totalPayable,
        balance,
        startDate: parseTs(l.startDate ?? l.createdAt, now),
        status,
        disbursementMode: mode,
        paymentMode: mode,
        processingFeeCharged: l.processingFeeCharged === undefined ? null : Boolean(l.processingFeeCharged),
        processingFeeAmount:
          l.processingFeeAmount === undefined || l.processingFeeAmount === null
            ? null
            : Math.max(0, Number(l.processingFeeAmount)),
        createdAt: parseTs(l.createdAt, now),
        updatedAt: now,
      },
    });
    counts.loans += 1;
  }

  for (const p of paymentsRaw) {
    const id = String(p.id ?? "").trim();
    const loanId = String(p.loanId ?? "").trim();
    const customerId = String(p.customerId ?? "").trim();
    if (!id || !loanId || !customerId) continue;
    const amount = Math.max(0, Number(p.amount ?? p.amountPaid ?? 0));
    const paymentType =
      p.paymentType === "DUE" || p.type === "DUE"
        ? "DUE"
        : p.paymentType === "RENEWAL_CLOSURE"
          ? "RENEWAL_CLOSURE"
          : "REGULAR";
    const paymentMode = normalizeMode(p.paymentMode ?? p.type);
    const type = paymentType === "DUE" ? "DUE" : paymentMode;
    ops.push({
      col: "payments",
      id,
      data: {
        id,
        ownerId,
        loanId,
        customerId,
        amount,
        date: parseTs(p.date ?? p.paymentDate ?? p.createdAt, now),
        weekNumber: Math.max(0, Math.trunc(Number(p.weekNumber ?? 0) || 0)),
        paymentType,
        paymentMode,
        type,
        notes: String(p.notes ?? "").slice(0, 500),
        nestedUserId: p.nestedUserId ? String(p.nestedUserId) : null,
        autoDue: Boolean(p.autoDue),
        idempotencyKey: null,
        createdAt: parseTs(p.createdAt ?? p.paymentDate, now),
        updatedAt: now,
      },
    });
    counts.payments += 1;
  }

  for (const e of expensesRaw) {
    const id = String(e.id ?? "").trim();
    const amount = Number(e.amount ?? 0);
    if (!id || !Number.isFinite(amount) || amount <= 0) continue;
    ops.push({
      col: "expenses",
      id,
      data: {
        id,
        ownerId,
        amount,
        date: parseTs(e.date ?? e.createdAt, now),
        description: (String(e.description ?? e.note ?? "Expense").trim() || "Expense").slice(0, 500),
        mode: normalizeMode(e.mode ?? e.payment_mode),
        createdAt: parseTs(e.createdAt ?? e.date, now),
        updatedAt: now,
      },
    });
    counts.expenses += 1;
  }

  for (const inv of investmentsRaw) {
    const id = String(inv.id ?? "").trim();
    const amount = Number(inv.amount ?? 0);
    if (!id || !Number.isFinite(amount) || amount <= 0) continue;
    ops.push({
      col: "investments",
      id,
      data: {
        id,
        ownerId,
        amount,
        date: parseTs(inv.date ?? inv.createdAt, now),
        investorName: String(inv.investorName ?? "").slice(0, 160),
        mode: normalizeMode(inv.mode ?? inv.payment_mode),
        createdAt: parseTs(inv.createdAt ?? inv.date, now),
        updatedAt: now,
      },
    });
    counts.investments += 1;
  }

  for (const blk of blockedRaw) {
    const aadhaar = String(blk.aadhaar ?? blk.aadhaarNumber ?? "").replace(/\D/g, "");
    if (!/^\d{12}$/.test(aadhaar)) continue;
    const docId = `${ownerId}_${aadhaar}`;
    ops.push({
      col: "blockedIdentities",
      id: docId,
      data: {
        ownerId,
        aadhaar,
        reason: String(blk.reason ?? "").slice(0, 500),
        blockedBy: String(blk.blockedBy ?? blk.blocked_by ?? ownerId).slice(0, 128),
        blockedAt: parseTs(blk.blockedAt ?? blk.blocked_at, now),
      },
    });
    counts.blockedIdentities += 1;
  }

  await commitOperations(db, ops);
  return { imported: counts };
}
