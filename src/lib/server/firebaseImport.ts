import crypto from "node:crypto";
import type { PoolClient } from "pg";
import { calculateLoanTotals, normalizeMode } from "../domain/loans.ts";

export interface ServiceAccountJson {
  project_id: string;
  client_email: string;
  private_key: string;
}

export interface LegacyImportCollections {
  villages?: Array<Record<string, unknown>>;
  customers?: Array<Record<string, unknown>>;
  loans?: Array<Record<string, unknown>>;
  payments?: Array<Record<string, unknown>>;
  expenses?: Array<Record<string, unknown>>;
  investments?: Array<Record<string, unknown>>;
  balancingFunds?: Array<Record<string, unknown>>;
  blockedIdentities?: Array<Record<string, unknown>>;
  investmentPlans?: Array<Record<string, unknown>>;
  cashflowSettings?: Array<Record<string, unknown>>;
  profiles?: Array<Record<string, unknown>>;
  nestedAccounts?: Array<Record<string, unknown>>;
  nestedCustomers?: Array<Record<string, unknown>>;
  nestedTransactions?: Array<Record<string, unknown>>;
  nestedExpenses?: Array<Record<string, unknown>>;
  _all?: Record<string, Array<Record<string, unknown>>>;
}

function base64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

export async function getGoogleAccessToken(sa: ServiceAccountJson): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/datastore",
      aud: "https://oauth2.googleapis.com/token",
      exp: nowSec + 3600,
      iat: nowSec,
    })
  );
  const unsigned = `${header}.${claim}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(unsigned);
  const signature = base64Url(signer.sign(sa.private_key));
  const jwt = `${unsigned}.${signature}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firebase auth failed (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) throw new Error("No access token returned by Google OAuth.");
  return data.access_token;
}

function decodeFirestoreValue(val: Record<string, unknown> | undefined): unknown {
  if (!val || typeof val !== "object") return null;
  if ("nullValue" in val) return null;
  if ("stringValue" in val) return String(val.stringValue);
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("booleanValue" in val) return Boolean(val.booleanValue);
  if ("timestampValue" in val) return Date.parse(String(val.timestampValue));
  if ("arrayValue" in val) {
    const arr = (val.arrayValue as { values?: Array<Record<string, unknown>> })?.values ?? [];
    return arr.map(decodeFirestoreValue);
  }
  if ("mapValue" in val) {
    const fields = (val.mapValue as { fields?: Record<string, Record<string, unknown>> })?.fields ?? {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function decodeFirestoreDoc(doc: { name?: string; fields?: Record<string, Record<string, unknown>> }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (doc.name) {
    const parts = doc.name.split("/");
    out.id = parts[parts.length - 1];
  }
  if (doc.fields) {
    for (const [k, v] of Object.entries(doc.fields)) {
      out[k] = decodeFirestoreValue(v);
    }
  }
  return out;
}

async function fetchFirestoreCollection(
  projectId: string,
  accessToken: string,
  collectionName: string
): Promise<Array<Record<string, unknown>>> {
  const items: Array<Record<string, unknown>> = [];
  let pageToken: string | undefined;

  do {
    const url = new URL(
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${encodeURIComponent(collectionName)}`
    );
    url.searchParams.set("pageSize", "300");
    if (pageToken) url.searchParams.set("pageToken", pageToken);

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (res.status === 404) return [];
    if (!res.ok) {
      const msg = await res.text();
      throw new Error(`Failed reading Firestore collection '${collectionName}' (${res.status}): ${msg.slice(0, 180)}`);
    }

    const data = (await res.json()) as {
      documents?: Array<{ name?: string; fields?: Record<string, Record<string, unknown>> }>;
      nextPageToken?: string;
    };

    for (const doc of data.documents ?? []) {
      items.push(decodeFirestoreDoc(doc));
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return items;
}

async function fetchFirstNonEmptyCollection(
  projectId: string,
  accessToken: string,
  candidates: string[]
): Promise<Array<Record<string, unknown>>> {
  for (const name of candidates) {
    const rows = await fetchFirestoreCollection(projectId, accessToken, name);
    if (rows.length > 0) return rows;
  }
  return [];
}

export async function pullFromFirestore(
  sa: ServiceAccountJson,
  sourceOwnerUid?: string
): Promise<LegacyImportCollections> {
  const accessToken = await getGoogleAccessToken(sa);

  const [
    villages,
    customers,
    loans,
    payments,
    expenses,
    investments,
    balancingFunds,
    blockedIdentities,
    investmentPlans,
    cashflowSettings,
    profiles,
  ] = await Promise.all([
    fetchFirstNonEmptyCollection(sa.project_id, accessToken, ["villages"]),
    fetchFirstNonEmptyCollection(sa.project_id, accessToken, ["customers"]),
    fetchFirstNonEmptyCollection(sa.project_id, accessToken, ["loans"]),
    fetchFirstNonEmptyCollection(sa.project_id, accessToken, ["payments"]),
    fetchFirstNonEmptyCollection(sa.project_id, accessToken, ["expenses"]),
    fetchFirstNonEmptyCollection(sa.project_id, accessToken, ["investments"]),
    fetchFirstNonEmptyCollection(sa.project_id, accessToken, ["balancingFunds", "balancingFund", "balancing_funds"]),
    fetchFirstNonEmptyCollection(sa.project_id, accessToken, ["blockedIdentities", "blocked_identities", "blockedAadhaar"]),
    fetchFirstNonEmptyCollection(sa.project_id, accessToken, ["investmentPlans", "investment_plans"]),
    fetchFirstNonEmptyCollection(sa.project_id, accessToken, ["cashflowSettings", "cashflow_settings"]),
    fetchFirstNonEmptyCollection(sa.project_id, accessToken, ["profiles", "users"]),
  ]);

  const filterOwner = (rows: Array<Record<string, unknown>>) => {
    if (!sourceOwnerUid) return rows;
    return rows.filter((r) => {
      const oid = String(r.ownerId ?? r.owner_id ?? r.ownerUid ?? r.masterUserId ?? r.userId ?? r.parentUid ?? "");
      return !oid || oid === sourceOwnerUid;
    });
  };

  return {
    villages: filterOwner(villages),
    customers: filterOwner(customers),
    loans: filterOwner(loans),
    payments: filterOwner(payments),
    expenses: filterOwner(expenses),
    investments: filterOwner(investments),
    balancingFunds: filterOwner(balancingFunds),
    blockedIdentities: filterOwner(blockedIdentities),
    investmentPlans: filterOwner(investmentPlans),
    cashflowSettings: filterOwner(cashflowSettings),
    profiles: filterOwner(profiles),
  };
}

export function parseTimestampMs(val: unknown, fallback = Date.now()): number {
  if (typeof val === "number" && Number.isFinite(val)) {
    return val < 1e11 && val > 0 ? Math.round(val * 1000) : Math.round(val);
  }
  if (typeof val === "string" && val.trim()) {
    const asNum = Number(val);
    if (Number.isFinite(asNum)) return parseTimestampMs(asNum, fallback);
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (val && typeof val === "object") {
    const obj = val as Record<string, unknown>;
    const sec = obj._seconds ?? obj.seconds;
    const nano = obj._nanoseconds ?? obj.nanoseconds ?? 0;
    if (typeof sec === "number" && Number.isFinite(sec)) {
      return Math.round(sec * 1000 + Number(nano) / 1e6);
    }
  }
  return fallback;
}

function asNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function detectPrimaryOwnerUid(data: LegacyImportCollections, explicitOwnerUid?: string): string | null {
  if (explicitOwnerUid) return explicitOwnerUid;
  const counts = new Map<string, number>();
  for (const c of data.customers ?? []) {
    const uid = String(c.userId ?? c.ownerId ?? c.ownerUid ?? "");
    if (uid) counts.set(uid, (counts.get(uid) ?? 0) + 1);
  }
  if (counts.size === 0) {
    for (const v of data.villages ?? []) {
      const uid = String(v.userId ?? v.ownerId ?? "");
      if (uid) counts.set(uid, (counts.get(uid) ?? 0) + 1);
    }
  }
  if (counts.size <= 1) return [...counts.keys()][0] ?? null;
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

function belongsToOwner(row: Record<string, unknown>, sourceOwnerUid: string | null): boolean {
  if (!sourceOwnerUid) return true;
  const uid = String(
    row.ownerUid ?? row.ownerId ?? row.owner_id ?? row.masterUserId ?? row.userId ?? row.parentUid ?? ""
  );
  return !uid || uid === sourceOwnerUid;
}

export async function importLegacyCollectionsInTx(
  client: PoolClient,
  targetOwnerId: string,
  data: LegacyImportCollections,
  explicitSourceOwnerUid?: string
) {
  const now = Date.now();
  const sourceOwnerUid = detectPrimaryOwnerUid(data, explicitSourceOwnerUid);

  const counts = {
    villages: 0,
    customers: 0,
    loans: 0,
    payments: 0,
    expenses: 0,
    investments: 0,
    balancingFunds: 0,
    blockedIdentities: 0,
    investmentPlans: 0,
    nestedAccounts: 0,
    nestedTempCustomers: 0,
    nestedStagingTransactions: 0,
    nestedStagingExpenses: 0,
  };

  // 1. Villages
  const validVillageIds = new Set<string>();
  const existingVil = await client.query(`SELECT id FROM villages WHERE owner_id = $1`, [targetOwnerId]);
  for (const r of existingVil.rows) validVillageIds.add(String(r.id));

  for (const v of data.villages ?? []) {
    if (!belongsToOwner(v, sourceOwnerUid)) continue;
    const id = String(v.id ?? "").slice(0, 80);
    if (!id) continue;
    const name = String(v.name ?? "Village").trim().slice(0, 120) || "Village";
    const dayOfWeek = String(v.dayOfWeek ?? v.day_of_week ?? v.day ?? "Monday").slice(0, 20);
    const shift = v.shift === "Evening" ? "Evening" : "Morning";
    const createdAt = parseTimestampMs(v.createdAt ?? v.created_at, now);
    const routeHistory = Array.isArray(v.routeHistory ?? v.route_history)
      ? (v.routeHistory ?? v.route_history)
      : [{ dayOfWeek, shift, from: createdAt, to: null }];

    await client.query(
      `INSERT INTO villages (id, owner_id, name, day_of_week, shift, route_history, created_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
       ON CONFLICT (id) DO UPDATE SET
         name=EXCLUDED.name, day_of_week=EXCLUDED.day_of_week, shift=EXCLUDED.shift, route_history=EXCLUDED.route_history
       WHERE villages.owner_id = EXCLUDED.owner_id`,
      [id, targetOwnerId, name, dayOfWeek, shift, JSON.stringify(routeHistory), createdAt]
    );
    validVillageIds.add(id);
    counts.villages += 1;
  }

  // 2. Customers (batched in chunks of 200)
  const validCustomerIds = new Set<string>();
  const existingCust = await client.query(`SELECT id FROM customers WHERE owner_id = $1`, [targetOwnerId]);
  for (const r of existingCust.rows) validCustomerIds.add(String(r.id));

  const customerRows: Array<unknown[]> = [];
  for (const c of data.customers ?? []) {
    if (!belongsToOwner(c, sourceOwnerUid)) continue;
    const id = String(c.id ?? "").slice(0, 80);
    const villageId = String(c.villageId ?? c.village_id ?? "").slice(0, 80);
    if (!id || !villageId || !validVillageIds.has(villageId)) continue;

    const rawNumId = c.numericalId ?? c.numerical_id ?? c.bookNumber ?? null;
    const numericalId =
      rawNumId !== null && rawNumId !== undefined && Number.isFinite(Number(rawNumId)) && Number(rawNumId) >= 0
        ? Math.trunc(Number(rawNumId))
        : null;
    const createdAt = parseTimestampMs(c.createdAt ?? c.created_at, now);
    const cycleDayRaw = c.cycleStartDay ?? c.cycle_start_day;
    const cycleStartDay =
      typeof cycleDayRaw === "number" && cycleDayRaw >= 0 && cycleDayRaw <= 6
        ? Math.trunc(cycleDayRaw)
        : new Date(createdAt).getDay();

    const latRaw = c.latitude ?? c.lat;
    const lngRaw = c.longitude ?? c.lng;
    const lat = typeof latRaw === "number" && latRaw >= -90 && latRaw <= 90 ? latRaw : null;
    const lng = typeof lngRaw === "number" && lngRaw >= -180 && lngRaw <= 180 ? lngRaw : null;

    const recRaw = c.customRecommendedAmount ?? c.customRecommendedLoanAmount ?? c.custom_recommended_amount;
    const customRec =
      typeof recRaw === "number" && Number.isInteger(recRaw) && recRaw > 0 && recRaw <= 50_000_000
        ? recRaw
        : null;

    const moveMeta =
      c.moveMeta ?? c.move_meta ??
      (c.movedAt
        ? {
            movedAt: parseTimestampMs(c.movedAt, createdAt),
            previousVillageId: String(c.previousVillageId ?? c.movedFromVillage ?? ""),
            previousVillageName: "",
            previousBookNumber: c.previousNumericalId ?? c.movedFromNumericalId ?? null,
            fromVillageId: String(c.movedFromVillage ?? c.previousVillageId ?? ""),
            toVillageId: String(c.movedToVillage ?? villageId),
            movedOnPersonalWeekDate: String(c.movedOnWeek ?? ""),
            movedFromBookNumber: c.movedFromNumericalId ?? c.previousNumericalId ?? null,
          }
        : null);

    const isActive = c.active !== undefined ? Boolean(c.active) : c.isActive !== undefined ? Boolean(c.isActive) : true;
    const isTombstone = Boolean(c.isBlockedTombstone ?? c.is_blocked_tombstone ?? c.isBlocked ?? (c.name === "[Blocked ID]"));

    customerRows.push([
      id,
      targetOwnerId,
      villageId,
      numericalId,
      String(c.name ?? "Customer").slice(0, 160),
      String(c.phone ?? "").slice(0, 24),
      String(c.altPhone ?? c.alt_phone ?? c.alternativePhone ?? "").slice(0, 24),
      String(c.aadhaar ?? c.aadhar ?? c.identityNumber ?? "").replace(/\D/g, "").slice(0, 20),
      String(c.locationDesc ?? c.location_desc ?? c.location ?? "").slice(0, 300),
      lat !== null && lng !== null ? lat : null,
      lat !== null && lng !== null ? lng : null,
      Boolean(c.idDocSubmitted ?? c.id_doc_submitted ?? c.aadharSubmitted),
      Boolean(c.photoSubmitted ?? c.photo_submitted ?? c.passportPhotoSubmitted),
      Boolean(c.chequeRequired ?? c.cheque_required),
      Boolean(c.chequeSubmitted ?? c.cheque_submitted),
      String(c.coBorrowerName ?? c.co_borrower_name ?? c.coName ?? "").slice(0, 160),
      c.coBorrowerId !== undefined && c.coBorrowerId !== null
        ? asNum(c.coBorrowerId, 0)
        : c.coId !== undefined && c.coId !== null
          ? asNum(c.coId, 0)
          : null,
      isActive,
      isTombstone,
      createdAt,
      cycleStartDay,
      JSON.stringify(Array.isArray(c.villageHistory ?? c.village_history) ? (c.villageHistory ?? c.village_history) : []),
      moveMeta ? JSON.stringify(moveMeta) : null,
      customRec,
      Math.max(0, Math.trunc(asNum(c.renewalRevision ?? c.renewal_revision, 0))),
    ]);
    validCustomerIds.add(id);
  }

  for (let i = 0; i < customerRows.length; i += 200) {
    const chunk = customerRows.slice(i, i + 200);
    const cols = 25;
    const placeholders = chunk
      .map((_, rIdx) => {
        const base = rIdx * cols;
        const p = Array.from({ length: cols }, (__, cIdx) => {
          const n = base + cIdx + 1;
          return cIdx === 21 || cIdx === 22 ? `$${n}::jsonb` : `$${n}`;
        });
        return `(${p.join(",")})`;
      })
      .join(",");

    await client.query(
      `INSERT INTO customers (
        id, owner_id, village_id, numerical_id, name, phone, alt_phone, aadhaar,
        location_desc, latitude, longitude, id_doc_submitted, photo_submitted,
        cheque_required, cheque_submitted, co_borrower_name, co_borrower_id,
        active, is_blocked_tombstone, created_at, cycle_start_day, village_history,
        move_meta, custom_recommended_amount, renewal_revision
      ) VALUES ${placeholders}
      ON CONFLICT (id) DO UPDATE SET
        village_id=EXCLUDED.village_id, numerical_id=EXCLUDED.numerical_id, name=EXCLUDED.name,
        phone=EXCLUDED.phone, alt_phone=EXCLUDED.alt_phone, aadhaar=EXCLUDED.aadhaar,
        location_desc=EXCLUDED.location_desc, latitude=EXCLUDED.latitude, longitude=EXCLUDED.longitude,
        id_doc_submitted=EXCLUDED.id_doc_submitted, photo_submitted=EXCLUDED.photo_submitted,
        cheque_required=EXCLUDED.cheque_required, cheque_submitted=EXCLUDED.cheque_submitted,
        co_borrower_name=EXCLUDED.co_borrower_name, co_borrower_id=EXCLUDED.co_borrower_id,
        active=EXCLUDED.active, is_blocked_tombstone=EXCLUDED.is_blocked_tombstone,
        cycle_start_day=EXCLUDED.cycle_start_day, village_history=EXCLUDED.village_history,
        move_meta=EXCLUDED.move_meta, custom_recommended_amount=EXCLUDED.custom_recommended_amount,
        renewal_revision=EXCLUDED.renewal_revision
      WHERE customers.owner_id = EXCLUDED.owner_id`,
      chunk.flat()
    );
    counts.customers += chunk.length;
  }

  // 3. Loans (batched in chunks of 300)
  const validLoanIds = new Set<string>();
  const existingLoans = await client.query(`SELECT id FROM loans WHERE owner_id = $1`, [targetOwnerId]);
  for (const r of existingLoans.rows) validLoanIds.add(String(r.id));

  const loanRows: Array<unknown[]> = [];
  for (const l of data.loans ?? []) {
    if (!belongsToOwner(l, sourceOwnerUid)) continue;
    const id = String(l.id ?? "").slice(0, 80);
    const customerId = String(l.customerId ?? l.customer_id ?? "").slice(0, 80);
    const principal = asNum(l.principal ?? l.principalAmount ?? l.principal_amount ?? l.loanAmount ?? l.amount, 0);
    if (!id || !customerId || !validCustomerIds.has(customerId) || principal <= 0) continue;

    const { interest, totalPayable } = calculateLoanTotals(principal);
    const rawBalance = l.balance ?? l.balanceAmount ?? l.balance_amount;
    const balance = Math.max(0, asNum(rawBalance, totalPayable));
    const startDate = parseTimestampMs(l.startDate ?? l.start_date, now);
    const statusRaw = String(l.status ?? "ACTIVE").toUpperCase();
    const status = statusRaw === "CLOSED" || statusRaw === "RENEWED" ? statusRaw : "ACTIVE";
    const mode = normalizeMode(l.disbursementMode ?? l.disbursement_mode ?? l.paymentMode ?? l.payment_mode);
    const feeChargedRaw = l.processingFeeCharged ?? l.processing_fee_charged;
    const feeCharged = feeChargedRaw === undefined || feeChargedRaw === null ? null : Boolean(feeChargedRaw);
    const feeAmountRaw = l.processingFeeAmount ?? l.processing_fee_amount;
    const feeAmount =
      feeAmountRaw !== undefined && feeAmountRaw !== null && Number.isFinite(Number(feeAmountRaw))
        ? Math.max(0, Number(feeAmountRaw))
        : null;

    loanRows.push([
      id,
      targetOwnerId,
      customerId,
      principal,
      asNum(l.interest ?? l.interestAmount, interest),
      asNum(l.totalPayable ?? l.total_payable, totalPayable),
      status === "ACTIVE" ? balance : 0,
      startDate,
      status,
      mode,
      mode,
      feeCharged,
      feeAmount,
      parseTimestampMs(l.createdAt ?? l.created_at, startDate),
    ]);
    validLoanIds.add(id);
  }

  for (let i = 0; i < loanRows.length; i += 300) {
    const chunk = loanRows.slice(i, i + 300);
    const cols = 14;
    const placeholders = chunk
      .map((_, rIdx) => `(${Array.from({ length: cols }, (__, cIdx) => `$${rIdx * cols + cIdx + 1}`).join(",")})`)
      .join(",");

    await client.query(
      `INSERT INTO loans (
        id, owner_id, customer_id, principal, interest, total_payable, balance,
        start_date, status, disbursement_mode, payment_mode,
        processing_fee_charged, processing_fee_amount, created_at
      ) VALUES ${placeholders}
      ON CONFLICT (id) DO UPDATE SET
        principal=EXCLUDED.principal, interest=EXCLUDED.interest, total_payable=EXCLUDED.total_payable,
        balance=EXCLUDED.balance, start_date=EXCLUDED.start_date, status=EXCLUDED.status,
        disbursement_mode=EXCLUDED.disbursement_mode, payment_mode=EXCLUDED.payment_mode,
        processing_fee_charged=EXCLUDED.processing_fee_charged, processing_fee_amount=EXCLUDED.processing_fee_amount
      WHERE loans.owner_id = EXCLUDED.owner_id`,
      chunk.flat()
    );
    counts.loans += chunk.length;
  }

  // 4. Payments (batched in chunks of 500 — fast for 18,000+ rows!)
  const paymentRows: Array<unknown[]> = [];
  for (const p of data.payments ?? []) {
    if (!belongsToOwner(p, sourceOwnerUid)) continue;
    const id = String(p.id ?? "").slice(0, 80);
    const loanId = String(p.loanId ?? p.loan_id ?? "").slice(0, 80);
    const customerId = String(p.customerId ?? p.customer_id ?? "").slice(0, 80);
    if (!id || !loanId || !customerId || !validLoanIds.has(loanId) || !validCustomerIds.has(customerId)) continue;

    const amount = Math.max(0, asNum(p.amount ?? p.amountPaid, 0));
    const date = parseTimestampMs(p.date ?? p.paymentDate, now);
    const rawPType = String(p.paymentType ?? p.payment_type ?? (p.type === "DUE" ? "DUE" : "REGULAR")).toUpperCase();
    const paymentType = rawPType === "DUE" || rawPType === "RENEWAL_CLOSURE" ? rawPType : "REGULAR";
    const paymentMode = normalizeMode(p.paymentMode ?? p.payment_mode ?? (p.type === "PHONE" ? "PHONE" : "CASH"));
    const type = paymentType === "DUE" ? "DUE" : paymentMode;

    paymentRows.push([
      id,
      targetOwnerId,
      loanId,
      customerId,
      amount,
      date,
      Math.max(0, Math.trunc(asNum(p.weekNumber ?? p.week_number, 0))),
      paymentType,
      paymentMode,
      type,
      String(p.notes ?? "").slice(0, 500),
      p.nestedUserId ?? p.nested_user_id ? String(p.nestedUserId ?? p.nested_user_id) : null,
      Boolean(p.autoDue ?? p.auto_due ?? p.isAutoDue),
      parseTimestampMs(p.createdAt ?? p.created_at, date),
    ]);
  }

  for (let i = 0; i < paymentRows.length; i += 500) {
    const chunk = paymentRows.slice(i, i + 500);
    const cols = 14;
    const placeholders = chunk
      .map((_, rIdx) => `(${Array.from({ length: cols }, (__, cIdx) => `$${rIdx * cols + cIdx + 1}`).join(",")})`)
      .join(",");

    await client.query(
      `INSERT INTO payments (
        id, owner_id, loan_id, customer_id, amount, date, week_number,
        payment_type, payment_mode, type, notes, nested_user_id, auto_due, created_at
      ) VALUES ${placeholders}
      ON CONFLICT (id) DO UPDATE SET
        amount=EXCLUDED.amount, date=EXCLUDED.date, week_number=EXCLUDED.week_number,
        payment_type=EXCLUDED.payment_type, payment_mode=EXCLUDED.payment_mode,
        type=EXCLUDED.type, notes=EXCLUDED.notes, auto_due=EXCLUDED.auto_due
      WHERE payments.owner_id = EXCLUDED.owner_id`,
      chunk.flat()
    );
    counts.payments += chunk.length;
  }

  // 5. Expenses (batched)
  const expenseRows: Array<unknown[]> = [];
  for (const e of data.expenses ?? []) {
    if (!belongsToOwner(e, sourceOwnerUid)) continue;
    const id = String(e.id ?? "").slice(0, 80);
    const amount = asNum(e.amount, 0);
    if (!id || amount <= 0) continue;
    const date = parseTimestampMs(e.date, now);
    expenseRows.push([
      id,
      targetOwnerId,
      amount,
      date,
      String(e.description ?? "Expense").slice(0, 500) || "Expense",
      normalizeMode(e.mode ?? e.payment_mode ?? e.paymentMode),
      parseTimestampMs(e.createdAt ?? e.created_at, date),
    ]);
  }
  for (let i = 0; i < expenseRows.length; i += 300) {
    const chunk = expenseRows.slice(i, i + 300);
    const cols = 7;
    const placeholders = chunk
      .map((_, rIdx) => `(${Array.from({ length: cols }, (__, cIdx) => `$${rIdx * cols + cIdx + 1}`).join(",")})`)
      .join(",");
    await client.query(
      `INSERT INTO expenses (id, owner_id, amount, date, description, mode, created_at)
       VALUES ${placeholders}
       ON CONFLICT (id) DO UPDATE SET amount=EXCLUDED.amount, date=EXCLUDED.date, description=EXCLUDED.description, mode=EXCLUDED.mode
       WHERE expenses.owner_id = EXCLUDED.owner_id`,
      chunk.flat()
    );
    counts.expenses += chunk.length;
  }

  // 6. Investments
  for (const inv of data.investments ?? []) {
    if (!belongsToOwner(inv, sourceOwnerUid)) continue;
    const id = String(inv.id ?? "").slice(0, 80);
    const amount = asNum(inv.amount, 0);
    if (!id || amount <= 0) continue;
    const date = parseTimestampMs(inv.date, now);
    await client.query(
      `INSERT INTO investments (id, owner_id, amount, date, investor_name, mode, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO UPDATE SET amount=EXCLUDED.amount, date=EXCLUDED.date, investor_name=EXCLUDED.investor_name, mode=EXCLUDED.mode
       WHERE investments.owner_id = EXCLUDED.owner_id`,
      [
        id,
        targetOwnerId,
        amount,
        date,
        String(inv.investorName ?? inv.investor_name ?? "").slice(0, 160),
        normalizeMode(inv.mode ?? inv.payment_mode ?? inv.paymentMode),
        parseTimestampMs(inv.createdAt ?? inv.created_at, date),
      ]
    );
    counts.investments += 1;
  }

  // 7. Balancing Funds
  for (const bf of data.balancingFunds ?? []) {
    if (!belongsToOwner(bf, sourceOwnerUid)) continue;
    const rawId = String(bf.id ?? "").slice(0, 160);
    if (!rawId) continue;
    const dateKey = bf.dateKey ?? bf.date_key ?? bf.dateStr ?? null;
    const isNested = Boolean(bf.isNested ?? bf.is_nested ?? bf.isNestedBF);
    const nestedUid = bf.nestedUserId ?? bf.nested_user_id ?? bf.nestedUid ?? null;
    const normalizedId = isNested
      ? `${targetOwnerId}_nested_${String(nestedUid ?? "unknown")}_${dateKey ?? "default"}`
      : dateKey
        ? `${targetOwnerId}_${String(dateKey)}`
        : `${targetOwnerId}_default`;

    await client.query(
      `INSERT INTO balancing_funds (id, owner_id, nested_user_id, date_key, amount, is_nested, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO UPDATE SET amount=EXCLUDED.amount, updated_at=EXCLUDED.updated_at
       WHERE balancing_funds.owner_id = EXCLUDED.owner_id`,
      [
        normalizedId,
        targetOwnerId,
        nestedUid ? String(nestedUid) : null,
        dateKey ? String(dateKey).slice(0, 16) : null,
        Math.max(0, asNum(bf.amount, 0)),
        isNested,
        parseTimestampMs(bf.updatedAt ?? bf.updated_at, now),
      ]
    );
    counts.balancingFunds += 1;
  }

  // 8. Blocked Identities
  for (const blk of data.blockedIdentities ?? []) {
    if (!belongsToOwner(blk, sourceOwnerUid)) continue;
    const digits = String(blk.aadhaar ?? blk.aadhaarNumber ?? blk.identityNumber ?? blk.id ?? "").replace(/\D/g, "");
    if (!/^\d{12}$/.test(digits)) continue;
    await client.query(
      `INSERT INTO blocked_identities (owner_id, aadhaar, reason, blocked_by, blocked_at)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (owner_id, aadhaar) DO NOTHING`,
      [
        targetOwnerId,
        digits,
        String(blk.reason ?? "").slice(0, 500),
        targetOwnerId,
        parseTimestampMs(blk.blockedAt ?? blk.blocked_at, now),
      ]
    );
    counts.blockedIdentities += 1;
  }

  // 9. Investment Plans
  for (const pl of data.investmentPlans ?? []) {
    if (!belongsToOwner(pl, sourceOwnerUid)) continue;
    const id = String(pl.id ?? "").slice(0, 80);
    if (!id) continue;
    const wStart = parseTimestampMs(pl.withdrawalStart ?? pl.withdrawal_start, now);
    const wAmt = Math.max(1, asNum(pl.monthlyWithdrawal ?? pl.monthly_withdrawal, 1));
    await client.query(
      `INSERT INTO investment_plans (
        id, owner_id, name, current_balance, monthly_contribution, annual_return_percent,
        withdrawal_start, monthly_withdrawal, end_date, minimum_balance, notes, status, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      ON CONFLICT (id) DO UPDATE SET
        name=EXCLUDED.name, current_balance=EXCLUDED.current_balance,
        monthly_contribution=EXCLUDED.monthly_contribution, annual_return_percent=EXCLUDED.annual_return_percent,
        withdrawal_start=EXCLUDED.withdrawal_start, monthly_withdrawal=EXCLUDED.monthly_withdrawal,
        end_date=EXCLUDED.end_date, minimum_balance=EXCLUDED.minimum_balance,
        notes=EXCLUDED.notes, status=EXCLUDED.status, updated_at=EXCLUDED.updated_at
      WHERE investment_plans.owner_id = EXCLUDED.owner_id`,
      [
        id,
        targetOwnerId,
        String(pl.name ?? "Plan").slice(0, 120) || "Plan",
        Math.max(0, asNum(pl.currentBalance ?? pl.current_balance, 0)),
        Math.max(0, asNum(pl.monthlyContribution ?? pl.monthly_contribution, 0)),
        Math.max(-99, Math.min(100, asNum(pl.annualReturnPercent ?? pl.annual_return_percent, 0))),
        wStart,
        wAmt,
        pl.endDate ?? pl.end_date ? parseTimestampMs(pl.endDate ?? pl.end_date, wStart) : null,
        Math.max(0, asNum(pl.minimumBalance ?? pl.minimum_balance, 0)),
        String(pl.notes ?? "").slice(0, 1000),
        pl.status === "paused" ? "paused" : "active",
        parseTimestampMs(pl.updatedAt ?? pl.updated_at, now),
      ]
    );
    counts.investmentPlans += 1;
  }

  // 10. Cashflow Reserve (from cashflowSettings or _all.users__privateFinance)
  const csList = [
    ...(data.cashflowSettings ?? []),
    ...(data._all?.users__privateFinance ?? []),
  ].filter((cs) => belongsToOwner(cs, sourceOwnerUid));
  const cs = csList[0];
  if (cs) {
    await client.query(
      `INSERT INTO cashflow_settings (owner_id, minimum_cash_reserve, updated_at)
       VALUES ($1,$2,$3)
       ON CONFLICT (owner_id) DO UPDATE SET minimum_cash_reserve=EXCLUDED.minimum_cash_reserve, updated_at=EXCLUDED.updated_at`,
      [
        targetOwnerId,
        Math.max(0, asNum(cs.minimumCashReserve ?? cs.minimum_cash_reserve, 0)),
        parseTimestampMs(cs.updatedAt ?? cs.updated_at, now),
      ]
    );
  }

  // 11. Owner private wallet openings & notes
  const ownerProf = (data.profiles ?? []).find(
    (p) =>
      (!sourceOwnerUid || p.id === sourceOwnerUid || p.userId === sourceOwnerUid) &&
      p.role !== "nested"
  );
  if (ownerProf) {
    const cashOpen = Math.max(0, asNum(ownerProf.cashOpeningBalance ?? ownerProf.cash_opening_balance, 0));
    const phoneOpen = Math.max(
      0,
      asNum(ownerProf.phonepeOpeningBalance ?? ownerProf.phonePeOpeningBalance ?? ownerProf.phonepe_opening_balance, 0)
    );
    const openDate =
      ownerProf.walletOpeningDate ?? ownerProf.wallet_opening_date
        ? parseTimestampMs(ownerProf.walletOpeningDate ?? ownerProf.wallet_opening_date, now)
        : null;
    const notes = String(ownerProf.accountNotes ?? ownerProf.account_notes ?? "").slice(0, 20_000);
    if (cashOpen > 0 || phoneOpen > 0 || openDate !== null || notes.length > 0) {
      await client.query(
        `UPDATE profiles
         SET cash_opening_balance = COALESCE(NULLIF($1, 0), cash_opening_balance),
             phonepe_opening_balance = COALESCE(NULLIF($2, 0), phonepe_opening_balance),
             wallet_opening_date = COALESCE($3, wallet_opening_date),
             account_notes = CASE WHEN $4 <> '' THEN $4 ELSE account_notes END,
             updated_at = $5
         WHERE id = $6`,
        [cashOpen, phoneOpen, openDate, notes, now, targetOwnerId]
      );
    }
  }

  // 12. Nested accounts + temp customers + staging rows + staging expenses
  const validNestedIds = new Set<string>();
  const existingNested = await client.query(`SELECT id FROM nested_accounts WHERE owner_id = $1`, [targetOwnerId]);
  for (const r of existingNested.rows) validNestedIds.add(String(r.id));

  for (const na of data.nestedAccounts ?? []) {
    if (!belongsToOwner(na, sourceOwnerUid)) continue;
    const id = String(na.id ?? na.nestedUserId ?? na.nestedUid ?? "").trim();
    const email = String(na.nestedEmail ?? na.nestedUserEmail ?? na.email ?? "").trim().toLowerCase();
    if (!id || !email) continue;
    const label = String(na.label ?? "Vacation Cover").slice(0, 120) || "Vacation Cover";
    const active = na.active !== false;
    const createdAt = parseTimestampMs(na.createdAt, now);
    const openingFund = Math.max(0, asNum(na.balancingFund ?? na.openingFund, 0));

    const existingProf = await client.query(`SELECT id FROM profiles WHERE id = $1 OR LOWER(email) = $2 LIMIT 1`, [
      id,
      email,
    ]);
    if (existingProf.rows.length === 0) {
      const tempPwHash = crypto.randomBytes(32).toString("hex");
      await client.query(
        `INSERT INTO profiles (
          id, email, password_hash, email_verified, role, parent_owner_id, active, display_name,
          account_notes, cash_opening_balance, phonepe_opening_balance, wallet_opening_date,
          created_at, updated_at
        ) VALUES ($1,$2,$3,TRUE,'nested',$4,$5,$6,'',0,0,NULL,$7,$7)`,
        [id, email, tempPwHash, targetOwnerId, active, label, createdAt]
      );
    }
    const profRow = await client.query(`SELECT id FROM profiles WHERE id = $1`, [id]);
    if (profRow.rows.length > 0) {
      await client.query(
        `INSERT INTO nested_accounts (id, owner_id, email, label, opening_fund, active, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (id) DO UPDATE SET label=EXCLUDED.label, opening_fund=EXCLUDED.opening_fund, active=EXCLUDED.active
         WHERE nested_accounts.owner_id = EXCLUDED.owner_id`,
        [id, targetOwnerId, email, label, openingFund, active, createdAt]
      );
      validNestedIds.add(id);
      counts.nestedAccounts += 1;
    }
  }

  for (const tc of data.nestedCustomers ?? []) {
    if (!belongsToOwner(tc, sourceOwnerUid)) continue;
    const id = String(tc.id ?? "").slice(0, 120);
    const nestedId = String(tc.nestedUserId ?? tc.nestedUid ?? "");
    if (!id || !nestedId || !validNestedIds.has(nestedId)) continue;
    const principal = Math.max(1, asNum(tc.principal, 1));
    await client.query(
      `INSERT INTO nested_temp_customers (
        id, numerical_id, name, phone, alt_phone, aadhaar, co_borrower_name, co_borrower_id,
        location_desc, latitude, longitude, village_id, owner_id, nested_user_id, created_at,
        active, temporary, principal, processing_fee_charged, processing_fee_amount, disbursement_mode
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,TRUE,$17,$18,$19,$20)
      ON CONFLICT (id) DO NOTHING`,
      [
        id,
        Math.max(0, Math.trunc(asNum(tc.numericalId, 0))),
        String(tc.name ?? "Temp").slice(0, 160),
        String(tc.phone ?? "").slice(0, 24),
        String(tc.altPhone ?? "").slice(0, 24),
        String(tc.aadhaar ?? tc.aadhar ?? "").slice(0, 20),
        String(tc.coName ?? tc.coBorrowerName ?? "").slice(0, 160),
        tc.coId !== null && tc.coId !== undefined ? asNum(tc.coId, 0) : null,
        String(tc.locationDesc ?? "").slice(0, 300),
        typeof tc.latitude === "number" ? tc.latitude : null,
        typeof tc.longitude === "number" ? tc.longitude : null,
        String(tc.villageId ?? "").slice(0, 80),
        targetOwnerId,
        nestedId,
        parseTimestampMs(tc.createdAt, now),
        tc.isActive !== false,
        principal,
        tc.processingFeeCharged !== false,
        Math.max(0, asNum(tc.processingFeeAmount, 0)),
        normalizeMode(tc.disbursementMode),
      ]
    );
    counts.nestedTempCustomers += 1;
  }

  const stgRows: Array<unknown[]> = [];
  for (const st of data.nestedTransactions ?? []) {
    if (!belongsToOwner(st, sourceOwnerUid)) continue;
    const id = String(st.id ?? "").slice(0, 120);
    const nestedId = String(st.nestedUid ?? st.nestedUserId ?? "");
    if (!id || !nestedId || !validNestedIds.has(nestedId)) continue;
    stgRows.push([
      id,
      targetOwnerId,
      nestedId,
      String(st.customerId ?? "").slice(0, 120),
      String(st.customerName ?? "").slice(0, 160),
      Math.max(0, asNum(st.amount, 0)),
      parseTimestampMs(st.date, now),
      String(st.type ?? "payment").slice(0, 64),
      String(st.notes ?? "").slice(0, 1000),
      Boolean(st.exported),
      st.processingFeeCharged === undefined ? null : Boolean(st.processingFeeCharged),
      st.processingFeeAmount !== undefined ? asNum(st.processingFeeAmount, 0) : null,
      parseTimestampMs(st.createdAt, now),
    ]);
  }
  for (let i = 0; i < stgRows.length; i += 300) {
    const chunk = stgRows.slice(i, i + 300);
    const cols = 13;
    const placeholders = chunk
      .map((_, rIdx) => `(${Array.from({ length: cols }, (__, cIdx) => `$${rIdx * cols + cIdx + 1}`).join(",")})`)
      .join(",");
    await client.query(
      `INSERT INTO nested_staging_transactions (
        id, owner_id, nested_user_id, customer_id, customer_name, amount, date, type, notes,
        exported, processing_fee_charged, processing_fee_amount, created_at
      ) VALUES ${placeholders}
      ON CONFLICT (id) DO NOTHING`,
      chunk.flat()
    );
    counts.nestedStagingTransactions += chunk.length;
  }

  for (const ne of data.nestedExpenses ?? []) {
    if (!belongsToOwner(ne, sourceOwnerUid)) continue;
    const id = String(ne.id ?? "").slice(0, 120);
    const nestedId = String(ne.nestedUid ?? ne.nestedUserId ?? "");
    const amount = asNum(ne.amount, 0);
    if (!id || !nestedId || !validNestedIds.has(nestedId) || amount <= 0) continue;
    await client.query(
      `INSERT INTO nested_staging_expenses (id, owner_id, nested_user_id, amount, date, note, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO NOTHING`,
      [
        id,
        targetOwnerId,
        nestedId,
        amount,
        parseTimestampMs(ne.date, now),
        String(ne.note ?? "").slice(0, 1000),
        parseTimestampMs(ne.createdAt, now),
      ]
    );
    counts.nestedStagingExpenses += 1;
  }

  return counts;
}
