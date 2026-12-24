"use client";

import React, { useEffect, useMemo, useState } from "react";
import { ImageDown, MessageCircle, Printer } from "lucide-react";
import { useApp } from "./AppProviders";
import { apiFetch } from "@/lib/client/api";
import { Button, Card, Field, inputClass } from "./ui";
import {
  buildAccountStatement,
  formatINR,
  formatShortDate,
  parseStrictYmd,
  startOfLocalMonth,
  toDateInputValue,
} from "@/lib/domain";

export function StatementPanel() {
  const { workspace, lang, toast } = useApp();
  const [fromDate, setFromDate] = useState(() => toDateInputValue(startOfLocalMonth(Date.now())));
  const [toDate, setToDate] = useState(() => toDateInputValue(Date.now()));
  const [villageId, setVillageId] = useState("");
  const [bfInput, setBfInput] = useState("0");
  const [savingBf, setSavingBf] = useState(false);

  useEffect(() => {
    void apiFetch<{ amount: number }>(`/api/balancing-fund?dateKey=${encodeURIComponent(fromDate)}`)
      .then((res) => setBfInput(String(res.amount ?? 0)))
      .catch(() => {});
  }, [fromDate]);

  const statement = useMemo(() => {
    if (!workspace) return null;
    const f = parseStrictYmd(fromDate);
    const to = parseStrictYmd(toDate);
    if (!f || !to) return null;
    return buildAccountStatement({
      startMs: f.startMs,
      endMs: to.endMs,
      villageId: villageId || null,
      balancingFund: Number(bfInput) || 0,
      accountEmail: workspace.profile.email,
      villages: workspace.villages,
      customers: workspace.customers,
      loans: workspace.loans,
      payments: workspace.payments,
      expenses: workspace.expenses,
      investments: workspace.investments,
      periodLabel: `${formatShortDate(f.startMs)} – ${formatShortDate(to.endMs)}`,
    });
  }, [workspace, fromDate, toDate, villageId, bfInput]);

  if (!workspace || !statement) return null;

  const isTe = lang === "te";
  const plainTextLines = [
    isTe ? "కార్తికేయ ఫైనాన్స్ — ఖాతా స్టేట్‌మెంట్" : "Karthikeya Finance — Account Statement",
    `${statement.periodLabel} | ${statement.villageLabel}`,
    statement.accountEmail ? statement.accountEmail : "",
    "--------------------------------",
    `BF = ${formatINR(statement.balancingFund)}`,
    ...(statement.investments.length > 0
      ? [
          ...statement.investments.map((i) => `+ ${i.label}: ${formatINR(i.amount)}`),
          `= Subtotal: ${formatINR(statement.subtotalAfterInvestments)}`,
        ]
      : []),
    ...(statement.collectionsTotal > 0 || statement.disbursementsTotal > 0
      ? [
          `+ ${isTe ? "వసూళ్లు" : "Collections"}: ${formatINR(statement.collectionsTotal)}`,
          `− ${isTe ? "చెల్లింపులు" : "Payments"}: ${formatINR(statement.disbursementsTotal)}`,
          `= Subtotal: ${formatINR(statement.subtotalAfterOps)}`,
        ]
      : []),
    ...statement.expenses.map((e) => `− ${e.label}: ${formatINR(e.amount)}`),
    "--------------------------------",
    statement.hasTransactions
      ? `${isTe ? "మొత్తం" : "Final Total"} = ${formatINR(statement.finalTotal)}`
      : isTe
        ? "ఈ వ్యవధిలో లావాదేవీలు లేవు"
        : "No transactions in this period",
  ].filter(Boolean);

  async function saveBalancingFund() {
    setSavingBf(true);
    try {
      await apiFetch("/api/balancing-fund", {
        method: "POST",
        body: JSON.stringify({ amount: Math.max(0, Number(bfInput) || 0), dateKey: fromDate }),
      });
      toast("Balancing fund saved.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to save BF.", "error");
    } finally {
      setSavingBf(false);
    }
  }

  function downloadJpg() {
    const canvas = document.createElement("canvas");
    const width = 900;
    const lineHeight = 38;
    const height = Math.max(420, 110 + plainTextLines.length * lineHeight);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#1d4ed8";
    ctx.fillRect(0, 0, width, 10);

    ctx.fillStyle = "#0f172a";
    let y = 64;
    plainTextLines.forEach((line, idx) => {
      ctx.font = idx === 0 ? "bold 28px system-ui, sans-serif" : line.startsWith("=") || line.startsWith("Final") || line.startsWith("మొత్తం") ? "bold 20px system-ui, sans-serif" : "18px system-ui, sans-serif";
      ctx.fillText(line, 48, y);
      y += lineHeight;
    });

    const a = document.createElement("a");
    a.download = `karthikeya-statement-${fromDate}-to-${toDate}.jpg`;
    a.href = canvas.toDataURL("image/jpeg", 0.92);
    a.click();
    toast("Statement JPG downloaded.", "success");
  }

  return (
    <Card className="space-y-4 p-4 sm:p-5">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="From">
          <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className={inputClass} />
        </Field>
        <Field label="To">
          <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className={inputClass} />
        </Field>
        <Field label="Village">
          <select value={villageId} onChange={(e) => setVillageId(e.target.value)} className={inputClass}>
            <option value="">All Villages</option>
            {workspace.villages.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </Field>
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <Field label="BF (Balancing Fund)">
              <input type="number" min={0} step="any" value={bfInput} onChange={(e) => setBfInput(e.target.value)} className={inputClass} />
            </Field>
          </div>
          <Button variant="secondary" size="md" disabled={savingBf} onClick={saveBalancingFund}>
            Save
          </Button>
        </div>
      </div>

      {/* Rendered statement preview (zero private wallet openings!) */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4 text-sm">
        <div className="border-b border-[var(--border)] pb-2.5">
          <div className="text-base font-bold">
            {isTe ? "కార్తికేయ ఫైనాన్స్ — ఖాతా స్టేట్‌మెంట్" : "Karthikeya Finance — Account Statement"}
          </div>
          <div className="text-xs text-[var(--text-muted)]">
            {statement.periodLabel} · {statement.villageLabel}
            {statement.accountEmail ? ` · ${statement.accountEmail}` : ""}
          </div>
        </div>

        <div className="mt-3 space-y-1.5 tabular-nums">
          <div className="flex justify-between font-semibold">
            <span>BF</span>
            <span>{formatINR(statement.balancingFund)}</span>
          </div>

          {statement.investments.map((i) => (
            <div key={i.label} className="flex justify-between text-emerald-700 dark:text-emerald-400">
              <span>+ {i.label}</span>
              <span>{formatINR(i.amount)}</span>
            </div>
          ))}
          {statement.investments.length > 0 && (
            <div className="flex justify-between border-t border-dashed border-[var(--border)] pt-1 font-semibold">
              <span>Subtotal</span>
              <span>{formatINR(statement.subtotalAfterInvestments)}</span>
            </div>
          )}

          {(statement.collectionsTotal > 0 || statement.disbursementsTotal > 0) && (
            <>
              <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                <span>+ {isTe ? "వసూళ్లు" : "Collections"}</span>
                <span>{formatINR(statement.collectionsTotal)}</span>
              </div>
              <div className="flex justify-between text-red-600 dark:text-red-400">
                <span>− {isTe ? "చెల్లింపులు" : "Payments"}</span>
                <span>{formatINR(statement.disbursementsTotal)}</span>
              </div>
              <div className="flex justify-between border-t border-dashed border-[var(--border)] pt-1 font-semibold">
                <span>Subtotal</span>
                <span>{formatINR(statement.subtotalAfterOps)}</span>
              </div>
            </>
          )}

          {statement.expenses.map((e) => (
            <div key={e.label} className="flex justify-between text-red-600 dark:text-red-400">
              <span>− {e.label}</span>
              <span>{formatINR(e.amount)}</span>
            </div>
          ))}

          <div className="flex justify-between border-t border-[var(--border)] pt-2 text-base font-extrabold">
            <span>{isTe ? "మొత్తం" : "Final Total"}</span>
            <span>{formatINR(statement.finalTotal)}</span>
          </div>

          {!statement.hasTransactions && (
            <p className="pt-1 text-xs text-[var(--text-muted)]">
              {isTe ? "ఈ వ్యవధిలో లావాదేవీలు లేవు" : "No transactions in this period"}
            </p>
          )}
        </div>
      </div>

      <div className="no-print flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onClick={() => window.print()}>
          <Printer className="h-4 w-4" />
          PDF / Print
        </Button>
        <Button variant="cash" size="sm" onClick={downloadJpg}>
          <ImageDown className="h-4 w-4" />
          JPG Image
        </Button>
        <a
          href={`https://wa.me/?text=${encodeURIComponent(plainTextLines.join("\n"))}`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
        >
          <MessageCircle className="h-4 w-4" />
          WhatsApp
        </a>
      </div>
    </Card>
  );
}
