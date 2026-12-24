"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { useApp } from "./AppProviders";
import { apiFetch } from "@/lib/client/api";
import { Badge, Button, Card, Field, inputClass, Modal } from "./ui";
import {
  formatINR,
  formatShortDate,
  parseStrictYmd,
  projectInvestmentPlan,
  toDateInputValue,
  type InvestmentPlan,
} from "@/lib/domain";

export function InvestmentPlansPanel() {
  const { toast } = useApp();
  const [plans, setPlans] = useState<InvestmentPlan[]>([]);
  const [minReserve, setMinReserve] = useState("0");
  const [saving, setSaving] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [name, setName] = useState("");
  const [balance, setBalance] = useState("0");
  const [contrib, setContrib] = useState("0");
  const [annualReturn, setAnnualReturn] = useState("0");
  const [wStart, setWStart] = useState(() => toDateInputValue(Date.now()));
  const [wAmount, setWAmount] = useState("1000");
  const [minBal, setMinBal] = useState("0");
  const [status, setStatus] = useState<"active" | "paused">("active");

  const load = useCallback(async () => {
    try {
      const [pRes, cRes] = await Promise.all([
        apiFetch<{ plans: InvestmentPlan[] }>("/api/plans"),
        apiFetch<{ minimumCashReserve: number }>("/api/cashflow-settings"),
      ]);
      setPlans(pRes.plans);
      setMinReserve(String(cRes.minimumCashReserve ?? 0));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveReserve() {
    setSaving(true);
    try {
      await apiFetch("/api/cashflow-settings", {
        method: "PATCH",
        body: JSON.stringify({ minimumCashReserve: Math.max(0, Number(minReserve) || 0) }),
      });
      toast("Minimum cash reserve saved.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed.", "error");
    } finally {
      setSaving(false);
    }
  }

  async function createPlan(e: React.FormEvent) {
    e.preventDefault();
    const d = parseStrictYmd(wStart);
    if (!d) return toast("Invalid withdrawal start date.", "error");
    setSaving(true);
    try {
      await apiFetch("/api/plans", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          currentBalance: Number(balance),
          monthlyContribution: Number(contrib),
          annualReturnPercent: Number(annualReturn),
          withdrawalStart: d.startMs,
          monthlyWithdrawal: Number(wAmount),
          endDate: null,
          minimumBalance: Number(minBal),
          notes: "",
          status,
        }),
      });
      setModalOpen(false);
      setName("");
      await load();
      toast("Investment plan added.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Invalid plan fields.", "error");
    } finally {
      setSaving(false);
    }
  }

  async function deletePlan(id: string) {
    if (!confirm("Delete this investment plan?")) return;
    try {
      await apiFetch(`/api/plans/${id}`, { method: "DELETE" });
      await load();
      toast("Plan deleted.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Delete failed.", "error");
    }
  }

  return (
    <div className="space-y-4">
      <Card className="p-4 sm:p-5">
        <h2 className="text-base font-semibold">Minimum cash reserve (for Radar)</h2>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[180px]">
            <Field label="Minimum reserve (₹)">
              <input type="number" min={0} step="any" value={minReserve} onChange={(e) => setMinReserve(e.target.value)} className={inputClass} />
            </Field>
          </div>
          <Button variant="cash" disabled={saving} onClick={saveReserve}>Save reserve</Button>
        </div>
      </Card>

      <Card className="p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Investment plans (forward planner)</h2>
          <Button variant="cash" size="sm" onClick={() => setModalOpen(true)}>
            <Plus className="h-4 w-4" />
            Add plan
          </Button>
        </div>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          Contributions happen before the withdrawal start month. Returns compound monthly (0% when blank). Withdrawals occur once a month and stop before breaching the minimum balance.
        </p>

        {plans.length === 0 ? (
          <p className="py-6 text-center text-sm text-[var(--text-muted)]">No investment plans configured.</p>
        ) : (
          <div className="mt-4 space-y-3">
            {plans.map((plan) => {
              const proj = projectInvestmentPlan(plan);
              return (
                <div key={plan.id} className="rounded-xl border border-[var(--border)] p-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 font-semibold">
                        <span>{plan.name}</span>
                        <Badge tone={proj.sustainable ? "positive" : proj.firstShortfallDate ? "due" : "warning"}>
                          {proj.sustainable ? "Sustainable" : proj.firstShortfallDate ? "Shortfall" : plan.status}
                        </Badge>
                      </div>
                      <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                        Balance {formatINR(plan.currentBalance)} · Return {plan.annualReturnPercent}% · Withdraw {formatINR(plan.monthlyWithdrawal)}/mo
                      </div>
                    </div>
                    <button type="button" onClick={() => void deletePlan(plan.id)} className="rounded-lg p-1.5 text-red-600 hover:bg-red-50">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="mt-2.5 grid grid-cols-2 gap-2 border-t border-[var(--border)] pt-2.5 text-xs sm:grid-cols-4">
                    <div><span className="text-[var(--text-muted)]">At start: </span><strong>{formatINR(proj.balanceAtStart)}</strong></div>
                    <div><span className="text-[var(--text-muted)]">Successful mos: </span><strong>{proj.successfulWithdrawals}</strong></div>
                    <div><span className="text-[var(--text-muted)]">Remaining: </span><strong>{formatINR(proj.remainingBalance)}</strong></div>
                    <div>
                      <span className="text-[var(--text-muted)]">Shortfall: </span>
                      <strong className={proj.firstShortfallDate ? "text-red-600" : ""}>
                        {proj.firstShortfallDate ? formatShortDate(proj.firstShortfallDate) : "None"}
                      </strong>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Add investment plan">
        <form onSubmit={createPlan} className="space-y-3">
          <Field label="Plan name"><input type="text" required value={name} onChange={(e) => setName(e.target.value)} className={inputClass} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Current balance"><input type="number" min={0} required value={balance} onChange={(e) => setBalance(e.target.value)} className={inputClass} /></Field>
            <Field label="Monthly contrib."><input type="number" min={0} value={contrib} onChange={(e) => setContrib(e.target.value)} className={inputClass} /></Field>
            <Field label="Annual return %"><input type="number" min={-99} max={100} step="any" value={annualReturn} onChange={(e) => setAnnualReturn(e.target.value)} className={inputClass} /></Field>
            <Field label="Minimum balance"><input type="number" min={0} value={minBal} onChange={(e) => setMinBal(e.target.value)} className={inputClass} /></Field>
            <Field label="Withdrawal start"><input type="date" required value={wStart} onChange={(e) => setWStart(e.target.value)} className={inputClass} /></Field>
            <Field label="Monthly withdrawal"><input type="number" min={1} required value={wAmount} onChange={(e) => setWAmount(e.target.value)} className={inputClass} /></Field>
          </div>
          <Field label="Status">
            <select value={status} onChange={(e) => setStatus(e.target.value as "active" | "paused")} className={inputClass}>
              <option value="active">Active</option>
              <option value="paused">Paused</option>
            </select>
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" variant="cash" disabled={saving}>Save</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
