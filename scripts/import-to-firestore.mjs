import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";

const PROJECT_ID = "kfinance-v2";
const OWNER_UID = "pVysC9oDOfeE26aGETPMkstYhX22";
const OWNER_EMAIL = "haritejareddy996@gmail.com";
const EXPORT_PATH = path.resolve(process.cwd(), "firebase-export-finance-for-ios.json");

function getGcloudAccessToken() {
  return execSync("gcloud auth print-access-token", { encoding: "utf8" }).trim();
}

function encodeFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (typeof val === "string") return { stringValue: val };
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.map((item) => encodeFirestoreValue(item)),
      },
    };
  }
  if (typeof val === "object") {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        fields[k] = encodeFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { nullValue: null };
}

function encodeFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = encodeFirestoreValue(v);
    }
  }
  return fields;
}

function parseTs(val, fallback) {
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
    const sec = val._seconds ?? val.seconds;
    if (typeof sec === "number" && Number.isFinite(sec)) return Math.round(sec * 1000);
  }
  return fallback;
}

function normMode(val) {
  return val === "PHONE" ? "PHONE" : "CASH";
}

function calcFee(principal) {
  return Math.floor(Math.max(0, principal) / 1000) * 20;
}

async function ensureAuthUser({ uid, email, displayName }, token) {
  const headers = {
    Authorization: `Bearer ${token}`,
    "x-goog-user-project": PROJECT_ID,
    "Content-Type": "application/json",
  };
  const lookupRes = await fetch(
    `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:lookup`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ localId: [uid] }),
    }
  );
  if (lookupRes.ok) {
    const data = await lookupRes.json();
    if (Array.isArray(data.users) && data.users.length > 0) {
      return "exists-uid";
    }
  }

  const createRes = await fetch(
    `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        localId: uid,
        email,
        displayName,
        emailVerified: true,
      }),
    }
  );
  if (!createRes.ok) {
    const errText = await createRes.text();
    if (errText.includes("EMAIL_EXISTS") || errText.includes("DUPLICATE_LOCAL_ID")) {
      return "exists-email";
    }
    throw new Error(`Create Auth user failed (${createRes.status}): ${errText.slice(0, 300)}`);
  }
  return "created";
}

async function getCollectionCount(col, token) {
  const res = await fetch(
    `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents:runAggregationQuery`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "x-goog-user-project": PROJECT_ID,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        structuredAggregationQuery: {
          aggregations: [{ alias: "cnt", count: {} }],
          structuredQuery: { from: [{ collectionId: col }] },
        },
      }),
    }
  );
  if (!res.ok) return 0;
  const data = await res.json();
  return Number(data[0]?.result?.aggregateFields?.cnt?.integerValue ?? 0);
}

async function listCollectionDocIds(col, token) {
  const ids = new Set();
  let pageToken = "";
  do {
    const url = new URL(
      `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/${col}`
    );
    url.searchParams.set("pageSize", "1000");
    url.searchParams.set("mask.fieldPaths", "__name__");
    if (pageToken) url.searchParams.set("pageToken", pageToken);

    const res = await fetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${token}`,
        "x-goog-user-project": PROJECT_ID,
      },
    });
    if (!res.ok) {
      throw new Error(`Failed listing ${col} (${res.status})`);
    }
    const data = await res.json();
    for (const d of data.documents ?? []) {
      const id = String(d.name ?? "").split("/").pop();
      if (id) ids.add(id);
    }
    pageToken = data.nextPageToken || "";
  } while (pageToken);
  return ids;
}

async function commitOps(ops) {
  let token = getGcloudAccessToken();
  const CHUNK = 150;
  let committed = 0;

  for (let i = 0; i < ops.length; i += CHUNK) {
    const slice = ops.slice(i, i + CHUNK);
    const writes = slice.map((op) => ({
      update: {
        name: `projects/${PROJECT_ID}/databases/(default)/documents/${op.col}/${op.id}`,
        fields: encodeFields(op.data),
      },
    }));

    const sendBatch = async (bearer) =>
      fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents:commit`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearer}`,
          "x-goog-user-project": PROJECT_ID,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ writes }),
      });

    let res = await sendBatch(token);
    if (res.status === 401) {
      token = getGcloudAccessToken();
      res = await sendBatch(token);
    }
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Firestore batch commit failed (${res.status}): ${errText.slice(0, 400)}`);
    }

    committed += slice.length;
    if (committed % 1500 === 0 || committed === ops.length) {
      console.log(`  ...committed ${committed}/${ops.length} docs`);
    }
  }
  return committed;
}

async function main() {
  if (!fs.existsSync(EXPORT_PATH)) {
    throw new Error(`Export file not found: ${EXPORT_PATH}`);
  }
  const resumeMode = process.argv.includes("--resume");
  const raw = JSON.parse(fs.readFileSync(EXPORT_PATH, "utf8"));
  const root = raw.__collections__ ?? raw;
  const now = Date.now();
  const token = getGcloudAccessToken();

  console.log("1. Ensuring Firebase Auth accounts exist in", PROJECT_ID);
  const ownerStatus = await ensureAuthUser(
    {
      uid: OWNER_UID,
      email: OWNER_EMAIL,
      displayName: "Karthikeya Finance",
    },
    token
  );
  console.log(`  Owner (${OWNER_EMAIL} / ${OWNER_UID}): ${ownerStatus}`);

  const nestedAccountsRaw = Array.isArray(root.nestedAccounts) ? root.nestedAccounts : [];
  for (const acc of nestedAccountsRaw) {
    const nUid = String(acc.nestedUid ?? acc.nestedUserId ?? acc.id ?? "").trim();
    const nEmail = String(acc.nestedEmail ?? acc.nestedUserEmail ?? "").trim().toLowerCase();
    const nLabel = String(acc.label ?? "Collector").trim() || "Collector";
    if (nUid && nEmail) {
      const st = await ensureAuthUser({ uid: nUid, email: nEmail, displayName: nLabel }, token);
      console.log(`  Nested (${nEmail} / ${nUid}): ${st}`);
    }
  }

  console.log("2. Transforming legacy collections into kfinance-v2 schema...");
  const ops = [];

  // Owner profile
  const profilesRaw = Array.isArray(root.profiles) ? root.profiles : [];
  const ownerProfRaw = profilesRaw.find((p) => p.id === OWNER_UID) ?? {};
  ops.push({
    col: "profiles",
    id: OWNER_UID,
    data: {
      id: OWNER_UID,
      email: OWNER_EMAIL,
      role: "owner",
      parentOwnerId: null,
      active: true,
      displayName: "Karthikeya Finance",
      accountNotes: String(ownerProfRaw.accountNotes ?? "").slice(0, 20000),
      cashOpeningBalance: Math.max(0, Number(ownerProfRaw.cashOpeningBalance ?? 0) || 0),
      phonepeOpeningBalance: Math.max(
        0,
        Number(ownerProfRaw.phonePeOpeningBalance ?? ownerProfRaw.phonepeOpeningBalance ?? 0) || 0
      ),
      walletOpeningDate: ownerProfRaw.walletOpeningDate ? parseTs(ownerProfRaw.walletOpeningDate, now) : null,
      createdAt: parseTs(ownerProfRaw.createdAt, now),
      updatedAt: now,
    },
  });

  // Nested profiles & nestedAccounts
  for (const acc of nestedAccountsRaw) {
    const nUid = String(acc.nestedUid ?? acc.nestedUserId ?? acc.id ?? "").trim();
    const nEmail = String(acc.nestedEmail ?? acc.nestedUserEmail ?? "").trim().toLowerCase();
    const nLabel = String(acc.label ?? "Vacation Cover").trim() || "Vacation Cover";
    if (!nUid || !nEmail) continue;
    const profRaw = profilesRaw.find((p) => p.id === nUid) ?? {};
    const active = acc.active !== undefined ? Boolean(acc.active) : profRaw.active !== false;
    const createdAt = parseTs(acc.createdAt ?? profRaw.createdAt, now);

    ops.push({
      col: "profiles",
      id: nUid,
      data: {
        id: nUid,
        email: nEmail,
        role: "nested",
        parentOwnerId: OWNER_UID,
        active,
        displayName: nLabel.slice(0, 160),
        createdAt,
        updatedAt: now,
      },
    });
    ops.push({
      col: "nestedAccounts",
      id: nUid,
      data: {
        id: nUid,
        ownerId: OWNER_UID,
        email: nEmail,
        label: nLabel.slice(0, 120),
        openingFund: Math.max(0, Number(acc.balancingFund ?? acc.openingFund ?? 0) || 0),
        active,
        createdAt,
        updatedAt: now,
      },
    });
  }

  // Villages
  const villagesRaw = Array.isArray(root.villages) ? root.villages : [];
  for (const v of villagesRaw) {
    const id = String(v.id ?? "").trim();
    const name = String(v.name ?? "").trim();
    if (!id || !name) continue;
    const routeHistory = Array.isArray(v.routeHistory)
      ? v.routeHistory.slice(0, 100).map((h) => ({
          dayOfWeek: String(h.dayOfWeek ?? v.dayOfWeek ?? "Monday"),
          shift: h.shift === "Evening" ? "Evening" : "Morning",
          from: parseTs(h.from ?? h.fromDate, 0),
          to:
            h.to !== undefined && h.to !== null
              ? parseTs(h.to, null)
              : h.toDate !== undefined && h.toDate !== null
                ? parseTs(h.toDate, null)
                : null,
        }))
      : [];
    ops.push({
      col: "villages",
      id,
      data: {
        id,
        ownerId: OWNER_UID,
        name: name.slice(0, 120),
        dayOfWeek: String(v.dayOfWeek ?? "Monday").slice(0, 20),
        shift: v.shift === "Evening" ? "Evening" : "Morning",
        routeHistory,
        createdAt: parseTs(v.createdAt, now),
        updatedAt: now,
      },
    });
  }

  // Customers
  const customersRaw = Array.isArray(root.customers) ? root.customers : [];
  for (const c of customersRaw) {
    const id = String(c.id ?? "").trim();
    const villageId = String(c.villageId ?? "").trim();
    const name = String(c.name ?? "").trim();
    if (!id || !villageId || !name) continue;
    const lat = typeof c.latitude === "number" && Number.isFinite(c.latitude) ? c.latitude : null;
    const lng = typeof c.longitude === "number" && Number.isFinite(c.longitude) ? c.longitude : null;
    const hasCoords = lat !== null && lng !== null && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
    const aadhaar = String(c.aadhaar ?? c.aadhar ?? "").replace(/\D/g, "").slice(0, 12);
    const active = c.active !== undefined ? Boolean(c.active) : c.isActive !== false;
    const villageHistory = Array.isArray(c.villageHistory)
      ? c.villageHistory.slice(0, 100).map((h) => ({
          villageId: String(h.villageId ?? ""),
          villageName: String(h.villageName ?? ""),
          fromIsoWeek: String(h.fromIsoWeek ?? h.fromWeek ?? ""),
          toIsoWeek: h.toIsoWeek ?? h.toWeek ?? null,
          bookNumber:
            typeof h.bookNumber === "number"
              ? h.bookNumber
              : typeof h.numericalId === "number"
                ? h.numericalId
                : null,
        }))
      : [];

    ops.push({
      col: "customers",
      id,
      data: {
        id,
        ownerId: OWNER_UID,
        villageId,
        numericalId:
          typeof c.numericalId === "number" && Number.isInteger(c.numericalId) && c.numericalId >= 0
            ? c.numericalId
            : null,
        name: name.slice(0, 160),
        phone: String(c.phone ?? "").slice(0, 24),
        altPhone: String(c.altPhone ?? c.alternativePhone ?? "").slice(0, 24),
        aadhaar,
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
        cycleStartDay:
          typeof c.cycleStartDay === "number" && c.cycleStartDay >= 0 && c.cycleStartDay <= 6
            ? Math.trunc(c.cycleStartDay)
            : 0,
        villageHistory,
        moveMeta: c.moveMeta && typeof c.moveMeta === "object" ? c.moveMeta : null,
        customRecommendedAmount:
          typeof c.customRecommendedAmount === "number" && c.customRecommendedAmount > 0
            ? Math.round(c.customRecommendedAmount)
            : null,
        renewalRevision:
          typeof c.renewalRevision === "number" && c.renewalRevision >= 0 ? Math.trunc(c.renewalRevision) : 0,
      },
    });
  }

  // Loans
  const loansRaw = Array.isArray(root.loans) ? root.loans : [];
  for (const l of loansRaw) {
    const id = String(l.id ?? "").trim();
    const customerId = String(l.customerId ?? "").trim();
    const principal = Number(l.principal ?? l.principalAmount ?? 0);
    if (!id || !customerId || !Number.isFinite(principal) || principal <= 0) continue;
    const interest = Number.isFinite(Number(l.interest ?? l.interestAmount))
      ? Math.max(0, Number(l.interest ?? l.interestAmount))
      : principal * 0.2;
    const totalPayable = Number.isFinite(Number(l.totalPayable))
      ? Math.max(0, Number(l.totalPayable))
      : principal * 1.2;
    const rawBal = l.balance ?? l.balanceAmount;
    const balance = Math.max(0, Number.isFinite(Number(rawBal)) ? Number(rawBal) : totalPayable);
    const status = l.status === "CLOSED" || l.status === "RENEWED" ? l.status : "ACTIVE";
    const mode = normMode(l.disbursementMode ?? l.disbursement_mode ?? l.paymentMode);

    ops.push({
      col: "loans",
      id,
      data: {
        id,
        ownerId: OWNER_UID,
        customerId,
        principal,
        interest,
        totalPayable,
        balance,
        startDate: parseTs(l.startDate ?? l.createdAt, now),
        status,
        disbursementMode: mode,
        paymentMode: mode,
        processingFeeCharged:
          l.processingFeeCharged === undefined || l.processingFeeCharged === null
            ? null
            : Boolean(l.processingFeeCharged),
        processingFeeAmount:
          l.processingFeeAmount === undefined || l.processingFeeAmount === null
            ? null
            : Math.max(0, Number(l.processingFeeAmount)),
        createdAt: parseTs(l.createdAt ?? l.startDate, now),
        updatedAt: now,
      },
    });
  }

  // Payments
  const paymentsRaw = Array.isArray(root.payments) ? root.payments : [];
  for (const p of paymentsRaw) {
    const id = String(p.id ?? "").trim();
    const loanId = String(p.loanId ?? "").trim();
    const customerId = String(p.customerId ?? "").trim();
    if (!id || !loanId || !customerId) continue;
    const amount = Math.max(0, Number(p.amount ?? p.amountPaid ?? 0) || 0);
    const paymentType =
      p.paymentType === "DUE" || p.type === "DUE"
        ? "DUE"
        : p.paymentType === "RENEWAL_CLOSURE"
          ? "RENEWAL_CLOSURE"
          : "REGULAR";
    const paymentMode = normMode(p.paymentMode ?? p.type);
    const type = paymentType === "DUE" ? "DUE" : paymentMode;
    const date = parseTs(p.date ?? p.paymentDate ?? p.createdAt, now);

    ops.push({
      col: "payments",
      id,
      data: {
        id,
        ownerId: OWNER_UID,
        loanId,
        customerId,
        amount,
        date,
        weekNumber: Math.max(0, Math.trunc(Number(p.weekNumber ?? 0) || 0)),
        paymentType,
        paymentMode,
        type,
        notes: String(p.notes ?? "").slice(0, 500),
        nestedUserId: p.nestedUserId ? String(p.nestedUserId) : null,
        autoDue: Boolean(p.autoDue),
        idempotencyKey: null,
        createdAt: parseTs(p.createdAt ?? p.paymentDate, date),
        updatedAt: now,
      },
    });
  }

  // Expenses
  const expensesRaw = Array.isArray(root.expenses) ? root.expenses : [];
  for (const e of expensesRaw) {
    const id = String(e.id ?? "").trim();
    const amount = Number(e.amount ?? 0);
    if (!id || !Number.isFinite(amount) || amount <= 0) continue;
    const date = parseTs(e.date ?? e.createdAt, now);
    ops.push({
      col: "expenses",
      id,
      data: {
        id,
        ownerId: OWNER_UID,
        amount,
        date,
        description: (String(e.description ?? e.note ?? "Expense").trim() || "Expense").slice(0, 500),
        mode: normMode(e.mode ?? e.payment_mode),
        createdAt: parseTs(e.createdAt, date),
        updatedAt: now,
      },
    });
  }

  // Investments
  const investmentsRaw = Array.isArray(root.investments) ? root.investments : [];
  for (const inv of investmentsRaw) {
    const id = String(inv.id ?? "").trim();
    const amount = Number(inv.amount ?? 0);
    if (!id || !Number.isFinite(amount) || amount <= 0) continue;
    const date = parseTs(inv.date ?? inv.createdAt, now);
    ops.push({
      col: "investments",
      id,
      data: {
        id,
        ownerId: OWNER_UID,
        amount,
        date,
        investorName: String(inv.investorName ?? "").slice(0, 160),
        mode: normMode(inv.mode ?? inv.payment_mode),
        createdAt: parseTs(inv.createdAt, date),
        updatedAt: now,
      },
    });
  }

  // Balancing Funds
  const bfRaw = Array.isArray(root.balancingFunds) ? root.balancingFunds : [];
  for (const bf of bfRaw) {
    const rawId = String(bf.id ?? "").trim();
    if (!rawId) continue;
    const id = rawId === OWNER_UID ? `${OWNER_UID}_default` : rawId;
    const dateKey = bf.dateKey ?? bf.dateStr ?? null;
    const isNested = Boolean(bf.isNested ?? bf.isNestedBF);
    const nestedUserId = bf.nestedUserId ?? bf.nestedUid ?? null;
    ops.push({
      col: "balancingFunds",
      id,
      data: {
        id,
        ownerId: OWNER_UID,
        nestedUserId: nestedUserId ? String(nestedUserId) : null,
        dateKey: dateKey ? String(dateKey).slice(0, 16) : null,
        amount: Math.max(0, Number(bf.amount ?? 0) || 0),
        isNested,
        updatedAt: parseTs(bf.updatedAt, now),
      },
    });
  }

  // Blocked Identities
  const blkRaw = Array.isArray(root.blockedIdentities) ? root.blockedIdentities : [];
  for (const blk of blkRaw) {
    const aadhaar = String(blk.aadhaar ?? blk.aadhaarNumber ?? "").replace(/\D/g, "");
    if (!/^\d{12}$/.test(aadhaar)) continue;
    ops.push({
      col: "blockedIdentities",
      id: `${OWNER_UID}_${aadhaar}`,
      data: {
        ownerId: OWNER_UID,
        aadhaar,
        reason: String(blk.reason ?? "").slice(0, 500),
        blockedBy: OWNER_UID,
        blockedAt: parseTs(blk.blockedAt ?? blk.blocked_at, now),
      },
    });
  }

  // Nested temp customers
  const tempCustRaw = Array.isArray(root.nestedCustomers) ? root.nestedCustomers : [];
  for (const tc of tempCustRaw) {
    const id = String(tc.id ?? "").trim();
    const principal = Number(tc.principal ?? 0);
    if (!id || !Number.isFinite(principal) || principal <= 0) continue;
    ops.push({
      col: "nestedTempCustomers",
      id,
      data: {
        id,
        numericalId: Number(tc.numericalId ?? 0) || 0,
        name: String(tc.name ?? "Customer").slice(0, 160),
        phone: String(tc.phone ?? "").slice(0, 24),
        altPhone: String(tc.altPhone ?? "").slice(0, 24),
        aadhaar: String(tc.aadhaar ?? tc.aadhar ?? "").slice(0, 20),
        coBorrowerName: String(tc.coBorrowerName ?? tc.coName ?? "").slice(0, 160),
        coBorrowerId:
          typeof tc.coBorrowerId === "number" ? tc.coBorrowerId : typeof tc.coId === "number" ? tc.coId : null,
        locationDesc: String(tc.locationDesc ?? "").slice(0, 300),
        latitude: typeof tc.latitude === "number" ? tc.latitude : null,
        longitude: typeof tc.longitude === "number" ? tc.longitude : null,
        villageId: String(tc.villageId ?? ""),
        ownerId: OWNER_UID,
        nestedUserId: String(tc.nestedUserId ?? ""),
        createdAt: parseTs(tc.createdAt, now),
        active: tc.isActive !== false,
        temporary: Boolean(tc.isTemp ?? true),
        principal,
        processingFeeCharged: tc.processingFeeCharged !== false,
        processingFeeAmount: Number(tc.processingFeeAmount ?? calcFee(principal)),
        disbursementMode: normMode(tc.disbursementMode),
        realCustomerId: tc.realCustomerId ? String(tc.realCustomerId) : null,
        realLoanId: tc.realLoanId ? String(tc.realLoanId) : null,
      },
    });
  }

  // Nested staging transactions
  const stgRaw = Array.isArray(root.nestedTransactions) ? root.nestedTransactions : [];
  for (const st of stgRaw) {
    const id = String(st.id ?? "").trim();
    const nestedUid = String(st.nestedUid ?? st.nestedUserId ?? "").trim();
    if (!id || !nestedUid) continue;
    const validType = ["payment", "DUE", "RENEWAL_CLOSURE", "RENEWAL_DISBURSEMENT"].includes(st.type)
      ? st.type
      : "payment";
    ops.push({
      col: "nestedStagingTransactions",
      id,
      data: {
        id,
        ownerId: OWNER_UID,
        nestedUserId: nestedUid,
        customerId: String(st.customerId ?? "").slice(0, 120),
        customerName: String(st.customerName ?? "").slice(0, 160),
        amount: Math.max(0, Number(st.amount ?? 0) || 0),
        date: parseTs(st.date ?? st.createdAt, now),
        type: validType,
        notes: String(st.notes ?? "").slice(0, 1000),
        exported: Boolean(st.exported),
        processingFeeCharged: st.processingFeeCharged ?? null,
        processingFeeAmount: st.processingFeeAmount ?? null,
        createdAt: parseTs(st.createdAt ?? st.date, now),
      },
    });
  }

  // Nested expenses
  const nExpRaw = Array.isArray(root.nestedExpenses) ? root.nestedExpenses : [];
  for (const ne of nExpRaw) {
    const id = String(ne.id ?? "").trim();
    const nestedUid = String(ne.nestedUid ?? ne.nestedUserId ?? "").trim();
    const amount = Number(ne.amount ?? 0);
    if (!id || !nestedUid || !Number.isFinite(amount) || amount <= 0) continue;
    ops.push({
      col: "nestedStagingExpenses",
      id,
      data: {
        id,
        ownerId: OWNER_UID,
        nestedUserId: nestedUid,
        amount,
        date: parseTs(ne.date ?? ne.createdAt, now),
        note: String(ne.note ?? "").slice(0, 1000),
        createdAt: parseTs(ne.createdAt ?? ne.date, now),
      },
    });
  }

  let opsToWrite = ops;
  if (resumeMode) {
    console.log("2b. --resume enabled: skipping documents already present in Firestore...");
    const byCol = new Map();
    for (const op of ops) {
      const arr = byCol.get(op.col) || [];
      arr.push(op);
      byCol.set(op.col, arr);
    }
    opsToWrite = [];
    for (const [col, colOps] of byCol.entries()) {
      const existingCount = await getCollectionCount(col, token);
      if (existingCount >= colOps.length) {
        console.log(`  [skip] ${col}: ${existingCount}/${colOps.length} already present`);
        continue;
      }
      if (existingCount === 0) {
        console.log(`  [write] ${col}: 0/${colOps.length} present -> queuing ${colOps.length}`);
        opsToWrite.push(...colOps);
        continue;
      }
      const existingIds = await listCollectionDocIds(col, token);
      const missing = colOps.filter((op) => !existingIds.has(op.id));
      console.log(`  [diff] ${col}: ${existingIds.size}/${colOps.length} present -> queuing ${missing.length}`);
      opsToWrite.push(...missing);
    }
  }

  console.log(`3. Writing ${opsToWrite.length} documents to Firestore in ${PROJECT_ID}...`);
  const summary = {};
  for (const op of opsToWrite) {
    summary[op.col] = (summary[op.col] || 0) + 1;
  }
  console.log("   Counts by collection:", summary);

  if (opsToWrite.length === 0) {
    console.log("4. Done! All documents are already in Firestore.");
    return;
  }

  const total = await commitOps(opsToWrite);
  console.log(`4. Done! Successfully wrote ${total} documents to ${PROJECT_ID}.`);
}

main().catch((err) => {
  console.error("Import failed:", err);
  process.exit(1);
});
