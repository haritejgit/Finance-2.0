import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAccountStatement,
  calculateCreditScore,
  calculateLoanTotals,
  calculateProcessingFeeAndNet,
  calculateStandardProcessingFee,
  calculateWeeklyTarget,
  computeCashFlowRadar,
  computeReconciledLoanState,
  computeWallets,
  findMissingAutoDues,
  isRealCollection,
  parseStrictDmy,
  parseStrictYmd,
  projectInvestmentPlan,
  startOfIstPersonalCycle,
  startOfLocalMondayWeek,
  validateIndianPhone,
  validateOptionalAadhaar,
} from "../index.ts";

test("Scenario 1 & 2: New loan math, fee on/off, weekly target", () => {
  const totals = calculateLoanTotals(10000);
  assert.equal(totals.interest, 2000);
  assert.equal(totals.totalPayable, 12000);

  const feeOn = calculateProcessingFeeAndNet({ principal: 10000, processingFeeCharged: true });
  assert.equal(feeOn.fee, 200);
  assert.equal(feeOn.netDisbursement, 9800);

  const feeOff = calculateProcessingFeeAndNet({ principal: 10000, processingFeeCharged: false });
  assert.equal(feeOff.fee, 0);
  assert.equal(feeOff.netDisbursement, 10000);

  assert.equal(calculateStandardProcessingFee(5600), 100);
  assert.equal(calculateStandardProcessingFee(999), 0);

  // Weekly target is round(principal/10), NOT totalPayable/10
  assert.equal(calculateWeeklyTarget(10000, 12000), 1000);
  assert.equal(calculateWeeklyTarget(10000, 450), 450);
  assert.equal(calculateWeeklyTarget(5, 6), 1);
  assert.equal(calculateWeeklyTarget(10000, 0), 0);
});

test("Scenario 3: Legacy loan with missing fee flag applies standard fee", () => {
  const legacy = calculateProcessingFeeAndNet({
    principal: 10000,
    processingFeeCharged: null,
  });
  assert.equal(legacy.fee, 200);
  assert.equal(legacy.netDisbursement, 9800);
  assert.equal(legacy.feeApplied, true);
});

test("Scenario 4 & 5: Collections, dues, and reconciliation", () => {
  const due = {
    id: "due_l1_w1",
    ownerId: "u1",
    loanId: "l1",
    customerId: "c1",
    amount: 0,
    date: Date.now(),
    weekNumber: 1,
    paymentType: "DUE" as const,
    paymentMode: "CASH" as const,
    type: "DUE" as const,
    notes: "",
    nestedUserId: null,
    autoDue: false,
    createdAt: Date.now(),
  };
  assert.equal(isRealCollection(due), false);
  // Legacy anomaly: DUE with amount > 0 counts as real collection
  assert.equal(isRealCollection({ ...due, amount: 500 }), true);

  const p1 = { ...due, id: "p1", amount: 1000, paymentType: "REGULAR" as const, type: "CASH" as const };
  const s1 = computeReconciledLoanState({ totalPayable: 12000, status: "ACTIVE", balance: 12000 }, [p1, due]);
  assert.equal(s1.balance, 11000);
  assert.equal(s1.status, "ACTIVE");

  const p2 = { ...due, id: "p2", amount: 11000, paymentType: "REGULAR" as const, type: "PHONE" as const, paymentMode: "PHONE" as const };
  const s2 = computeReconciledLoanState({ totalPayable: 12000, status: "ACTIVE", balance: 11000 }, [p1, due, p2]);
  assert.equal(s2.balance, 0);
  assert.equal(s2.status, "CLOSED");

  // Overpayment cannot make balance negative
  const p3 = { ...due, id: "p3", amount: 500, paymentType: "REGULAR" as const, type: "CASH" as const };
  const s3 = computeReconciledLoanState({ totalPayable: 12000, status: "ACTIVE", balance: 1000 }, [p1, p2, p3]);
  assert.equal(s3.balance, 0);
  assert.equal(s3.status, "CLOSED");
});

test("Scenario 6: Auto-due after grace week in IST", () => {
  const start = Date.UTC(2026, 0, 5, 4, 0, 0); // Mon 5 Jan 2026 09:30 IST
  const loan = {
    id: "loan1",
    ownerId: "u1",
    customerId: "c1",
    principal: 10000,
    interest: 2000,
    totalPayable: 12000,
    balance: 12000,
    startDate: start,
    status: "ACTIVE" as const,
    disbursementMode: "CASH" as const,
    processingFeeCharged: true,
    processingFeeAmount: 200,
    createdAt: start,
  };
  const customer = { id: "c1", active: true, cycleStartDay: 1, createdAt: start }; // Monday

  // 20 days later (Mon 26 Jan 2026 10:00 IST):
  // Grace week: Jan 5..11
  // Post-grace cycle 1: Jan 12..18 (completed!)
  // Post-grace cycle 2: Jan 19..25 (completed!)
  // Ongoing cycle 3: Jan 26..Feb 1
  const now = Date.UTC(2026, 0, 26, 4, 30, 0);
  const missing = findMissingAutoDues(customer, loan, [], now);
  assert.equal(missing.length, 2);
  assert.equal(missing[0].id, "due_loan1_w1");
  assert.equal(missing[1].id, "due_loan1_w2");

  // Adding a real payment in cycle 1 prevents due for week 1
  const cycle1Start = startOfIstPersonalCycle(start + 7 * 86400000, 1);
  const paid = {
    id: "p1",
    ownerId: "u1",
    loanId: "loan1",
    customerId: "c1",
    amount: 1000,
    date: cycle1Start + 86400000,
    weekNumber: 2,
    paymentType: "REGULAR" as const,
    paymentMode: "CASH" as const,
    type: "CASH" as const,
    notes: "",
    nestedUserId: null,
    autoDue: false,
    createdAt: cycle1Start,
  };
  const missingAfter = findMissingAutoDues(customer, loan, [paid], now);
  assert.equal(missingAfter.length, 1);
  assert.equal(missingAfter[0].id, "due_loan1_w2");
});

test("Scenario 11: Wallets respect opening date, modes, net disbursement, and ignore dues", () => {
  const june1 = new Date(2026, 5, 1, 0, 0, 0, 0).getTime();
  const may25 = new Date(2026, 4, 25, 12, 0, 0, 0).getTime();
  const june2 = new Date(2026, 5, 2, 12, 0, 0, 0).getTime();

  const summary = computeWallets({
    cashOpeningBalance: 5000,
    phonepeOpeningBalance: 1000,
    walletOpeningDate: june1,
    loans: [
      {
        id: "old",
        ownerId: "u1",
        customerId: "c1",
        principal: 10000,
        interest: 2000,
        totalPayable: 12000,
        balance: 12000,
        startDate: may25,
        status: "ACTIVE",
        disbursementMode: "CASH",
        processingFeeCharged: true,
        processingFeeAmount: 200,
        createdAt: may25,
      },
      {
        id: "new",
        ownerId: "u1",
        customerId: "c2",
        principal: 10000,
        interest: 2000,
        totalPayable: 12000,
        balance: 12000,
        startDate: june2,
        status: "ACTIVE",
        disbursementMode: "CASH",
        processingFeeCharged: null, // legacy => standard fee 200 => net 9800
        processingFeeAmount: null,
        createdAt: june2,
      },
    ],
    payments: [
      {
        id: "p1",
        ownerId: "u1",
        loanId: "new",
        customerId: "c2",
        amount: 2000,
        date: june2,
        weekNumber: 1,
        paymentType: "REGULAR",
        paymentMode: "CASH",
        type: "CASH",
        notes: "",
        nestedUserId: null,
        autoDue: false,
        createdAt: june2,
      },
      {
        id: "d1",
        ownerId: "u1",
        loanId: "new",
        customerId: "c2",
        amount: 0,
        date: june2,
        weekNumber: 1,
        paymentType: "DUE",
        paymentMode: "CASH",
        type: "DUE",
        notes: "",
        nestedUserId: null,
        autoDue: false,
        createdAt: june2,
      },
    ],
    expenses: [
      { id: "e1", ownerId: "u1", amount: 500, date: june2, description: "Fuel", mode: "PHONE", createdAt: june2 },
    ],
    investments: [
      { id: "i1", ownerId: "u1", amount: 3000, date: june2, investorName: "Owner", mode: "CASH", createdAt: june2 },
    ],
  });

  // Cash: 5000 + 2000 + 3000 - 9800 = 200
  assert.equal(summary.cash.current, 200);
  // Phone: 1000 - 500 = 500
  assert.equal(summary.phone.current, 500);
  assert.equal(summary.totalAvailable, 700);
});

test("Credit score baseline & clean behavior", () => {
  const active = {
    id: "l1",
    ownerId: "u1",
    customerId: "c1",
    principal: 10000,
    interest: 2000,
    totalPayable: 12000,
    balance: 12000,
    startDate: Date.now(),
    status: "ACTIVE" as const,
    disbursementMode: "CASH" as const,
    processingFeeCharged: true,
    processingFeeAmount: 200,
    createdAt: Date.now(),
  };
  const emptyActive = calculateCreditScore(active, []);
  assert.equal(emptyActive.score, 680);

  const emptyClosed = calculateCreditScore(null, []);
  assert.equal(emptyClosed.score, 750);
});

test("Validation & strict date parsing", () => {
  assert.equal(validateIndianPhone("").ok, false);
  assert.equal(validateIndianPhone("5123456789").ok, false);
  assert.equal(validateIndianPhone("9876543210").ok, true);
  assert.equal(validateOptionalAadhaar("").ok, true);
  assert.equal(validateOptionalAadhaar("12345").ok, false);
  assert.equal(validateOptionalAadhaar("123456789012").ok, true);

  assert.equal(parseStrictYmd("2025-02-30"), null);
  assert.notEqual(parseStrictYmd("2026-06-15"), null);
  assert.equal(parseStrictDmy("31/02/2026"), null);
  assert.notEqual(parseStrictDmy("15/06/2026"), null);

  // Sunday belongs to previous Monday
  const sun = new Date(2026, 5, 14, 15, 0, 0, 0).getTime(); // Sun 14 Jun 2026
  const monStart = new Date(startOfLocalMondayWeek(sun));
  assert.equal(monStart.getDay(), 1);
  assert.equal(monStart.getDate(), 8);
});

test("Scenario 12: Account statement subtotals & totals", () => {
  const now = new Date(2026, 5, 10, 12, 0, 0, 0).getTime();
  const stmt = buildAccountStatement({
    startMs: new Date(2026, 5, 1, 0, 0, 0, 0).getTime(),
    endMs: new Date(2026, 5, 30, 23, 59, 59, 999).getTime(),
    balancingFund: 1000,
    accountEmail: "owner@example.com",
    periodLabel: "Jun 2026",
    villages: [{ id: "v1", ownerId: "u1", name: "Rampur", dayOfWeek: "Monday", shift: "Morning", routeHistory: [], createdAt: now }],
    customers: [{
      id: "c1", ownerId: "u1", villageId: "v1", numericalId: 1, name: "A", phone: "9876543210",
      altPhone: "", aadhaar: "", locationDesc: "", latitude: null, longitude: null,
      idDocSubmitted: true, photoSubmitted: true, chequeRequired: false, chequeSubmitted: false,
      coBorrowerName: "", coBorrowerId: null, active: true, isBlockedTombstone: false,
      createdAt: now, cycleStartDay: 1, villageHistory: [], moveMeta: null,
      customRecommendedAmount: null, renewalRevision: 0,
    }],
    loans: [{
      id: "l1", ownerId: "u1", customerId: "c1", principal: 100, interest: 20, totalPayable: 120,
      balance: 120, startDate: now, status: "ACTIVE", disbursementMode: "CASH",
      processingFeeCharged: false, processingFeeAmount: 0, createdAt: now,
    }],
    payments: [{
      id: "p1", ownerId: "u1", loanId: "l1", customerId: "c1", amount: 200, date: now,
      weekNumber: 1, paymentType: "REGULAR", paymentMode: "CASH", type: "CASH", notes: "",
      nestedUserId: null, autoDue: false, createdAt: now,
    }],
    expenses: [{ id: "e1", ownerId: "u1", amount: 50, date: now, description: "Fuel Expense", mode: "CASH", createdAt: now }],
    investments: [{ id: "i1", ownerId: "u1", amount: 500, date: now, investorName: "Owner", mode: "CASH", createdAt: now }],
  });

  assert.equal(stmt.subtotalAfterInvestments, 1500);
  assert.equal(stmt.subtotalAfterOps, 1600);
  assert.equal(stmt.finalTotal, 1550);
  assert.equal(stmt.expenses[0].label, "Fuel");
});

test("Scenario 13 & 14: Cash-flow radar & investment plan shortfall", () => {
  const now = new Date(2026, 5, 10, 12, 0, 0, 0).getTime();
  const prevWeek = now - 8 * 86400000;
  const radar = computeCashFlowRadar({
    currentCash: 2000,
    minimumReserve: 3000,
    nowMs: now,
    plans: [],
    customers: [
      {
        id: "c1", ownerId: "u1", villageId: "v1", numericalId: 1, name: "Paid/Pending", phone: "9876543210",
        altPhone: "", aadhaar: "", locationDesc: "", latitude: null, longitude: null,
        idDocSubmitted: true, photoSubmitted: true, chequeRequired: false, chequeSubmitted: false,
        coBorrowerName: "", coBorrowerId: null, active: true, isBlockedTombstone: false,
        createdAt: prevWeek, cycleStartDay: 1, villageHistory: [], moveMeta: null,
        customRecommendedAmount: null, renewalRevision: 0,
      },
      {
        id: "c2", ownerId: "u1", villageId: "v1", numericalId: 2, name: "Overdue", phone: "9876543211",
        altPhone: "", aadhaar: "", locationDesc: "", latitude: null, longitude: null,
        idDocSubmitted: true, photoSubmitted: true, chequeRequired: false, chequeSubmitted: false,
        coBorrowerName: "", coBorrowerId: null, active: true, isBlockedTombstone: false,
        createdAt: prevWeek, cycleStartDay: 1, villageHistory: [], moveMeta: null,
        customRecommendedAmount: null, renewalRevision: 0,
      },
    ],
    loans: [
      {
        id: "l1", ownerId: "u1", customerId: "c1", principal: 5000, interest: 1000, totalPayable: 6000,
        balance: 5000, startDate: prevWeek, status: "ACTIVE", disbursementMode: "CASH",
        processingFeeCharged: true, processingFeeAmount: 100, createdAt: prevWeek,
      },
      {
        id: "l2", ownerId: "u1", customerId: "c2", principal: 5000, interest: 1000, totalPayable: 6000,
        balance: 5000, startDate: prevWeek, status: "ACTIVE", disbursementMode: "CASH",
        processingFeeCharged: true, processingFeeAmount: 100, createdAt: prevWeek,
      },
    ],
    payments: [
      {
        id: "p1", ownerId: "u1", loanId: "l1", customerId: "c1", amount: 500, date: now - 86400000,
        weekNumber: 1, paymentType: "REGULAR", paymentMode: "CASH", type: "CASH", notes: "",
        nestedUserId: null, autoDue: false, createdAt: now - 86400000,
      },
    ],
  });

  // 1 on-time, 1 overdue => 50%, weekly pace 1000, receivables 10000 => 7-day expected = 500
  assert.equal(radar.onTimePercent, 50);
  assert.equal(radar.horizons[0].expectedCollections, 500);
  assert.equal(radar.currentCash, 2000); // receivables NOT added to cash
  assert.equal(radar.horizons[0].shortfall, 500);

  // Plan shortfall on first withdrawal
  const plan = projectInvestmentPlan(
    {
      id: "pl1",
      name: "Test",
      currentBalance: 1000,
      monthlyContribution: 0,
      annualReturnPercent: 0,
      withdrawalStart: now,
      monthlyWithdrawal: 600,
      endDate: null,
      minimumBalance: 500,
      notes: "",
      status: "active",
    },
    now
  );
  assert.equal(plan.successfulWithdrawals, 0);
  assert.equal(plan.sustainable, false);
  assert.notEqual(plan.firstShortfallDate, null);
});
