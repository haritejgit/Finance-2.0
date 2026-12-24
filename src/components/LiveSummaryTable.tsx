"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AlertCircle, ChevronLeft, ChevronRight, Clock, RefreshCw } from "lucide-react";
import { useApp } from "@/components/AppProviders";
import { apiFetch, customerHref, villageHref } from "@/lib/client/api";
import {
  Badge,
  Button,
  Card,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui";
import { formatINR, formatShortDate } from "@/lib/domain";
import type { Shift } from "@/lib/domain/types";

type SummaryPeriod = "today" | "week" | "month";

interface SummaryVillageRow {
  villageId: string;
  villageName: string;
  dayOfWeek: string;
  shift: string;
  activeCustomers: number;
  collected: number;
  disbursed: number;
  pendingCount: number;
  overdueCount: number;
  outstandingBalance: number;
}

interface SummaryTransactionRow {
  id: string;
  customerId: string;
  customerName: string;
  bookNumber: string;
  villageName: string;
  amount: number;
  mode: string;
  paymentType: string;
  date: number;
}

interface SummaryResponse {
  generatedAt: number;
  period: SummaryPeriod;
  role: "owner" | "nested";
  metrics: {
    collectedToday: number;
    disbursedToday: number | null;
    collectedPeriod: number;
    disbursedPeriod: number | null;
    pendingCount: number;
    overdueCount: number;
    totalPendingExpected: number;
    totalOutstandingBalance: number;
    activeCustomersCount: number;
    cashWalletBalance: number | null;
    phonepeWalletBalance: number | null;
  };
  byVillage: SummaryVillageRow[];
  recentTransactions: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    items: SummaryTransactionRow[];
  };
}

const STALE_THRESHOLD_MS = 90_000;
const AUTO_POLL_MS = 45_000;

export function LiveSummaryTable() {
  const { workspace, isOnline, summaryRefreshTick } = useApp();

  const [period, setPeriod] = useState<SummaryPeriod>("today");
  const [villageId, setVillageId] = useState<string>("all");
  const [shift, setShift] = useState<"all" | Shift>("all");
  const [txPage, setTxPage] = useState(1);

  const [summary, setSummary] = useState<SummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const abortRef = useRef<AbortController | null>(null);

  const loadSummary = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        period,
        villageId,
        shift,
        txPage: String(txPage),
        txLimit: "10",
      });
      const res = await apiFetch<SummaryResponse>(`/api/summary?${params.toString()}`, {
        signal: controller.signal,
        timeoutMs: 12_000,
      });
      setSummary(res);
      setNowTick(Date.now());
    } catch (err) {
      if (err instanceof Error && err.message === "Request cancelled.") return;
      setError(err instanceof Error ? err.message : "Failed to refresh live summary.");
    } finally {
      setLoading(false);
    }
  }, [period, villageId, shift, txPage]);

  // Reload on filter/page changes or successful mutation ticks
  useEffect(() => {
    void loadSummary();
    return () => abortRef.current?.abort();
  }, [loadSummary, summaryRefreshTick]);

  // Lightweight visibility-aware polling (pauses when tab is backgrounded or offline)
  useEffect(() => {
    const interval = setInterval(() => {
      setNowTick(Date.now());
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "visible" &&
        isOnline
      ) {
        void loadSummary();
      }
    }, AUTO_POLL_MS);

    const onVisibility = () => {
      if (document.visibilityState === "visible" && isOnline) {
        void loadSummary();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [isOnline, loadSummary]);

  if (!workspace) return null;

  const isOwner = workspace.profile.role === "owner";
  const isStale =
    !isOnline ||
    Boolean(error) ||
    !summary ||
    nowTick - summary.generatedAt > STALE_THRESHOLD_MS;

  const lastUpdatedLabel = summary
    ? new Date(summary.generatedAt).toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "—";

  return (
    <Card className="p-4 sm:p-5">
      {/* Header + Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold tracking-tight">Live Summary Table</h2>
            <Badge tone={isStale ? "warning" : "positive"}>
              <Clock className="h-3 w-3" />
              {isStale ? "Stale / Check Sync" : "Live"}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Last updated: <span className="tabular-nums font-medium">{lastUpdatedLabel}</span>
            {" · "}
            {isOwner ? "Owner ledger" : "Collector restricted view"}
          </p>
        </div>

        <Button
          variant="secondary"
          size="sm"
          onClick={() => void loadSummary()}
          disabled={loading}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {/* Filters */}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <div className="flex rounded-xl bg-[var(--surface-muted)] p-1 text-xs font-medium">
          {(
            [
              { id: "today", label: "Today" },
              { id: "week", label: "This Week" },
              { id: "month", label: "This Month" },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setPeriod(item.id);
                setTxPage(1);
              }}
              className={`min-h-[36px] rounded-lg px-3 py-1 transition-colors ${
                period === item.id
                  ? "bg-[var(--surface)] text-[var(--text)] shadow-xs"
                  : "text-[var(--text-muted)] hover:text-[var(--text)]"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <select
          aria-label="Filter by village"
          value={villageId}
          onChange={(e) => {
            setVillageId(e.target.value);
            setTxPage(1);
          }}
          className="min-h-[40px] rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm outline-none focus:border-blue-500"
        >
          <option value="all">All villages</option>
          {workspace.villages.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by shift"
          value={shift}
          onChange={(e) => {
            setShift(e.target.value as "all" | Shift);
            setTxPage(1);
          }}
          className="min-h-[40px] rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm outline-none focus:border-blue-500"
        >
          <option value="all">All shifts</option>
          <option value="Morning">Morning</option>
          <option value="Evening">Evening</option>
        </select>
      </div>

      {error && (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {error}
          </span>
          <button type="button" onClick={() => void loadSummary()} className="font-semibold underline">
            Retry
          </button>
        </div>
      )}

      {/* Loading Skeleton when first loading */}
      {loading && !summary ? (
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="h-18 animate-pulse rounded-xl bg-[var(--surface-muted)]"
            />
          ))}
        </div>
      ) : summary ? (
        <div className="mt-4 space-y-5">
          {/* Metric Summary Strip */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">
                Collected ({period})
              </div>
              <div className="tabular-nums mt-1 text-base font-bold text-emerald-600 dark:text-emerald-400">
                {formatINR(summary.metrics.collectedPeriod)}
              </div>
            </div>

            {isOwner && summary.metrics.disbursedPeriod !== null && (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3">
                <div className="text-[11px] font-medium text-[var(--text-muted)]">
                  Disbursed ({period})
                </div>
                <div className="tabular-nums mt-1 text-base font-bold text-blue-600 dark:text-blue-400">
                  {formatINR(summary.metrics.disbursedPeriod)}
                </div>
              </div>
            )}

            <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">
                Pending / Overdue
              </div>
              <div className="tabular-nums mt-1 text-base font-bold">
                {summary.metrics.pendingCount}{" "}
                <span className="text-xs font-semibold text-red-600 dark:text-red-400">
                  ({summary.metrics.overdueCount} due)
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">
                Outstanding Balance
              </div>
              <div className="tabular-nums mt-1 text-base font-bold">
                {formatINR(summary.metrics.totalOutstandingBalance)}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">
                Active Customers
              </div>
              <div className="tabular-nums mt-1 text-base font-bold">
                {summary.metrics.activeCustomersCount}
              </div>
            </div>

            {isOwner && summary.metrics.cashWalletBalance !== null && (
              <div className="rounded-xl border border-blue-200/70 bg-blue-50/40 p-3 dark:border-blue-900/40 dark:bg-blue-950/20">
                <div className="text-[11px] font-medium text-blue-700 dark:text-blue-300">
                  Cash Wallet
                </div>
                <div className="tabular-nums mt-1 text-base font-bold text-blue-700 dark:text-blue-300">
                  {formatINR(summary.metrics.cashWalletBalance)}
                </div>
              </div>
            )}

            {isOwner && summary.metrics.phonepeWalletBalance !== null && (
              <div className="rounded-xl border border-violet-200/70 bg-violet-50/40 p-3 dark:border-violet-900/40 dark:bg-violet-950/20">
                <div className="text-[11px] font-medium text-violet-700 dark:text-violet-300">
                  PhonePe Wallet
                </div>
                <div className="tabular-nums mt-1 text-base font-bold text-violet-700 dark:text-violet-300">
                  {formatINR(summary.metrics.phonepeWalletBalance)}
                </div>
              </div>
            )}
          </div>

          {/* Village Breakdown: Mobile cards (<sm) & Desktop Table (>=sm) */}
          <div>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              Collections by Village ({summary.byVillage.length})
            </h3>
            {summary.byVillage.length === 0 ? (
              <p className="rounded-xl border border-dashed border-[var(--border)] p-4 text-center text-xs text-[var(--text-muted)]">
                No villages match the selected filter.
              </p>
            ) : (
              <>
                <div className="space-y-2 sm:hidden">
                  {summary.byVillage.map((v) => (
                    <Link
                      key={v.villageId}
                      href={villageHref(v.villageId)}
                      className="block rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 hover:border-blue-400"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-sm">{v.villageName}</span>
                        <span className="text-[11px] text-[var(--text-muted)]">
                          {v.dayOfWeek} · {v.shift}
                        </span>
                      </div>
                      <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
                        <div>
                          <div className="text-[10px] text-[var(--text-muted)]">Collected</div>
                          <div className="tabular-nums font-bold text-emerald-600 dark:text-emerald-400">
                            {formatINR(v.collected)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-[var(--text-muted)]">Outstanding</div>
                          <div className="tabular-nums font-semibold">
                            {formatINR(v.outstandingBalance)}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-[10px] text-[var(--text-muted)]">Due / Active</div>
                          <div className="tabular-nums font-semibold">
                            <span className={v.overdueCount > 0 ? "text-red-600 dark:text-red-400" : ""}>
                              {v.overdueCount}
                            </span>{" "}
                            / {v.activeCustomers}
                          </div>
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>

                <div className="hidden rounded-xl border border-[var(--border)] sm:block">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Village</TableHead>
                        <TableHead>Schedule</TableHead>
                        <TableHead className="text-right">Active</TableHead>
                        <TableHead className="text-right">Collected</TableHead>
                        {isOwner && <TableHead className="text-right">Disbursed</TableHead>}
                        <TableHead className="text-right">Overdue</TableHead>
                        <TableHead className="text-right">Outstanding</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {summary.byVillage.map((v) => (
                        <TableRow key={v.villageId}>
                          <TableCell className="font-medium">
                            <Link
                              href={villageHref(v.villageId)}
                              className="text-blue-600 hover:underline dark:text-blue-400"
                            >
                              {v.villageName}
                            </Link>
                          </TableCell>
                          <TableCell className="text-xs text-[var(--text-muted)]">
                            {v.dayOfWeek} · {v.shift}
                          </TableCell>
                          <TableCell className="tabular-nums text-right">{v.activeCustomers}</TableCell>
                          <TableCell className="tabular-nums text-right font-semibold text-emerald-600 dark:text-emerald-400">
                            {formatINR(v.collected)}
                          </TableCell>
                          {isOwner && (
                            <TableCell className="tabular-nums text-right font-medium text-blue-600 dark:text-blue-400">
                              {formatINR(v.disbursed)}
                            </TableCell>
                          )}
                          <TableCell className="tabular-nums text-right">
                            {v.overdueCount > 0 ? (
                              <Badge tone="due">{v.overdueCount}</Badge>
                            ) : (
                              <span className="text-xs text-[var(--text-muted)]">0</span>
                            )}
                          </TableCell>
                          <TableCell className="tabular-nums text-right font-medium">
                            {formatINR(v.outstandingBalance)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </div>

          {/* Paginated Recent Transactions */}
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                Recent Transactions ({summary.recentTransactions.total})
              </h3>
              {summary.recentTransactions.totalPages > 1 && (
                <div className="flex items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    disabled={txPage <= 1 || loading}
                    onClick={() => setTxPage((p) => Math.max(1, p - 1))}
                    className="inline-flex min-h-[34px] items-center rounded-lg border border-[var(--border)] px-2.5 disabled:opacity-40"
                    aria-label="Previous transactions page"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <span className="tabular-nums text-[var(--text-muted)]">
                    {summary.recentTransactions.page} / {summary.recentTransactions.totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={txPage >= summary.recentTransactions.totalPages || loading}
                    onClick={() =>
                      setTxPage((p) => Math.min(summary.recentTransactions.totalPages, p + 1))
                    }
                    className="inline-flex min-h-[34px] items-center rounded-lg border border-[var(--border)] px-2.5 disabled:opacity-40"
                    aria-label="Next transactions page"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>

            {summary.recentTransactions.items.length === 0 ? (
              <p className="rounded-xl border border-dashed border-[var(--border)] p-4 text-center text-xs text-[var(--text-muted)]">
                No transactions recorded for this period.
              </p>
            ) : (
              <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3">
                {summary.recentTransactions.items.map((tx) => (
                  <Link
                    key={tx.id}
                    href={customerHref(tx.customerId)}
                    className="flex items-center justify-between gap-2 py-2.5 text-sm hover:opacity-80"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">
                        {tx.bookNumber ? `${tx.bookNumber} ` : ""}
                        {tx.customerName}
                      </div>
                      <div className="text-xs text-[var(--text-muted)]">
                        {tx.villageName} · {formatShortDate(tx.date)}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Badge tone={tx.mode === "PHONE" ? "phonepe" : "cash"}>
                        {tx.mode === "PHONE" ? "PhonePe" : "Cash"}
                      </Badge>
                      <span className="tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                        {formatINR(tx.amount)}
                      </span>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </Card>
  );
}
