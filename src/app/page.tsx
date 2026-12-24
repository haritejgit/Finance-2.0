"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  Banknote,
  ChevronRight,
  MapPin,
  RefreshCw,
  Search,
  Smartphone,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { useApp } from "@/components/AppProviders";
import { customerHref, villageHref } from "@/lib/client/api";
import { LiveSummaryTable } from "@/components/LiveSummaryTable";
import { Badge, Button, Card, Modal } from "@/components/ui";
import {
  formatBookNumber,
  formatINR,
  formatShortDate,
  getGreetingKey,
  getLocalWeekdayName,
  startOfLocalDay,
  startOfLocalMonth,
  startOfLocalPreviousMonth,
} from "@/lib/domain";
import {
  buildDueAlerts,
  calculateProcessingFeeAndNet,
  calculateWeeklyTarget,
  classifyCustomerState,
  isRealCollection,
  selectCurrentLoan,
} from "@/lib/domain/loans";
import { WEEKDAYS, type CustomerDashboardState, type Loan, type Payment, type Shift } from "@/lib/domain/types";

type DashFilter = "all" | "pending" | "overdue" | "paid" | "closed";

export default function DashboardPage() {
  const { workspace, t, refreshWorkspace, workspaceLoading } = useApp();

  const [selectedDay, setSelectedDay] = useState<string>(() => getLocalWeekdayName(Date.now()));
  const [selectedShift, setSelectedShift] = useState<Shift>(() =>
    new Date().getHours() < 15 ? "Morning" : "Evening"
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [filter, setFilter] = useState<DashFilter>("all");
  const [disbModalOpen, setDisbModalOpen] = useState(false);

  // Debounce search ~220ms (PRD §13.1)
  useEffect(() => {
    const id = setTimeout(() => setDebouncedQuery(searchQuery.trim().toLowerCase()), 220);
    return () => clearTimeout(id);
  }, [searchQuery]);

  const derived = useMemo(() => {
    if (!workspace) return null;
    const now = Date.now();
    const todayStart = startOfLocalDay(now);
    const monthStart = startOfLocalMonth(now);
    const prevMonthStart = startOfLocalPreviousMonth(now);

    const villagesById = new Map(workspace.villages.map((v) => [v.id, v]));
    const customersById = new Map(workspace.customers.map((c) => [c.id, c]));
    const realCustomers = workspace.customers.filter((c) => !c.isBlockedTombstone);

    const loansByCustomer = new Map<string, Loan[]>();
    for (const loan of workspace.loans) {
      const list = loansByCustomer.get(loan.customerId) ?? [];
      list.push(loan);
      loansByCustomer.set(loan.customerId, list);
    }

    const paymentsByLoan = new Map<string, Payment[]>();
    for (const p of workspace.payments) {
      const list = paymentsByLoan.get(p.loanId) ?? [];
      list.push(p);
      paymentsByLoan.set(p.loanId, list);
    }

    const realCollections = workspace.payments.filter(
      (p) => isRealCollection(p) && customersById.has(p.customerId) && !customersById.get(p.customerId)?.isBlockedTombstone
    );
    const recentCollections = realCollections.slice(0, 8);
    const recentCustomerIdsToday = new Set<string>(
      recentCollections.filter((p) => p.date >= todayStart).map((p) => p.customerId)
    );
    // Also check all collections today so status stays accurate
    for (const p of realCollections) {
      if (p.date >= todayStart) recentCustomerIdsToday.add(p.customerId);
    }

    const collectedToday = realCollections
      .filter((p) => p.date >= todayStart)
      .reduce((sum, p) => sum + p.amount, 0);

    const collectedThisMonth = realCollections
      .filter((p) => p.date >= monthStart)
      .reduce((sum, p) => sum + p.amount, 0);

    const collectedPrevMonth = realCollections
      .filter((p) => p.date >= prevMonthStart && p.date < monthStart)
      .reduce((sum, p) => sum + p.amount, 0);

    const todaysDisbursements = workspace.loans.filter((l) => l.startDate >= todayStart);
    const distributedToday = todaysDisbursements.reduce((sum, l) => sum + l.principal, 0);
    const distributedThisMonth = workspace.loans
      .filter((l) => l.startDate >= monthStart)
      .reduce((sum, l) => sum + l.principal, 0);

    const customerRows = realCustomers.map((customer) => {
      const loans = loansByCustomer.get(customer.id) ?? [];
      const activeLoan = selectCurrentLoan(loans.filter((l) => l.status === "ACTIVE"));
      const loanPayments = activeLoan ? (paymentsByLoan.get(activeLoan.id) ?? []) : [];
      const cls = classifyCustomerState(customer, activeLoan, loanPayments, recentCustomerIdsToday, now);
      const village = villagesById.get(customer.villageId);
      return {
        customer,
        village,
        activeLoan,
        balance: activeLoan?.balance ?? 0,
        weeklyTarget: activeLoan ? calculateWeeklyTarget(activeLoan.principal, activeLoan.balance) : 0,
        state: cls.state as CustomerDashboardState,
        dueCount: cls.dueCount,
        dueAmount: cls.dueAmount,
      };
    });

    const totalPendingBalance = customerRows
      .filter((r) => r.state !== "closed")
      .reduce((sum, r) => sum + r.balance, 0);

    // Search + Filter
    const isFiltered = filter !== "all" || debouncedQuery.length > 0;
    const filteredRows = customerRows.filter((r) => {
      if (filter !== "all" && r.state !== filter) return false;
      if (debouncedQuery) {
        const bookStr = formatBookNumber(r.customer.numericalId, r.customer.id).toLowerCase();
        const hay = `${r.customer.name} ${r.customer.phone} ${r.customer.aadhaar} ${bookStr} ${r.village?.name ?? ""}`.toLowerCase();
        if (!hay.includes(debouncedQuery)) return false;
      }
      return true;
    });

    const filteredBalance = filteredRows.reduce((sum, r) => sum + r.balance, 0);
    const filteredDueAmount = filteredRows.reduce((sum, r) => sum + r.dueAmount, 0);

    // Nested collector temp customers matched in search (PRD §13.1)
    const matchedTempCustomers = debouncedQuery
      ? (workspace.tempCustomers ?? []).filter((tc) => {
          const vName = villagesById.get(tc.villageId)?.name ?? "";
          return `${tc.name} ${tc.phone} ${vName}`.toLowerCase().includes(debouncedQuery);
        })
      : [];

    // Group unexported nested activity by collector label (PRD §13.1)
    const nestedGroups = new Map<string, typeof workspace.nestedActivity>();
    for (const item of workspace.nestedActivity ?? []) {
      const key = item.groupLabel || "Nested Account";
      const list = nestedGroups.get(key) ?? [];
      list.push(item);
      nestedGroups.set(key, list);
    }

    // Route list for selected day + shift
    const routeVillages = workspace.villages
      .filter((v) => v.dayOfWeek === selectedDay && v.shift === selectedShift)
      .map((village) => {
        const rows = customerRows.filter((r) => r.customer.villageId === village.id && r.state !== "closed");
        const target = rows.reduce((s, r) => s + r.weeklyTarget, 0);
        const dueCount = rows.filter((r) => r.state === "overdue").length;
        const paidCount = rows.filter((r) => r.state === "paid").length;
        return {
          village,
          activeCount: rows.length,
          target,
          paidCount,
          dueCount,
        };
      });

    const dueAlerts = buildDueAlerts(
      workspace.customers,
      loansByCustomer,
      paymentsByLoan,
      villagesById,
      now,
      80
    );

    const overdueCount = customerRows.filter((r) => r.state === "overdue").length;
    const openCount = customerRows.filter((r) => r.state !== "closed").length;

    // Month-over-month insight sentence (PRD §13.7)
    let momSentence: string;
    if (collectedPrevMonth === 0 && collectedThisMonth > 0) {
      momSentence = `This month started with ${formatINR(collectedThisMonth)} collected.`;
    } else if (collectedPrevMonth === 0 && collectedThisMonth === 0) {
      momSentence = "No previous-month baseline for collection comparison yet.";
    } else {
      const pct = ((collectedThisMonth - collectedPrevMonth) / collectedPrevMonth) * 100;
      momSentence =
        pct >= 0
          ? `Collections increased by ${Math.abs(pct).toFixed(1)}% compared to last month.`
          : `Collections decreased by ${Math.abs(pct).toFixed(1)}% compared to last month.`;
    }

    return {
      collectedToday,
      distributedToday,
      todaysDisbursements,
      collectedThisMonth,
      distributedThisMonth,
      collectedMinusPending: collectedThisMonth - totalPendingBalance,
      totalPendingBalance,
      routeVillages,
      recentCollections,
      dueAlerts,
      customersById,
      villagesById,
      filteredRows,
      matchedTempCustomers,
      nestedGroups: [...nestedGroups.entries()],
      filteredBalance,
      filteredDueAmount,
      isFiltered,
      overdueCount,
      openCount,
      momSentence,
    };
  }, [workspace, selectedDay, selectedShift, filter, debouncedQuery]);

  if (!workspace || !derived) return null;

  const greetingKey = getGreetingKey();
  const greetingText =
    greetingKey === "morning"
      ? t("goodMorning")
      : greetingKey === "afternoon"
        ? t("goodAfternoon")
        : t("goodEvening");

  const firstName = (workspace.profile.displayName || workspace.profile.email || "").split(/[@ ]/)[0];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm text-[var(--text-muted)]">
            {greetingText}
            {firstName ? `, ${firstName}` : ""}
          </p>
          <h1 className="text-2xl font-bold tracking-tight">{t("appName")}</h1>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setSearchOpen((v) => !v)}
            aria-label={t("search")}
          >
            <Search className="h-4 w-4" />
            <span className="hidden sm:inline">{t("search")}</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void refreshWorkspace()}
            disabled={workspaceLoading}
            aria-label={t("refresh")}
          >
            <RefreshCw className={`h-4 w-4 ${workspaceLoading ? "animate-spin" : ""}`} />
          </Button>
        </div>
      </div>

      {/* Expandable Search */}
      {searchOpen && (
        <Card className="p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-3 left-3.5 h-4 w-4 text-[var(--text-muted)]" />
            <input
              type="search"
              autoFocus
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Name, phone, Aadhaar, #book no., or village…"
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] py-2.5 pr-4 pl-10 outline-none focus:border-blue-500"
            />
          </div>
        </Card>
      )}

      {/* Today & Month KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Card className="p-4">
          <div className="text-xs font-medium text-[var(--text-muted)]">{t("collectedToday")}</div>
          <div className="tabular-nums mt-1.5 text-xl font-bold text-emerald-600 dark:text-emerald-400">
            {formatINR(derived.collectedToday)}
          </div>
        </Card>

        <button
          type="button"
          onClick={() => setDisbModalOpen(true)}
          className="text-left transition-transform active:scale-[0.99]"
        >
          <Card className="h-full p-4 hover:border-blue-400 dark:hover:border-blue-600">
            <div className="flex items-center justify-between text-xs font-medium text-[var(--text-muted)]">
              <span>{t("distributedToday")}</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </div>
            <div className="tabular-nums mt-1.5 text-xl font-bold text-blue-600 dark:text-blue-400">
              {formatINR(derived.distributedToday)}
            </div>
          </Card>
        </button>

        <Card className="p-4">
          <div className="text-xs font-medium text-[var(--text-muted)]">{t("collectedThisMonth")}</div>
          <div className="tabular-nums mt-1.5 text-xl font-bold">
            {formatINR(derived.collectedThisMonth)}
          </div>
        </Card>

        <Card className="p-4">
          <div className="text-xs font-medium text-[var(--text-muted)]">{t("distributedThisMonth")}</div>
          <div className="tabular-nums mt-1.5 text-xl font-bold">
            {formatINR(derived.distributedThisMonth)}
          </div>
        </Card>

        <Card className="col-span-2 p-4 lg:col-span-1">
          <div className="text-xs font-medium text-[var(--text-muted)]">{t("collectedMinusPending")}</div>
          <div
            className={`tabular-nums mt-1.5 text-xl font-bold ${
              derived.collectedMinusPending >= 0
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-red-600 dark:text-red-400"
            }`}
          >
            {formatINR(derived.collectedMinusPending)}
          </div>
        </Card>
      </div>

      {/* Live Wallets Quick Strip (Owner Only) */}
      {workspace.wallets && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Link href="/account">
            <Card className="flex items-center justify-between border-blue-200/70 bg-blue-50/40 p-3.5 dark:border-blue-900/40 dark:bg-blue-950/20">
              <span className="flex items-center gap-2 text-sm font-medium text-blue-700 dark:text-blue-300">
                <Banknote className="h-4.5 w-4.5" />
                {t("cashWallet")}
              </span>
              <span className="tabular-nums text-base font-bold text-blue-700 dark:text-blue-300">
                {formatINR(workspace.wallets.cash.current)}
              </span>
            </Card>
          </Link>
          <Link href="/account">
            <Card className="flex items-center justify-between border-violet-200/70 bg-violet-50/40 p-3.5 dark:border-violet-900/40 dark:bg-violet-950/20">
              <span className="flex items-center gap-2 text-sm font-medium text-violet-700 dark:text-violet-300">
                <Smartphone className="h-4.5 w-4.5" />
                {t("phonepeWallet")}
              </span>
              <span className="tabular-nums text-base font-bold text-violet-700 dark:text-violet-300">
                {formatINR(workspace.wallets.phone.current)}
              </span>
            </Card>
          </Link>
          <Link href="/account">
            <Card className="flex items-center justify-between border-emerald-200/70 bg-emerald-50/40 p-3.5 dark:border-emerald-900/40 dark:bg-emerald-950/20">
              <span className="flex items-center gap-2 text-sm font-medium text-emerald-700 dark:text-emerald-300">
                <TrendingUp className="h-4.5 w-4.5" />
                {t("totalAvailable")}
              </span>
              <span className="tabular-nums text-base font-bold text-emerald-700 dark:text-emerald-300">
                {formatINR(workspace.wallets.totalAvailable)}
              </span>
            </Card>
          </Link>
        </div>
      )}

      {/* Live Summary Table (paginated & visibility-aware auto-refresh) */}
      <LiveSummaryTable />

      {/* Smart Insights Strip */}
      <Card className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
        <span className="inline-flex items-center gap-1.5 font-semibold text-blue-700 dark:text-blue-400">
          <Sparkles className="h-4 w-4" />
          {t("smartInsights")}
        </span>
        <span className="text-[var(--text-muted)]">{derived.momSentence}</span>
        {derived.overdueCount > 0 && (
          <Badge tone="due">
            {derived.overdueCount} / {derived.openCount} {t("filterOverdue").toLowerCase()}
          </Badge>
        )}
      </Card>

      {/* Weekday & Shift Route Picker */}
      <Card className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold">{t("routesTitle")}</h2>
          <div className="inline-flex rounded-xl bg-[var(--surface-muted)] p-1 text-xs font-medium">
            {(["Morning", "Evening"] as const).map((shift) => (
              <button
                key={shift}
                type="button"
                onClick={() => setSelectedShift(shift)}
                className={`rounded-lg px-3.5 py-1.5 transition-colors ${
                  selectedShift === shift
                    ? "bg-[var(--surface)] text-[var(--text)] shadow-xs"
                    : "text-[var(--text-muted)]"
                }`}
              >
                {t(shift === "Morning" ? "morning" : "evening")}
              </button>
            ))}
          </div>
        </div>

        {/* Wraps onto extra rows on narrow phones (PRD §13.1) */}
        <div className="mt-3 flex flex-wrap gap-1.5">
          {WEEKDAYS.map((day) => (
            <button
              key={day}
              type="button"
              onClick={() => setSelectedDay(day)}
              className={`rounded-xl px-3 py-1.5 text-xs font-medium transition-colors ${
                selectedDay === day
                  ? "bg-blue-600 text-white"
                  : "bg-[var(--surface-muted)] text-[var(--text-muted)] hover:text-[var(--text)]"
              }`}
            >
              {t(day)}
            </button>
          ))}
        </div>

        <div className="mt-4 space-y-2.5">
          {derived.routeVillages.length === 0 ? (
            <div className="flex flex-col items-center justify-between gap-3 rounded-xl border border-dashed border-[var(--border)] p-5 text-center sm:flex-row sm:text-left">
              <p className="text-sm text-[var(--text-muted)]">{t("noVillagesPrompt")}</p>
              <Link href={`/routes?day=${encodeURIComponent(selectedDay)}&shift=${encodeURIComponent(selectedShift)}`}>
                <Button variant="cash" size="sm">
                  {t("addVillage")}
                </Button>
              </Link>
            </div>
          ) : (
            derived.routeVillages.map(({ village, activeCount, target, paidCount, dueCount }) => (
              <Link
                key={village.id}
                href={villageHref(village.id)}
                className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] p-3.5 transition-colors hover:border-blue-400 hover:bg-[var(--surface-muted)]/50"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 font-semibold">
                    <MapPin className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
                    <span className="truncate">{village.name}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                    <span>{activeCount} active</span>
                    <span>·</span>
                    <span className="tabular-nums">Target {formatINR(target)}</span>
                    {paidCount > 0 && <Badge tone="positive">{paidCount} paid</Badge>}
                    {dueCount > 0 && <Badge tone="due">{dueCount} due</Badge>}
                  </div>
                </div>
                <ArrowRight className="h-4.5 w-4.5 shrink-0 text-[var(--text-muted)]" />
              </Link>
            ))
          )}
        </div>
      </Card>

      {/* Filters + Search Results */}
      <Card className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: "all", label: t("filterAll") },
                { id: "pending", label: t("filterPending") },
                { id: "overdue", label: t("filterOverdue") },
                { id: "paid", label: t("filterPaidToday") },
                { id: "closed", label: t("filterClosed") },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                className={`rounded-xl px-3 py-1.5 text-xs font-medium transition-colors ${
                  filter === f.id
                    ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                    : "bg-[var(--surface-muted)] text-[var(--text-muted)] hover:text-[var(--text)]"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {derived.isFiltered && (
            <Badge tone="warning">
              {t("filteredTotals")}: {derived.filteredRows.length} · {formatINR(derived.filteredBalance)}
              {derived.filteredDueAmount > 0 ? ` · Due ${formatINR(derived.filteredDueAmount)}` : ""}
            </Badge>
          )}
        </div>

        {(derived.isFiltered || searchOpen) && (
          <div className="mt-4 divide-y divide-[var(--border)]">
            {derived.filteredRows.length === 0 && derived.matchedTempCustomers.length === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--text-muted)]">{t("noCustomersFound")}</p>
            ) : (
              <>
                {derived.matchedTempCustomers.map((tc) => (
                  <Link
                    key={tc.id}
                    href="/nested"
                    className="flex items-center justify-between gap-3 py-3 hover:opacity-80"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Badge tone="phonepe">Temp</Badge>
                        <span className="truncate font-medium">{tc.name}</span>
                      </div>
                      <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                        {derived.villagesById.get(tc.villageId)?.name ?? "—"} · {tc.phone}
                      </div>
                    </div>
                    <div className="tabular-nums text-sm font-semibold">{formatINR(tc.principal)}</div>
                  </Link>
                ))}
                {derived.filteredRows.slice(0, 40).map((row) => (
                <Link
                  key={row.customer.id}
                  href={customerHref(row.customer.id)}
                  className="flex items-center justify-between gap-3 py-3 hover:opacity-80"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs text-[var(--text-muted)]">
                        {formatBookNumber(row.customer.numericalId, row.customer.id)}
                      </span>
                      <span className="truncate font-medium">{row.customer.name}</span>
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                      {row.village?.name} · {row.customer.phone}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="tabular-nums text-sm font-semibold">{formatINR(row.balance)}</div>
                    <Badge
                      tone={
                        row.state === "overdue"
                          ? "due"
                          : row.state === "paid"
                            ? "positive"
                            : row.state === "closed"
                              ? "neutral"
                              : "warning"
                      }
                    >
                      {row.state}
                    </Badge>
                  </div>
                </Link>
              ))}
              </>
            )}
          </div>
        )}
      </Card>

      {/* Recent Collections & Due Alerts */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-4 sm:p-5">
          <h2 className="text-base font-semibold">{t("recentTransactions")}</h2>
          {derived.recentCollections.length === 0 ? (
            <p className="py-6 text-center text-sm text-[var(--text-muted)]">{t("nothingRecorded")}</p>
          ) : (
            <div className="mt-3 divide-y divide-[var(--border)]">
              {derived.recentCollections.map((p) => {
                const cust = derived.customersById.get(p.customerId);
                const vil = cust ? derived.villagesById.get(cust.villageId) : undefined;
                const isPhone = p.type === "PHONE" || p.paymentMode === "PHONE";
                return (
                  <Link
                    key={p.id}
                    href={customerHref(p.customerId)}
                    className="flex items-center justify-between gap-3 py-2.5 hover:opacity-80"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">{cust?.name ?? "Customer"}</div>
                      <div className="text-xs text-[var(--text-muted)]">
                        {vil?.name ?? "—"} · {formatShortDate(p.date)}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="tabular-nums text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                        {formatINR(p.amount)}
                      </div>
                      <Badge tone={isPhone ? "phonepe" : "cash"}>
                        {isPhone ? t("phonepe") : t("cash")}
                      </Badge>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </Card>

        <Card className="p-4 sm:p-5">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <AlertCircle className="h-4.5 w-4.5 text-red-600 dark:text-red-400" />
              {t("dueAlerts")}
            </h2>
            <Badge tone={derived.dueAlerts.length > 0 ? "due" : "positive"}>
              {derived.dueAlerts.length}
            </Badge>
          </div>
          {derived.dueAlerts.length === 0 ? (
            <p className="py-6 text-center text-sm text-[var(--text-muted)]">No overdue alerts right now.</p>
          ) : (
            <div className="mt-3 max-h-96 divide-y divide-[var(--border)] overflow-y-auto">
              {derived.dueAlerts.map((alert) => (
                <Link
                  key={alert.loanId}
                  href={customerHref(alert.customerId)}
                  className="flex items-center justify-between gap-3 py-2.5 hover:opacity-80"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">
                      <span className="mr-1.5 font-mono text-xs text-[var(--text-muted)]">
                        {formatBookNumber(alert.numericalId, alert.customerId)}
                      </span>
                      {alert.customerName}
                    </div>
                    <div className="text-xs text-[var(--text-muted)]">
                      {alert.villageName} · {alert.dueCount} wk(s) · Last {formatShortDate(alert.lastDueDate)}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="tabular-nums text-sm font-semibold text-red-600 dark:text-red-400">
                      {formatINR(alert.dueAmount)}
                    </div>
                    <div className="tabular-nums text-xs text-[var(--text-muted)]">
                      Bal {formatINR(alert.balance)}
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Cash-flow Radar (Owner only, PRD §9) */}
      {workspace.radar && (
        <Card className="p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold">Cash-flow radar</h2>
            <Link href="/analytics" className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400">
              Full analytics →
            </Link>
          </div>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {workspace.radar.horizons.map((h) => (
              <div
                key={h.days}
                className={`rounded-xl border p-3 ${
                  h.belowMinimum
                    ? "border-red-300 bg-red-50/50 dark:border-red-900/50 dark:bg-red-950/20"
                    : "border-[var(--border)] bg-[var(--surface-muted)]/40"
                }`}
              >
                <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                  <span>{h.days}-day projected cash</span>
                  <span>Est. +{formatINR(h.expectedCollections)}</span>
                </div>
                <div className="tabular-nums mt-1 text-lg font-bold">{formatINR(h.projectedCash)}</div>
                {h.belowMinimum && (
                  <div className="mt-0.5 text-xs font-medium text-red-600 dark:text-red-400">
                    Shortfall {formatINR(h.shortfall)}
                  </div>
                )}
              </div>
            ))}
          </div>
          <p className="mt-2.5 text-xs text-[var(--text-muted)]">
            Forecasts assume current weekly pace ({formatINR(workspace.radar.weeklyPace)}/wk) discounted by recent on-time rate ({workspace.radar.onTimePercent.toFixed(0)}%). Receivables ({formatINR(workspace.radar.receivables)}) are never added to cash.
          </p>
        </Card>
      )}

      {/* Owner: Nested Collector Activity Grouped by Collector */}
      {workspace.profile.role === "owner" && derived.nestedGroups.length > 0 && (
        <Card className="p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold">Pending nested collector activity</h2>
            <Link href="/nested" className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400">
              Review & accept →
            </Link>
          </div>
          <div className="mt-3 space-y-3">
            {derived.nestedGroups.map(([label, items]) => (
              <div key={label} className="rounded-xl border border-[var(--border)] p-3">
                <div className="mb-1.5 text-xs font-semibold uppercase text-[var(--text-muted)]">{label}</div>
                <div className="divide-y divide-[var(--border)]">
                  {items.slice(0, 5).map((item) => (
                    <div key={item.id} className="flex items-center justify-between py-1.5 text-sm">
                      <span className="truncate">{item.customerName || item.type} ({item.type})</span>
                      <span className="tabular-nums font-semibold">{formatINR(item.amount)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Nested Collector: Own Recent Staging Expenses */}
      {workspace.profile.role === "nested" && (workspace.nestedExpenses?.length ?? 0) > 0 && (
        <Card className="p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold">My recent staging expenses</h2>
            <Link href="/nested" className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400">
              Open staging →
            </Link>
          </div>
          <div className="mt-3 divide-y divide-[var(--border)]">
            {workspace.nestedExpenses.map((e) => (
              <div key={e.id} className="flex items-center justify-between py-2 text-sm">
                <span>{e.note || "Expense"} · {formatShortDate(e.date)}</span>
                <span className="tabular-nums font-semibold text-red-600">{formatINR(e.amount)}</span>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Today's Disbursements Modal */}
      <Modal
        open={disbModalOpen}
        onClose={() => setDisbModalOpen(false)}
        title={t("todaysDisbursements")}
      >
        {derived.todaysDisbursements.length === 0 ? (
          <p className="py-6 text-center text-sm text-[var(--text-muted)]">{t("nothingRecorded")}</p>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {derived.todaysDisbursements.map((loan) => {
              const cust = derived.customersById.get(loan.customerId);
              const { netDisbursement, fee } = calculateProcessingFeeAndNet(loan);
              return (
                <Link
                  key={loan.id}
                  href={customerHref(loan.customerId)}
                  onClick={() => setDisbModalOpen(false)}
                  className="flex items-center justify-between gap-3 py-3 hover:opacity-80"
                >
                  <div>
                    <div className="font-medium">{cust?.name ?? "Customer"}</div>
                    <div className="text-xs text-[var(--text-muted)]">
                      Fee {formatINR(fee)} · {t("cashToHand")} {formatINR(netDisbursement)}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="tabular-nums font-semibold">{formatINR(loan.principal)}</div>
                    <Badge tone={loan.disbursementMode === "PHONE" ? "phonepe" : "cash"}>
                      {loan.disbursementMode === "PHONE" ? t("phonepe") : t("cash")}
                    </Badge>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </Modal>
    </div>
  );
}
