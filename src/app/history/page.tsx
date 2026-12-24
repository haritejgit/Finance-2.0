"use client";

import React, { useMemo, useState } from "react";
import { useApp } from "@/components/AppProviders";
import { Badge, Button, Card, Field, inputClass } from "@/components/ui";
import {
  calculateProcessingFeeAndNet,
  formatDateTime,
  formatDmy,
  formatINR,
  isRealCollection,
  parseStrictDmy,
  startOfLocalMonth,
} from "@/lib/domain";

interface HistoryEntry {
  id: string;
  date: number;
  kind: "collection" | "disbursement" | "expense" | "investment";
  title: string;
  subtitle: string;
  amount: number;
  mode: "CASH" | "PHONE";
  isInflow: boolean;
}

export default function HistoryPage() {
  const { workspace, t, toast } = useApp();
  const [fromStr, setFromStr] = useState(() => formatDmy(startOfLocalMonth(Date.now())));
  const [toStr, setToStr] = useState(() => formatDmy(Date.now()));
  const [appliedRange, setAppliedRange] = useState<{ startMs: number; endMs: number }>(() => ({
    startMs: startOfLocalMonth(Date.now()),
    endMs: new Date().setHours(23, 59, 59, 999),
  }));

  function handleApply(e: React.FormEvent) {
    e.preventDefault();
    const f = parseStrictDmy(fromStr);
    const to = parseStrictDmy(toStr);
    if (!f || !to) {
      toast("Enter valid dates in DD/MM/YYYY format.", "error");
      return;
    }
    if (f.startMs > to.endMs) {
      toast("Start date must be on or before end date.", "error");
      return;
    }
    setAppliedRange({ startMs: f.startMs, endMs: to.endMs });
  }

  const entries = useMemo(() => {
    if (!workspace) return [];
    const customersById = new Map(workspace.customers.map((c) => [c.id, c]));
    const list: HistoryEntry[] = [];

    for (const p of workspace.payments) {
      if (!isRealCollection(p)) continue;
      if (p.date < appliedRange.startMs || p.date > appliedRange.endMs) continue;
      const c = customersById.get(p.customerId);
      list.push({
        id: `pay_${p.id}`,
        date: p.date,
        kind: "collection",
        title: c?.name ?? "Customer",
        subtitle: p.paymentType === "RENEWAL_CLOSURE" ? "Renewal closure" : "Collection",
        amount: p.amount,
        mode: p.type === "PHONE" || p.paymentMode === "PHONE" ? "PHONE" : "CASH",
        isInflow: true,
      });
    }

    for (const l of workspace.loans) {
      if (l.startDate < appliedRange.startMs || l.startDate > appliedRange.endMs) continue;
      const c = customersById.get(l.customerId);
      const { netDisbursement } = calculateProcessingFeeAndNet(l);
      list.push({
        id: `ln_${l.id}`,
        date: l.startDate,
        kind: "disbursement",
        title: c?.name ?? "Customer",
        subtitle: `Loan disbursed (principal ${formatINR(l.principal)})`,
        amount: netDisbursement,
        mode: l.disbursementMode === "PHONE" ? "PHONE" : "CASH",
        isInflow: false,
      });
    }

    for (const e of workspace.expenses) {
      if (e.date < appliedRange.startMs || e.date > appliedRange.endMs) continue;
      list.push({
        id: `exp_${e.id}`,
        date: e.date,
        kind: "expense",
        title: e.description,
        subtitle: "Expense",
        amount: e.amount,
        mode: e.mode,
        isInflow: false,
      });
    }

    for (const inv of workspace.investments) {
      if (inv.date < appliedRange.startMs || inv.date > appliedRange.endMs) continue;
      list.push({
        id: `inv_${inv.id}`,
        date: inv.date,
        kind: "investment",
        title: inv.investorName || "Capital in",
        subtitle: "Investment",
        amount: inv.amount,
        mode: inv.mode,
        isInflow: true,
      });
    }

    return list.sort((a, b) => b.date - a.date);
  }, [workspace, appliedRange]);

  if (!workspace) return null;

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold tracking-tight">{t("historyTitle")}</h1>

      <Card className="p-4">
        <form onSubmit={handleApply} className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end">
          <Field label={t("fromDate")}>
            <input type="text" value={fromStr} onChange={(e) => setFromStr(e.target.value)} placeholder="DD/MM/YYYY" className={inputClass} />
          </Field>
          <Field label={t("toDate")}>
            <input type="text" value={toStr} onChange={(e) => setToStr(e.target.value)} placeholder="DD/MM/YYYY" className={inputClass} />
          </Field>
          <Button type="submit" variant="cash">
            {t("applyFilter")}
          </Button>
        </form>
      </Card>

      <Card className="p-4">
        {entries.length === 0 ? (
          <p className="py-8 text-center text-sm text-[var(--text-muted)]">{t("nothingRecorded")}</p>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {entries.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{item.title}</div>
                  <div className="text-xs text-[var(--text-muted)]">
                    {item.subtitle} · {formatDateTime(item.date)}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div
                    className={`tabular-nums text-sm font-bold ${
                      item.isInflow ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"
                    }`}
                  >
                    {item.isInflow ? "+" : "−"}
                    {formatINR(item.amount)}
                  </div>
                  <Badge tone={item.mode === "PHONE" ? "phonepe" : "cash"}>
                    {item.mode === "PHONE" ? t("phonepe") : t("cash")}
                  </Badge>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
