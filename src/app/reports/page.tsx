"use client";

import React, { useMemo, useState } from "react";
import {
  BarChart3,
  CalendarDays,
  CheckSquare,
  Download,
  FileSpreadsheet,
  Sun,
  TrendingUp,
} from "lucide-react";
import { useApp } from "@/components/AppProviders";
import { apiFetch, createIdempotencyKey } from "@/lib/client/api";
import { Badge, Button, Card, Field, inputClass } from "@/components/ui";
import {
  calculateProcessingFeeAndNet,
  calculateWeeklyTarget,
  endOfLocalDay,
  formatBookNumber,
  formatINR,
  formatShortDate,
  getIsoWeekLabel,
  isDuePayment,
  isRealCollection,
  MS_PER_DAY,
  parseStrictYmd,
  selectCurrentLoan,
  startOfLocalDay,
  startOfLocalMondayWeek,
  toDateInputValue,
} from "@/lib/domain";
import { WEEKDAYS, type Loan, type Shift, type Village } from "@/lib/domain/types";

type ReportsTab = "weekly" | "payments" | "day" | "totals" | "bulk";

function getVillageScheduleAtTime(village: Village, ts: number): { dayOfWeek: string; shift: Shift } {
  if (Array.isArray(village.routeHistory) && village.routeHistory.length > 0) {
    const seg = village.routeHistory.find((s) => {
      const to = s.to === null || s.to === undefined ? Number.MAX_SAFE_INTEGER : s.to;
      return ts >= s.from && ts < to;
    });
    if (seg) return { dayOfWeek: seg.dayOfWeek, shift: seg.shift };
  }
  return { dayOfWeek: village.dayOfWeek, shift: village.shift };
}

function getCollectionDatesForVillage(village: Village, reportEnd: number): number[] {
  const dayMap: Record<string, number> = {
    Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6,
  };
  const segments =
    Array.isArray(village.routeHistory) && village.routeHistory.length > 0
      ? [...village.routeHistory].sort((a, b) => a.from - b.from)
      : [{ dayOfWeek: village.dayOfWeek, shift: village.shift, from: new Date(2026, 3, 1).getTime(), to: null }];

  const candidates: Array<{ date: number; segIdx: number }> = [];
  segments.forEach((seg, segIdx) => {
    const from = seg.from > 0 ? seg.from : new Date(2026, 3, 1).getTime();
    const to = seg.to === null || seg.to === undefined ? Number.MAX_SAFE_INTEGER : seg.to;
    let currMonday = startOfLocalMondayWeek(from);

    while (currMonday < to && currMonday <= reportEnd) {
      const targetDay = dayMap[seg.dayOfWeek];
      if (targetDay !== undefined) {
        const offset = targetDay === 0 ? 6 : targetDay - 1;
        const targetDate = currMonday + offset * MS_PER_DAY;
        if (targetDate >= from && targetDate < to && targetDate <= reportEnd) {
          candidates.push({ date: targetDate, segIdx });
        }
      }
      currMonday += 7 * MS_PER_DAY;
    }
  });

  const weeksMap = new Map<number, typeof candidates>();
  for (const c of candidates) {
    const mon = startOfLocalMondayWeek(c.date);
    const list = weeksMap.get(mon) ?? [];
    list.push(c);
    weeksMap.set(mon, list);
  }

  const dates: number[] = [];
  for (const mon of [...weeksMap.keys()].sort((a, b) => a - b)) {
    const list = weeksMap.get(mon)!;
    list.sort((a, b) => b.segIdx - a.segIdx);
    dates.push(list[0].date);
  }
  return dates;
}

function formatDmyDash(ts: number): string {
  const d = new Date(ts);
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  return `${day}-${month}-${d.getFullYear()}`;
}

function formatFilenameDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getDate()}-${d.getMonth() + 1}-${String(d.getFullYear()).slice(-2)}`;
}

export default function ReportsPage() {
  const { workspace, t, refreshWorkspace, toast } = useApp();
  const [tab, setTab] = useState<ReportsTab>("weekly");

  // Date range for Weekly & Payment Reports
  const [fromDate, setFromDate] = useState(() => toDateInputValue(Date.now() - 7 * MS_PER_DAY));
  const [toDate, setToDate] = useState(() => toDateInputValue(Date.now()));
  const [villageFilter, setVillageFilter] = useState<string>("all");
  const [exporting, setExporting] = useState(false);

  // Day Report
  const [dayDate, setDayDate] = useState(() => toDateInputValue(Date.now()));
  const [dayShift, setDayShift] = useState<Shift>("Morning");

  // Totals Report
  const [totalsFrom, setTotalsFrom] = useState(() => toDateInputValue(Date.now() - 7 * MS_PER_DAY));
  const [totalsTo, setTotalsTo] = useState(() => toDateInputValue(Date.now()));

  // Bulk Entry
  const [bulkVillageId, setBulkVillageId] = useState<string>("");
  const [bulkDate, setBulkDate] = useState(() => toDateInputValue(Date.now()));
  const [bulkDraft, setBulkDraft] = useState<Record<string, { action: "NONE" | "CASH" | "PHONE" | "DUE"; amount: string }>>({});
  const [savingBulk, setSavingBulk] = useState(false);

  const paymentReport = useMemo(() => {
    if (!workspace) return null;
    const f = parseStrictYmd(fromDate);
    const to = parseStrictYmd(toDate);
    if (!f || !to || f.startMs > to.endMs) return null;

    const customersById = new Map(workspace.customers.map((c) => [c.id, c]));
    const villagesById = new Map(workspace.villages.map((v) => [v.id, v]));

    const rawPayments = workspace.payments
      .filter((p) => {
        if (p.date < f.startMs || p.date > to.endMs) return false;
        const cust = customersById.get(p.customerId);
        if (!cust) return false;
        if (villageFilter !== "all" && cust.villageId !== villageFilter) return false;
        return true;
      })
      .sort((a, b) => b.date - a.date);

    // Group same-day payments per customer (CASH+PHONE split support)
    const groupedMap = new Map<string, {
      date: number;
      customerId: string;
      customerName: string;
      bookNumber: string;
      villageName: string;
      amount: number;
      mode: string;
      paymentType: string;
    }>();

    for (const p of rawPayments) {
      const cust = customersById.get(p.customerId);
      const vil = cust ? villagesById.get(cust.villageId) : undefined;
      const dayKey = `${p.customerId}_${startOfLocalDay(p.date)}`;
      const existing = groupedMap.get(dayKey);
      const modeLabel = isDuePayment(p) ? "DUE" : p.paymentMode;
      if (existing && !isDuePayment(p) && existing.mode !== "DUE") {
        existing.amount += p.amount;
        if (existing.mode !== modeLabel) existing.mode = "CASH+PHONE";
      } else if (!existing) {
        groupedMap.set(dayKey, {
          date: p.date,
          customerId: p.customerId,
          customerName: cust?.name ?? "",
          bookNumber: formatBookNumber(cust?.numericalId, p.customerId),
          villageName: vil?.name ?? "",
          amount: p.amount,
          mode: modeLabel,
          paymentType: p.paymentType,
        });
      }
    }

    const real = rawPayments.filter((p) => isRealCollection(p));
    const summary = {
      totalAmount: real.reduce((s, p) => s + p.amount, 0),
      totalCount: rawPayments.length,
      cashCount: real.filter((p) => p.paymentMode !== "PHONE" && p.type !== "PHONE").length,
      cashAmount: real.filter((p) => p.paymentMode !== "PHONE" && p.type !== "PHONE").reduce((s, p) => s + p.amount, 0),
      phoneCount: real.filter((p) => p.paymentMode === "PHONE" || p.type === "PHONE").length,
      phoneAmount: real.filter((p) => p.paymentMode === "PHONE" || p.type === "PHONE").reduce((s, p) => s + p.amount, 0),
      dueCount: rawPayments.filter((p) => isDuePayment(p)).length,
      renewalCount: real.filter((p) => p.paymentType === "RENEWAL_CLOSURE").length,
      renewalAmount: real.filter((p) => p.paymentType === "RENEWAL_CLOSURE").reduce((s, p) => s + p.amount, 0),
      regularCount: real.filter((p) => p.paymentType !== "RENEWAL_CLOSURE").length,
      regularAmount: real.filter((p) => p.paymentType !== "RENEWAL_CLOSURE").reduce((s, p) => s + p.amount, 0),
    };

    return {
      rawPayments,
      groupedRows: [...groupedMap.values()].sort((a, b) => b.date - a.date),
      summary,
      rangeStartMs: f.startMs,
      rangeEndMs: to.endMs,
    };
  }, [workspace, fromDate, toDate, villageFilter]);

  const dayReportData = useMemo(() => {
    if (!workspace) return null;
    const parsed = parseStrictYmd(dayDate);
    if (!parsed) return null;
    const dayName = new Date(parsed.startMs).toLocaleDateString("en-US", { weekday: "long" });
    const villagesById = new Map(workspace.villages.map((v) => [v.id, v]));
    const customersById = new Map(workspace.customers.map((c) => [c.id, c]));

    const dayPayments = workspace.payments.filter((p) => {
      if (p.date < parsed.startMs || p.date > parsed.endMs) return false;
      if (!isRealCollection(p)) return false;
      const cust = customersById.get(p.customerId);
      const vil = cust ? villagesById.get(cust.villageId) : undefined;
      if (!vil) return false;
      const sched = getVillageScheduleAtTime(vil, parsed.startMs);
      return sched.dayOfWeek === dayName && sched.shift === dayShift;
    });

    const cashCollection = dayPayments
      .filter((p) => p.paymentMode !== "PHONE" && p.type !== "PHONE")
      .reduce((s, p) => s + p.amount, 0);
    const phoneCollection = dayPayments
      .filter((p) => p.paymentMode === "PHONE" || p.type === "PHONE")
      .reduce((s, p) => s + p.amount, 0);

    const dayLoans = workspace.loans.filter((l) => {
      if (l.startDate < parsed.startMs || l.startDate > parsed.endMs) return false;
      const cust = customersById.get(l.customerId);
      const vil = cust ? villagesById.get(cust.villageId) : undefined;
      if (!vil) return false;
      const sched = getVillageScheduleAtTime(vil, parsed.startMs);
      return sched.dayOfWeek === dayName && sched.shift === dayShift;
    });

    const totalDistributed = dayLoans.reduce((s, l) => s + calculateProcessingFeeAndNet(l).netDisbursement, 0);

    return {
      dayName,
      cashCollection,
      phoneCollection,
      totalCollection: cashCollection + phoneCollection,
      totalDistributed,
      paymentCount: dayPayments.length,
    };
  }, [workspace, dayDate, dayShift]);

  const totalsReportData = useMemo(() => {
    if (!workspace) return null;
    const f = parseStrictYmd(totalsFrom);
    const to = parseStrictYmd(totalsTo);
    if (!f || !to || f.startMs > to.endMs) return null;

    const villagesById = new Map(workspace.villages.map((v) => [v.id, v]));
    const customersById = new Map(workspace.customers.map((c) => [c.id, c]));
    const orderedDays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
    const shifts: Shift[] = ["Morning", "Evening"];

    let grandCollected = 0;
    let grandDistributed = 0;
    const rows: Array<{ day: string; shift: string; collected: number; distributed: number }> = [];

    for (const dayName of orderedDays) {
      for (const shiftName of shifts) {
        const collected = workspace.payments
          .filter((p) => {
            if (p.date < f.startMs || p.date > to.endMs || !isRealCollection(p)) return false;
            const cust = customersById.get(p.customerId);
            const vil = cust ? villagesById.get(cust.villageId) : undefined;
            if (!vil) return false;
            const sched = getVillageScheduleAtTime(vil, p.date);
            return sched.dayOfWeek === dayName && sched.shift === shiftName;
          })
          .reduce((s, p) => s + p.amount, 0);

        const distributed = workspace.loans
          .filter((l) => {
            if (l.startDate < f.startMs || l.startDate > to.endMs) return false;
            const cust = customersById.get(l.customerId);
            const vil = cust ? villagesById.get(cust.villageId) : undefined;
            if (!vil) return false;
            const sched = getVillageScheduleAtTime(vil, l.startDate);
            return sched.dayOfWeek === dayName && sched.shift === shiftName;
          })
          .reduce((s, l) => s + calculateProcessingFeeAndNet(l).netDisbursement, 0);

        grandCollected += collected;
        grandDistributed += distributed;
        rows.push({ day: dayName, shift: shiftName, collected, distributed });
      }
    }

    rows.push({ day: "Total", shift: "", collected: grandCollected, distributed: grandDistributed });
    return rows;
  }, [workspace, totalsFrom, totalsTo]);

  const bulkCustomers = useMemo(() => {
    if (!workspace || !bulkVillageId) return [];
    const loansByCust = new Map<string, Loan[]>();
    for (const l of workspace.loans) {
      const list = loansByCust.get(l.customerId) ?? [];
      list.push(l);
      loansByCust.set(l.customerId, list);
    }
    return workspace.customers
      .filter((c) => c.villageId === bulkVillageId && c.active && !c.isBlockedTombstone)
      .map((c) => {
        const loan = selectCurrentLoan((loansByCust.get(c.id) ?? []).filter((l) => l.status === "ACTIVE"));
        return { customer: c, loan };
      })
      .filter((r): r is { customer: typeof r.customer; loan: Loan } => Boolean(r.loan && r.loan.balance > 0));
  }, [workspace, bulkVillageId]);

  if (!workspace) return null;

  /**
   * Styled Weekly Collection Tracker (.xlsx) matching original finance-app-ios layout:
   * - Separate sheet per "{Day} {Shift}"
   * - Blue Village banner rows, sorted by book number
   * - Stacked disbursement/closure/paid cells + red Due cells + TOTAL COLLECTED / TOTAL DISBURSED
   */
  async function exportStyledWeeklyExcel() {
    if (!workspace || exporting) return;
    const f = parseStrictYmd(fromDate);
    const to = parseStrictYmd(toDate);
    if (!f || !to || f.startMs > to.endMs) {
      toast("Select a valid From and To date range.", "error");
      return;
    }

    setExporting(true);
    try {
      const { default: writeXlsxFile } = await import("write-excel-file/browser");
      type ExcelCell = import("write-excel-file/browser").CellObject;
      type ExcelRow = import("write-excel-file/browser").Row;
      type ExcelSheet = import("write-excel-file/browser").Sheet<Blob>;
      type ExcelStyle = {
        fontWeight?: "bold";
        fontSize?: number;
        textColor?: string;
        backgroundColor?: string;
        borderColor?: string;
        borderStyle?: "thin";
        height?: number;
      };

      const reportStart = f.startMs;
      const reportEnd = to.endMs;

      const makeCell = (
        raw: string | number,
        extra: ExcelStyle = {}
      ): ExcelCell => {
        if (typeof raw === "number") {
          return {
            value: raw,
            type: Number,
            align: "center",
            alignVertical: "center",
            ...extra,
          };
        }
        return {
          value: raw,
          type: String,
          align: "center",
          alignVertical: "center",
          wrap: true,
          ...extra,
        };
      };

      const headerProps: ExcelStyle = {
        fontWeight: "bold",
        textColor: "#000000",
        backgroundColor: "#C0C0C0",
        borderColor: "#000000",
        borderStyle: "thin",
        height: 24,
      };
      const dueProps: ExcelStyle = {
        fontWeight: "bold",
        textColor: "#FFFFFF",
        backgroundColor: "#FF0000",
      };
      const movedProps: ExcelStyle = { fontWeight: "bold", textColor: "#FF8C00" };
      const closedProps: ExcelStyle = { fontWeight: "bold", textColor: "#7F7F7F" };
      const orangeProps: ExcelStyle = { fontWeight: "bold", textColor: "#C55A11" };
      const redTextProps: ExcelStyle = { fontWeight: "bold", textColor: "#FF0000" };

      const orderedDays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
      const orderedShifts: Shift[] = ["Morning", "Evening"];
      const sheets: ExcelSheet[] = [];

      for (const dayName of orderedDays) {
        for (const shiftName of orderedShifts) {
          const shiftVillages = workspace.villages.filter((v) => {
            if (villageFilter !== "all" && v.id !== villageFilter) return false;
            const sched = getVillageScheduleAtTime(v, reportEnd);
            return sched.dayOfWeek === dayName && sched.shift === shiftName;
          });
          if (shiftVillages.length === 0) continue;

          const shiftCustomers = workspace.customers.filter((c) => {
            if (c.isBlockedTombstone) return false;
            if (c.villageHistory && c.villageHistory.length > 0) {
              return c.villageHistory.some((h) => shiftVillages.some((v) => v.id === h.villageId));
            }
            return (
              shiftVillages.some((v) => v.id === c.villageId) ||
              (c.moveMeta?.previousVillageId && shiftVillages.some((v) => v.id === c.moveMeta?.previousVillageId))
            );
          });
          if (shiftCustomers.length === 0) continue;

          const mondayWeeks: number[] = [];
          let currMonday = startOfLocalMondayWeek(reportStart);
          while (currMonday <= reportEnd) {
            mondayWeeks.push(currMonday);
            currMonday += 7 * MS_PER_DAY;
          }

          const refVillage = shiftVillages[0];
          const allRefDates = getCollectionDatesForVillage(refVillage, reportEnd);
          const dayMap: Record<string, number> = {
            Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6,
          };
          const weekDates = mondayWeeks.map((mon) => {
            const found = allRefDates.find((d) => d >= mon && d < mon + 7 * MS_PER_DAY);
            if (found !== undefined) return found;
            const targetDay = dayMap[dayName] ?? 1;
            const offset = targetDay === 0 ? 6 : targetDay - 1;
            return mon + offset * MS_PER_DAY;
          });
          if (weekDates.length === 0) continue;

          const weeklyDisbursed = new Array<number>(weekDates.length).fill(0);
          const weeklyCollected = new Array<number>(weekDates.length).fill(0);

          const rows: ExcelRow[] = [
            [makeCell(`${dayName} ${shiftName}`, { fontWeight: "bold", fontSize: 12, textColor: "#000000", height: 24 })],
            [
              makeCell("ID", headerProps),
              makeCell("C/O", headerProps),
              makeCell("Name", headerProps),
              makeCell("Village, Phone Number and Aadhaar", headerProps),
              ...weekDates.map((wd) => makeCell(formatDmyDash(wd), headerProps)),
            ],
          ];

          const sortedVillages = [...shiftVillages].sort((a, b) => a.name.localeCompare(b.name));
          for (const village of sortedVillages) {
            const vCusts = shiftCustomers
              .filter((c) => {
                if (c.villageHistory && c.villageHistory.length > 0) {
                  return c.villageHistory.some((h) => h.villageId === village.id);
                }
                return c.villageId === village.id || c.moveMeta?.previousVillageId === village.id;
              })
              .sort((a, b) => (a.numericalId ?? Number.MAX_SAFE_INTEGER) - (b.numericalId ?? Number.MAX_SAFE_INTEGER));

            if (vCusts.length === 0) continue;
            const villageCollectionDates = getCollectionDatesForVillage(village, reportEnd);

            const bannerRow: ExcelRow = [
              makeCell(`Village: ${village.name}`, {
                fontWeight: "bold",
                fontSize: 11,
                textColor: "#FFFFFF",
                backgroundColor: "#1565C0",
                height: 24,
              }),
            ];
            for (let col = 1; col < 4 + weekDates.length; col++) {
              bannerRow.push(makeCell("", { backgroundColor: "#1565C0", height: 24 }));
            }
            rows.push(bannerRow);

            for (const customer of vCusts) {
              const history = customer.villageHistory ?? [];
              const segments =
                history.length > 0
                  ? history.filter((h) => h.villageId === village.id)
                  : [
                      {
                        villageId: village.id,
                        villageName: village.name,
                        fromIsoWeek: getIsoWeekLabel(customer.createdAt || reportStart),
                        toIsoWeek: customer.villageId === village.id ? null : getIsoWeekLabel(customer.moveMeta?.movedAt || reportEnd),
                        bookNumber: customer.villageId === village.id ? customer.numericalId : customer.moveMeta?.previousBookNumber ?? customer.numericalId,
                      },
                    ];

              const cLoans = workspace.loans.filter((l) => l.customerId === customer.id);
              const cPays = workspace.payments.filter(
                (p) => cLoans.some((l) => l.id === p.loanId) || p.customerId === customer.id
              );

              for (const seg of segments) {
                const detailStr = `${village.name}\n${customer.phone}${customer.altPhone ? `\nAlt: ${customer.altPhone}` : ""}${customer.aadhaar ? `\n${customer.aadhaar}` : ""}`;
                const weekCells: ExcelCell[] = [];

                weekDates.forEach((weekDate, wIdx) => {
                  const startW = startOfLocalDay(mondayWeeks[wIdx]);
                  const endW = endOfLocalDay(mondayWeeks[wIdx] + 6 * MS_PER_DAY);
                  const colWeek = getIsoWeekLabel(weekDate);

                  if (colWeek < seg.fromIsoWeek) {
                    weekCells.push(makeCell(""));
                    return;
                  }
                  if (seg.toIsoWeek && colWeek >= seg.toIsoWeek) {
                    weekCells.push(makeCell("MOVED", movedProps));
                    return;
                  }
                  if (!customer.active) {
                    weekCells.push(makeCell("Closed", closedProps));
                    return;
                  }

                  const onSheetThisWeek = villageCollectionDates.some((d) => d >= startW && d <= endW);
                  if (!onSheetThisWeek) {
                    const wasPreviously = village.routeHistory?.some(
                      (s) => s.dayOfWeek === dayName && s.shift === shiftName && s.from < weekDate
                    );
                    weekCells.push(makeCell(wasPreviously ? "MOVED" : "", wasPreviously ? movedProps : {}));
                    return;
                  }

                  const weekPayments = cPays.filter((p) => p.date >= startW && p.date <= endW);
                  const loansStarting = cLoans.filter((l) => {
                    const sDay = startOfLocalDay(l.startDate);
                    return sDay >= startW && sDay <= endW;
                  });

                  const isFirstMovedWeek = history.indexOf(seg) > 0 && colWeek === seg.fromIsoWeek;
                  const carryNote = isFirstMovedWeek
                    ? `Paid till moved: ₹${Math.trunc(cPays.filter((p) => isRealCollection(p) && p.date < startW).reduce((s, p) => s + p.amount, 0))}`
                    : "";

                  if (loansStarting.length > 0) {
                    let displayedTotal = 0;
                    for (const l of loansStarting) {
                      displayedTotal += l.totalPayable || l.principal * 1.2;
                      weeklyDisbursed[wIdx] += calculateProcessingFeeAndNet(l).netDisbursement;
                    }
                    const newLoanIds = new Set(loansStarting.map((l) => l.id));
                    const oldPaid = weekPayments
                      .filter((p) => isRealCollection(p) && !newLoanIds.has(p.loanId))
                      .reduce((s, p) => s + p.amount, 0);
                    const newPaid = weekPayments
                      .filter((p) => isRealCollection(p) && p.paymentType !== "RENEWAL_CLOSURE" && newLoanIds.has(p.loanId))
                      .reduce((s, p) => s + p.amount, 0);
                    weeklyCollected[wIdx] += oldPaid + newPaid;

                    const lines: string[] = [];
                    if (carryNote) lines.push(carryNote);
                    if (oldPaid > 0) lines.push(String(Math.trunc(oldPaid)));
                    lines.push(String(Math.trunc(displayedTotal)));
                    if (newPaid > 0) lines.push(String(Math.trunc(newPaid)));
                    const cellVal = lines.length === 1 ? Number(lines[0]) || lines[0] : lines.join("\n");
                    weekCells.push(makeCell(cellVal, orangeProps));
                  } else if (weekPayments.length > 0) {
                    const regAmt = weekPayments.filter((p) => isRealCollection(p)).reduce((s, p) => s + p.amount, 0);
                    if (regAmt > 0) {
                      weeklyCollected[wIdx] += regAmt;
                      weekCells.push(makeCell(carryNote ? `${carryNote}\n${regAmt}` : regAmt));
                    } else if (weekPayments.some((p) => isDuePayment(p))) {
                      weekCells.push(makeCell(carryNote ? `${carryNote}\nDue` : "Due", dueProps));
                    } else {
                      weekCells.push(makeCell(carryNote || ""));
                    }
                  } else {
                    const openThen = cLoans.some(
                      (l) =>
                        startOfLocalDay(l.startDate) <= endW &&
                        (l.status === "ACTIVE" || cPays.some((p) => p.loanId === l.id && endOfLocalDay(p.date) >= startW))
                    );
                    weekCells.push(
                      openThen
                        ? makeCell(carryNote ? `${carryNote}\nDue` : "Due", dueProps)
                        : makeCell(carryNote || "")
                    );
                  }
                });

                const rowTexts = [detailStr, ...weekCells.map((c) => (typeof c.value === "string" ? c.value : ""))];
                const maxLines = Math.max(...rowTexts.map((v) => (v ? v.split("\n").length : 1)), 1);
                const rowHeight = Math.max(46, maxLines * 18);

                rows.push([
                  makeCell(seg.bookNumber ?? customer.numericalId ?? "", { height: rowHeight }),
                  makeCell(customer.coBorrowerId ? String(customer.coBorrowerId) : customer.coBorrowerName || "", { height: rowHeight }),
                  makeCell(customer.name, { height: rowHeight }),
                  makeCell(detailStr, { height: rowHeight }),
                  ...weekCells.map((wc) => ({ ...wc, height: rowHeight })),
                ]);
              }
            }
          }

          rows.push([]);
          rows.push([
            makeCell(""),
            makeCell(""),
            makeCell(""),
            makeCell("TOTAL COLLECTED", { ...orangeProps, height: 24 }),
            ...weeklyCollected.map((amt) => makeCell(amt, { ...orangeProps, height: 24 })),
          ]);
          rows.push([
            makeCell(""),
            makeCell(""),
            makeCell(""),
            makeCell("TOTAL DISBURSED", { ...redTextProps, height: 24 }),
            ...weeklyDisbursed.map((amt) => makeCell(amt, { ...redTextProps, height: 24 })),
          ]);

          const sheetName = `${dayName} ${shiftName}`.replace(/[\\/?*[\]:]/g, "").slice(0, 31);
          sheets.push({
            sheet: sheetName,
            data: rows,
            columns: [
              { width: 10 },
              { width: 10 },
              { width: 22 },
              { width: 35 },
              ...weekDates.map(() => ({ width: 15 })),
            ],
          });
        }
      }

      if (sheets.length === 0) {
        sheets.push({
          sheet: "No Data",
          data: [[makeCell("No customer data found for the selected date range.")]],
        });
      }

      await writeXlsxFile(sheets, { fontFamily: "Calibri", fontSize: 11 }).toFile(
        `${formatFilenameDate(reportStart)} to ${formatFilenameDate(reportEnd)}.xlsx`
      );
      toast("Styled Weekly Excel Tracker downloaded.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Excel export failed.", "error");
    } finally {
      setExporting(false);
    }
  }

  async function exportPaymentExcel() {
    if (!paymentReport) return toast("Select valid dates.", "error");
    const { default: writeXlsxFile } = await import("write-excel-file/browser");
    type ExcelCell = import("write-excel-file/browser").CellObject;
    type ExcelSheet = import("write-excel-file/browser").Sheet<Blob>;

    const hdr = (v: string): ExcelCell => ({
      value: v,
      type: String,
      fontWeight: "bold",
      backgroundColor: "#E2E8F0",
    });

    const sheets: ExcelSheet[] = [
      {
        sheet: "Payments",
        data: [
          [hdr("Date"), hdr("Village"), hdr("BookNo"), hdr("Customer"), hdr("Amount"), hdr("Type"), hdr("Mode"), hdr("Customer ID")],
          ...paymentReport.groupedRows.map((p) => [
            { value: formatShortDate(p.date), type: String },
            { value: p.villageName, type: String },
            { value: p.bookNumber, type: String },
            { value: p.customerName, type: String },
            { value: p.amount, type: Number },
            { value: p.paymentType, type: String },
            { value: p.mode, type: String },
            { value: p.customerId, type: String },
          ]),
        ],
        columns: [
          { width: 14 }, { width: 18 }, { width: 10 }, { width: 24 },
          { width: 12 }, { width: 18 }, { width: 12 }, { width: 20 },
        ],
      },
      {
        sheet: "Summary",
        data: [
          [hdr("Metric"), hdr("Value")],
          [{ value: "Total Payments", type: String }, { value: paymentReport.summary.totalCount, type: Number }],
          [{ value: "Total Amount", type: String }, { value: paymentReport.summary.totalAmount, type: Number }],
          [{ value: "Cash Payments", type: String }, { value: paymentReport.summary.cashCount, type: Number }],
          [{ value: "PhonePe Payments", type: String }, { value: paymentReport.summary.phoneCount, type: Number }],
          [{ value: "Due Marks", type: String }, { value: paymentReport.summary.dueCount, type: Number }],
          [{ value: "Report Period", type: String }, { value: `${fromDate} to ${toDate}`, type: String }],
        ],
        columns: [{ width: 22 }, { width: 26 }],
      },
      {
        sheet: "Charts Data",
        data: [
          [hdr("Category"), hdr("Count"), hdr("Amount")],
          [{ value: "Cash", type: String }, { value: paymentReport.summary.cashCount, type: Number }, { value: paymentReport.summary.cashAmount, type: Number }],
          [{ value: "PhonePe", type: String }, { value: paymentReport.summary.phoneCount, type: Number }, { value: paymentReport.summary.phoneAmount, type: Number }],
          [{ value: "Regular", type: String }, { value: paymentReport.summary.regularCount, type: Number }, { value: paymentReport.summary.regularAmount, type: Number }],
          [{ value: "Renewal Closure", type: String }, { value: paymentReport.summary.renewalCount, type: Number }, { value: paymentReport.summary.renewalAmount, type: Number }],
          [{ value: "Due", type: String }, { value: paymentReport.summary.dueCount, type: Number }, { value: 0, type: Number }],
        ],
        columns: [{ width: 18 }, { width: 10 }, { width: 14 }],
      },
    ];

    await writeXlsxFile(sheets).toFile(`payment_report_${fromDate}_to_${toDate}.xlsx`);
    toast("Payment report .xlsx downloaded.", "success");
  }

  async function handleBulkSubmit() {
    const parsed = parseStrictYmd(bulkDate);
    if (!parsed) return toast("Enter a valid date.", "error");
    const items = bulkCustomers
      .map(({ customer, loan }) => {
        const entry = bulkDraft[loan.id];
        if (!entry || entry.action === "NONE") return null;
        return {
          loanId: loan.id,
          customerId: customer.id,
          action: entry.action,
          amount: entry.action === "DUE" ? 0 : Number(entry.amount) || 0,
        };
      })
      .filter(Boolean);
    if (items.length === 0) return toast("Select Cash, PhonePe, or Due for at least one customer.", "error");

    setSavingBulk(true);
    try {
      const res = await apiFetch<{ count: number }>("/api/bulk-collection", {
        method: "POST",
        idempotencyKey: createIdempotencyKey("bulk"),
        body: JSON.stringify({ date: parsed.startMs + 12 * 3600 * 1000, items }),
      });
      setBulkDraft({});
      await refreshWorkspace();
      toast(`Saved ${res.count} bulk entries.`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Bulk save failed.", "error");
    } finally {
      setSavingBulk(false);
    }
  }

  const tabs: Array<{ id: ReportsTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: "weekly", label: "Weekly Excel", icon: FileSpreadsheet },
    { id: "payments", label: "Payments", icon: BarChart3 },
    { id: "day", label: "Day Report", icon: Sun },
    { id: "totals", label: "Totals", icon: TrendingUp },
    { id: "bulk", label: "Bulk Entry", icon: CheckSquare },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">Reports & Excel Printing</h1>
      </div>

      {/* Horizontal scrollable tabs for iPhone 13 */}
      <div className="no-scrollbar flex gap-1.5 overflow-x-auto rounded-2xl bg-[var(--surface-muted)] p-1.5">
        {tabs.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors ${
                tab === item.id ? "bg-[var(--surface)] text-[var(--text)] shadow-xs" : "text-[var(--text-muted)]"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Weekly Excel & Payment Report Shared Range */}
      {(tab === "weekly" || tab === "payments") && (
        <Card className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3">
          <Field label="From date">
            <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className={inputClass} />
          </Field>
          <Field label="To date">
            <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className={inputClass} />
          </Field>
          <Field label="Village (optional)">
            <select value={villageFilter} onChange={(e) => setVillageFilter(e.target.value)} className={inputClass}>
              <option value="all">All villages</option>
              {workspace.villages.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </Field>
        </Card>
      )}

      {tab === "weekly" && (
        <Card className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">Weekly Loan Tracker (Excel Print Format)</h2>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                Generates styled sheets per weekday &amp; shift (`Sunday Morning`, etc.) with blue village headers, color-coded `Due` (red), `Disbursement` (orange), `MOVED`, `Closed`, and `TOTAL COLLECTED` / `TOTAL DISBURSED` rows.
              </p>
            </div>
            <Button variant="cash" disabled={exporting} onClick={exportStyledWeeklyExcel} className="w-full sm:w-auto">
              <Download className="h-4 w-4" />
              {exporting ? "Generating Excel…" : "Download Weekly Tracker (.xlsx)"}
            </Button>
          </div>
        </Card>
      )}

      {tab === "payments" && paymentReport && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Card className="p-3.5">
              <div className="text-xs text-[var(--text-muted)]">Total Collected</div>
              <div className="tabular-nums mt-1 text-lg font-bold text-emerald-600 dark:text-emerald-400">
                {formatINR(paymentReport.summary.totalAmount)}
              </div>
            </Card>
            <Card className="p-3.5">
              <div className="text-xs text-[var(--text-muted)]">Cash ({paymentReport.summary.cashCount})</div>
              <div className="tabular-nums mt-1 text-lg font-bold text-blue-600 dark:text-blue-400">
                {formatINR(paymentReport.summary.cashAmount)}
              </div>
            </Card>
            <Card className="p-3.5">
              <div className="text-xs text-[var(--text-muted)]">PhonePe ({paymentReport.summary.phoneCount})</div>
              <div className="tabular-nums mt-1 text-lg font-bold text-violet-600 dark:text-violet-400">
                {formatINR(paymentReport.summary.phoneAmount)}
              </div>
            </Card>
            <Card className="p-3.5">
              <div className="text-xs text-[var(--text-muted)]">Due marks (₹0)</div>
              <div className="tabular-nums mt-1 text-lg font-bold text-red-600 dark:text-red-400">
                {paymentReport.summary.dueCount}
              </div>
            </Card>
          </div>

          <div className="flex justify-end">
            <Button variant="cash" onClick={exportPaymentExcel} className="w-full sm:w-auto">
              <Download className="h-4 w-4" />
              Export Payments (.xlsx)
            </Button>
          </div>

          <Card className="p-4">
            <h2 className="text-sm font-semibold">Grouped Same-Day Payments ({paymentReport.groupedRows.length})</h2>
            <div className="mt-3 divide-y divide-[var(--border)]">
              {paymentReport.groupedRows.slice(0, 80).map((p, i) => (
                <div key={`${p.customerId}_${p.date}_${i}`} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">
                      <span className="mr-1.5 font-mono text-xs text-[var(--text-muted)]">{p.bookNumber}</span>
                      {p.customerName}
                    </div>
                    <div className="text-xs text-[var(--text-muted)]">{p.villageName} · {formatShortDate(p.date)}</div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="tabular-nums text-sm font-bold">{p.mode === "DUE" ? "₹0" : formatINR(p.amount)}</div>
                    <Badge tone={p.mode === "DUE" ? "due" : p.mode.includes("PHONE") ? "phonepe" : "cash"}>{p.mode}</Badge>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </>
      )}

      {tab === "day" && (
        <Card className="space-y-4 p-4 sm:p-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Select date">
              <input type="date" value={dayDate} onChange={(e) => setDayDate(e.target.value)} className={inputClass} />
            </Field>
            <Field label="Shift">
              <select value={dayShift} onChange={(e) => setDayShift(e.target.value as Shift)} className={inputClass}>
                <option value="Morning">{t("morning")}</option>
                <option value="Evening">{t("evening")}</option>
              </select>
            </Field>
          </div>
          {dayReportData && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <div className="rounded-xl bg-[var(--surface-muted)] p-3.5">
                <div className="text-xs text-[var(--text-muted)]">Cash Collection</div>
                <div className="tabular-nums mt-1 text-lg font-bold text-blue-600 dark:text-blue-400">
                  {formatINR(dayReportData.cashCollection)}
                </div>
              </div>
              <div className="rounded-xl bg-[var(--surface-muted)] p-3.5">
                <div className="text-xs text-[var(--text-muted)]">PhonePe Collection</div>
                <div className="tabular-nums mt-1 text-lg font-bold text-violet-600 dark:text-violet-400">
                  {formatINR(dayReportData.phoneCollection)}
                </div>
              </div>
              <div className="rounded-xl bg-[var(--surface-muted)] p-3.5">
                <div className="text-xs text-[var(--text-muted)]">Total Collected</div>
                <div className="tabular-nums mt-1 text-lg font-bold text-emerald-600 dark:text-emerald-400">
                  {formatINR(dayReportData.totalCollection)}
                </div>
              </div>
              <div className="rounded-xl bg-[var(--surface-muted)] p-3.5">
                <div className="text-xs text-[var(--text-muted)]">Total Distributed</div>
                <div className="tabular-nums mt-1 text-lg font-bold text-red-600 dark:text-red-400">
                  {formatINR(dayReportData.totalDistributed)}
                </div>
              </div>
              <div className="col-span-2 rounded-xl bg-[var(--surface-muted)] p-3.5 sm:col-span-1">
                <div className="text-xs text-[var(--text-muted)]">Payments ({dayReportData.dayName})</div>
                <div className="tabular-nums mt-1 text-lg font-bold">{dayReportData.paymentCount}</div>
              </div>
            </div>
          )}
        </Card>
      )}

      {tab === "totals" && (
        <Card className="space-y-4 p-4 sm:p-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="From date"><input type="date" value={totalsFrom} onChange={(e) => setTotalsFrom(e.target.value)} className={inputClass} /></Field>
            <Field label="To date"><input type="date" value={totalsTo} onChange={(e) => setTotalsTo(e.target.value)} className={inputClass} /></Field>
          </div>
          {totalsReportData && (
            <div className="divide-y divide-[var(--border)]">
              {totalsReportData.map((row, idx) => (
                <div
                  key={`${row.day}_${row.shift}_${idx}`}
                  className={`flex items-center justify-between gap-2 py-2.5 text-sm ${
                    row.day === "Total" ? "rounded-xl bg-blue-50 px-3 font-bold dark:bg-blue-950/30" : ""
                  }`}
                >
                  <span>
                    {row.day} {row.shift ? `(${row.shift === "Morning" ? "Mrg" : "Eve"})` : ""}
                  </span>
                  <div className="flex items-center gap-4 tabular-nums text-xs sm:text-sm">
                    <span className="text-emerald-600 dark:text-emerald-400">+{formatINR(row.collected)}</span>
                    <span className="text-red-600 dark:text-red-400">−{formatINR(row.distributed)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {tab === "bulk" && (
        <Card className="space-y-4 p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Select village">
              <select value={bulkVillageId} onChange={(e) => { setBulkVillageId(e.target.value); setBulkDraft({}); }} className={inputClass}>
                <option value="">Choose a village…</option>
                {workspace.villages.map((v) => <option key={v.id} value={v.id}>{v.name} ({v.dayOfWeek} · {v.shift})</option>)}
              </select>
            </Field>
            <Field label="Collection date">
              <input type="date" value={bulkDate} onChange={(e) => setBulkDate(e.target.value)} className={inputClass} />
            </Field>
          </div>

          {bulkVillageId && bulkCustomers.length === 0 && (
            <p className="py-6 text-center text-sm text-[var(--text-muted)]">No active customers with open loans in this village.</p>
          )}

          {bulkCustomers.length > 0 && (
            <>
              <div className="divide-y divide-[var(--border)]">
                {bulkCustomers.map(({ customer, loan }) => {
                  const weekly = calculateWeeklyTarget(loan.principal, loan.balance);
                  const current = bulkDraft[loan.id] ?? { action: "NONE" as const, amount: String(weekly) };
                  return (
                    <div key={loan.id} className="space-y-2.5 py-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate font-medium">
                            <span className="mr-1.5 font-mono text-xs text-[var(--text-muted)]">
                              {formatBookNumber(customer.numericalId, customer.id)}
                            </span>
                            {customer.name}
                          </div>
                          <div className="text-xs text-[var(--text-muted)]">
                            Bal {formatINR(loan.balance)} · Wk {formatINR(weekly)}
                          </div>
                        </div>
                        {current.action !== "NONE" && current.action !== "DUE" && (
                          <input
                            type="number"
                            inputMode="decimal"
                            min={1}
                            value={current.amount}
                            onChange={(e) =>
                              setBulkDraft((prev) => ({
                                ...prev,
                                [loan.id]: { ...current, amount: e.target.value },
                              }))
                            }
                            className="w-28 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-right tabular-nums"
                          />
                        )}
                      </div>
                      <div className="grid grid-cols-4 gap-1.5">
                        {(["NONE", "CASH", "PHONE", "DUE"] as const).map((act) => (
                          <button
                            key={act}
                            type="button"
                            onClick={() =>
                              setBulkDraft((prev) => ({
                                ...prev,
                                [loan.id]: { action: act, amount: prev[loan.id]?.amount || String(weekly) },
                              }))
                            }
                            className={`min-h-[38px] rounded-lg text-xs font-semibold transition-colors ${
                              current.action === act
                                ? act === "CASH"
                                  ? "bg-blue-600 text-white"
                                  : act === "PHONE"
                                    ? "bg-violet-600 text-white"
                                    : act === "DUE"
                                      ? "bg-red-600 text-white"
                                      : "bg-slate-800 text-white dark:bg-white dark:text-slate-900"
                                : "bg-[var(--surface-muted)] text-[var(--text-muted)]"
                            }`}
                          >
                            {act === "NONE" ? "Skip" : act === "PHONE" ? "PhonePe" : act === "CASH" ? "Cash" : "Due"}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="sticky bottom-20 flex justify-end pt-2 md:static">
                <Button variant="cash" size="lg" disabled={savingBulk} onClick={handleBulkSubmit} className="w-full sm:w-auto">
                  <CalendarDays className="h-4 w-4" />
                  {savingBulk ? t("loading") : "Save bulk batch"}
                </Button>
              </div>
            </>
          )}
        </Card>
      )}
    </div>
  );
}
