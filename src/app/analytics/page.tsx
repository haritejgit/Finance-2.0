"use client";

import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, BarChart3, ShieldCheck, TrendingUp } from "lucide-react";
import { useApp } from "@/components/AppProviders";
import { apiFetch } from "@/lib/client/api";
import { Badge, Card } from "@/components/ui";
import {
  calculateProcessingFeeAndNet,
  computeCashFlowRadar,
  formatINR,
  isRealCollection,
  startOfLocalDay,
  startOfLocalMonth,
  type InvestmentPlan,
} from "@/lib/domain";

export default function AnalyticsPage() {
  const { workspace, t } = useApp();
  const [plans, setPlans] = useState<InvestmentPlan[]>([]);
  const [minReserve, setMinReserve] = useState(0);

  useEffect(() => {
    if (workspace?.profile.role !== "owner") return;
    void Promise.all([
      apiFetch<{ plans: InvestmentPlan[] }>("/api/plans").catch(() => ({ plans: [] })),
      apiFetch<{ minimumCashReserve: number }>("/api/cashflow-settings").catch(() => ({ minimumCashReserve: 0 })),
    ]).then(([pRes, cRes]) => {
      setPlans(pRes.plans);
      setMinReserve(cRes.minimumCashReserve);
    });
  }, [workspace?.profile.role]);

  const data = useMemo(() => {
    if (!workspace || !workspace.wallets) return null;
    const now = Date.now();
    const todayStart = startOfLocalDay(now);
    const monthStart = startOfLocalMonth(now);

    const realCollections = workspace.payments.filter((p) => isRealCollection(p));
    const lifetimeCollected = realCollections.reduce((s, p) => s + p.amount, 0);
    const lifetimeDisbursed = workspace.loans.reduce(
      (s, l) => s + calculateProcessingFeeAndNet(l).netDisbursement,
      0
    );
    const lifetimeInvestments = workspace.investments.reduce((s, i) => s + i.amount, 0);
    const lifetimeExpenses = workspace.expenses.reduce((s, e) => s + e.amount, 0);

    // Accounting net cash view (distinct from live wallet balances — PRD §13.7!)
    const accountingNetCash = lifetimeCollected + lifetimeInvestments - lifetimeDisbursed - lifetimeExpenses;

    // Expense breakdown by description
    const expMap = new Map<string, number>();
    for (const e of workspace.expenses) {
      const k = e.description.trim() || "Other";
      expMap.set(k, (expMap.get(k) ?? 0) + e.amount);
    }
    const expenseBreakdown = [...expMap.entries()]
      .map(([label, amount]) => ({
        label,
        amount,
        share: lifetimeExpenses > 0 ? (amount / lifetimeExpenses) * 100 : 0,
      }))
      .sort((a, b) => b.amount - a.amount);

    // Daily last 7 days inflow/outflow/net
    const last7 = Array.from({ length: 7 }, (_, i) => {
      const dStart = todayStart - (6 - i) * 86400000;
      const dEnd = dStart + 86400000;
      const inflow =
        realCollections.filter((p) => p.date >= dStart && p.date < dEnd).reduce((s, p) => s + p.amount, 0) +
        workspace.investments.filter((x) => x.date >= dStart && x.date < dEnd).reduce((s, x) => s + x.amount, 0);
      const outflow =
        workspace.loans
          .filter((l) => l.startDate >= dStart && l.startDate < dEnd)
          .reduce((s, l) => s + calculateProcessingFeeAndNet(l).netDisbursement, 0) +
        workspace.expenses.filter((x) => x.date >= dStart && x.date < dEnd).reduce((s, x) => s + x.amount, 0);
      return {
        label: new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric" }).format(new Date(dStart)),
        inflow,
        outflow,
        net: inflow - outflow,
      };
    });

    const radar = computeCashFlowRadar({
      currentCash: workspace.wallets.cash.current,
      customers: workspace.customers,
      loans: workspace.loans,
      payments: workspace.payments,
      plans,
      minimumReserve: minReserve,
      nowMs: now,
    });

    const monthCollected = realCollections.filter((p) => p.date >= monthStart).reduce((s, p) => s + p.amount, 0);
    const daysIntoMonth = Math.max(1, new Date(now).getDate());
    const estimatedNextMonth = (monthCollected / daysIntoMonth) * 30;
    const confidence = Math.min(90, Math.round((daysIntoMonth / 30) * 100));

    return {
      lifetimeCollected,
      lifetimeDisbursed,
      lifetimeInvestments,
      lifetimeExpenses,
      accountingNetCash,
      expenseBreakdown,
      last7,
      radar,
      estimatedNextMonth,
      confidence,
    };
  }, [workspace, plans, minReserve]);

  if (!workspace || workspace.profile.role !== "owner" || !data) {
    return (
      <Card className="p-8 text-center text-sm text-[var(--text-muted)]">
        Analytics are visible only to the account owner.
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold tracking-tight">Analytics & Radar</h1>
        <Badge tone="cash">
          <BarChart3 className="h-3 w-3" />
          Live snapshot
        </Badge>
      </div>

      {/* Accounting vs Live Wallets (PRD §13.7: show both, never silently mix!) */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card className="p-4">
          <div className="text-xs text-[var(--text-muted)]">Lifetime collected</div>
          <div className="tabular-nums mt-1 text-lg font-bold text-emerald-600 dark:text-emerald-400">
            {formatINR(data.lifetimeCollected)}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-[var(--text-muted)]">Lifetime disbursed (net)</div>
          <div className="tabular-nums mt-1 text-lg font-bold text-blue-600 dark:text-blue-400">
            {formatINR(data.lifetimeDisbursed)}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-[var(--text-muted)]">Accounting net cash</div>
          <div className="tabular-nums mt-1 text-lg font-bold">{formatINR(data.accountingNetCash)}</div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">Excludes opening snapshot</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-[var(--text-muted)]">Wallet combined total</div>
          <div className="tabular-nums mt-1 text-lg font-bold text-emerald-600 dark:text-emerald-400">
            {formatINR(workspace.wallets!.totalAvailable)}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">Includes opening snapshot</div>
        </Card>
      </div>

      {/* Cash-flow Radar (PRD §9) */}
      <Card className="space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <TrendingUp className="h-4.5 w-4.5 text-blue-600 dark:text-blue-400" />
            Cash-flow radar
          </h2>
          <Badge tone="warning">
            On-time: {data.radar.onTimePercent.toFixed(0)}% · Receivables: {formatINR(data.radar.receivables)}
          </Badge>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {data.radar.horizons.map((h) => (
            <div
              key={h.days}
              className={`rounded-xl border p-3.5 ${
                h.belowMinimum
                  ? "border-red-300 bg-red-50/60 dark:border-red-900/50 dark:bg-red-950/20"
                  : "border-[var(--border)] bg-[var(--surface-muted)]/40"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold">{h.days}-day projection</span>
                {h.belowMinimum ? (
                  <AlertTriangle className="h-4 w-4 text-red-600" />
                ) : (
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                )}
              </div>
              <div className="tabular-nums mt-2 text-xl font-bold">{formatINR(h.projectedCash)}</div>
              <div className="mt-2 space-y-1 text-xs text-[var(--text-muted)]">
                <div className="flex justify-between"><span>Expected collections (est.)</span><span className="tabular-nums">{formatINR(h.expectedCollections)}</span></div>
                <div className="flex justify-between"><span>Planned withdrawals</span><span className="tabular-nums">−{formatINR(h.plannedWithdrawals)}</span></div>
                {h.belowMinimum && (
                  <div className="flex justify-between font-semibold text-red-600 dark:text-red-400">
                    <span>Reserve shortfall</span>
                    <span className="tabular-nums">{formatINR(h.shortfall)}</span>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        <p className="text-xs text-[var(--text-muted)]">
          Expected collections are uncertain estimates discounted by your recent on-time rate ({data.radar.onTimePercent.toFixed(0)}%) assuming the current weekly pace ({formatINR(data.radar.weeklyPace)}/wk, excluding loans started today). Outstanding receivables ({formatINR(data.radar.receivables)}) are shown separately and are never added to cash. Future scheduled expenses are excluded.
        </p>
      </Card>

      {/* Estimates + Expense Breakdown + 7-day strip */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-4 sm:p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">7-day cash flow</h2>
            <Badge tone="neutral">Estimate next 30d: {formatINR(data.estimatedNextMonth)} ({data.confidence}% conf.)</Badge>
          </div>
          <div className="mt-3 divide-y divide-[var(--border)]">
            {data.last7.map((d) => (
              <div key={d.label} className="flex items-center justify-between py-2 text-sm">
                <span className="font-medium">{d.label}</span>
                <div className="flex items-center gap-3 tabular-nums text-xs">
                  <span className="text-emerald-600">+{formatINR(d.inflow)}</span>
                  <span className="text-red-600">−{formatINR(d.outflow)}</span>
                  <span className="w-20 text-right font-bold">{formatINR(d.net)}</span>
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card className="p-4 sm:p-5">
          <h2 className="text-base font-semibold">Expense breakdown</h2>
          {data.expenseBreakdown.length === 0 ? (
            <p className="py-6 text-center text-sm text-[var(--text-muted)]">{t("nothingRecorded")}</p>
          ) : (
            <div className="mt-3 space-y-3">
              {data.expenseBreakdown.map((item) => (
                <div key={item.label} className="space-y-1">
                  <div className="flex items-center justify-between text-sm">
                    <span className="truncate font-medium">{item.label}</span>
                    <span className="tabular-nums text-xs text-[var(--text-muted)]">
                      {formatINR(item.amount)} ({item.share.toFixed(1)}%)
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-muted)]">
                    <div className="h-full rounded-full bg-red-500" style={{ width: `${Math.min(100, item.share)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
