"use client";

import React, { useMemo } from "react";
import Link from "next/link";
import { Lightbulb } from "lucide-react";
import { useApp } from "@/components/AppProviders";
import { customerHref } from "@/lib/client/api";
import { Badge, Card } from "@/components/ui";
import { computeInsights, formatBookNumber, formatINR } from "@/lib/domain";

export default function InsightsPage() {
  const { workspace, t } = useApp();

  const insights = useMemo(() => {
    if (!workspace) return null;
    return computeInsights({
      customers: workspace.customers,
      loans: workspace.loans,
      payments: workspace.payments,
      villages: workspace.villages,
    });
  }, [workspace]);

  if (!workspace || !insights) return null;

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2.5">
        <Lightbulb className="h-6 w-6 text-amber-500" />
        <h1 className="text-2xl font-bold tracking-tight">Portfolio insights & risk</h1>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Card className="p-4">
          <div className="text-xs text-[var(--text-muted)]">Active loans</div>
          <div className="tabular-nums mt-1 text-2xl font-bold">{insights.activeLoansCount}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-[var(--text-muted)]">Disbursed this month</div>
          <div className="tabular-nums mt-1 text-lg font-bold text-blue-600 dark:text-blue-400">
            {formatINR(insights.disbursedThisMonth)}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-[var(--text-muted)]">Recovered this month</div>
          <div className="tabular-nums mt-1 text-lg font-bold text-emerald-600 dark:text-emerald-400">
            {formatINR(insights.recoveredThisMonth)}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-[var(--text-muted)]">Expected this week</div>
          <div className="tabular-nums mt-1 text-lg font-bold">{formatINR(insights.expectedThisWeek)}</div>
        </Card>
        <Card className="col-span-2 p-4 lg:col-span-1">
          <div className="text-xs text-[var(--text-muted)]">Actual this week</div>
          <div className="tabular-nums mt-1 text-lg font-bold text-emerald-600 dark:text-emerald-400">
            {formatINR(insights.actualThisWeek)}
          </div>
        </Card>
      </div>

      {/* 7-day strip */}
      <Card className="p-4">
        <div className="mb-3 text-sm font-semibold">This week&apos;s collection days</div>
        <div className="grid grid-cols-7 gap-2">
          {insights.weekStrip.map((d) => (
            <div
              key={d.label}
              className={`flex flex-col items-center justify-center rounded-xl py-2.5 text-xs font-semibold ${
                d.hasCollection
                  ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                  : "bg-[var(--surface-muted)] text-[var(--text-muted)]"
              }`}
            >
              <span>{d.label}</span>
              <span className="mt-1 h-2 w-2 rounded-full bg-current" />
            </div>
          ))}
        </div>
      </Card>

      {/* Risk List (0–100 descending) */}
      <Card className="p-4 sm:p-5">
        <h2 className="text-base font-semibold">Customer risk score (0–100)</h2>
        {insights.risks.length === 0 ? (
          <p className="py-6 text-center text-sm text-[var(--text-muted)]">{t("nothingRecorded")}</p>
        ) : (
          <div className="mt-3 divide-y divide-[var(--border)]">
            {insights.risks.map((item) => (
              <Link
                key={item.loanId}
                href={customerHref(item.customerId)}
                className="flex items-center justify-between gap-3 py-3 hover:opacity-80"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-[var(--text-muted)]">
                      {formatBookNumber(item.numericalId, item.customerId)}
                    </span>
                    <span className="truncate font-medium">{item.customerName}</span>
                  </div>
                  <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                    {item.villageName} · {item.dueCount} due · {item.daysOverdue}d overdue · Bal {formatINR(item.balance)}
                  </div>
                </div>
                <Badge tone={item.tone === "severe" ? "due" : item.tone === "warning" ? "warning" : "positive"}>
                  {item.score}
                </Badge>
              </Link>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
