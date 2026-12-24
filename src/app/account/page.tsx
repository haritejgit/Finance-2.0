"use client";

import React, { useEffect, useState } from "react";
import { Banknote, Lock, Pencil, Plus, Smartphone, Trash2, TrendingUp } from "lucide-react";
import { useApp } from "@/components/AppProviders";
import { apiFetch } from "@/lib/client/api";
import { Badge, Button, Card, Field, inputClass, Modal } from "@/components/ui";
import { StatementPanel } from "@/components/StatementPanel";
import { InvestmentPlansPanel } from "@/components/InvestmentPlansPanel";
import { formatINR, formatShortDate, parseStrictYmd, toDateInputValue } from "@/lib/domain";
import type { Expense, Investment, PaymentMode } from "@/lib/domain/types";

type AccountTab = "summary" | "statement" | "plans" | "investments" | "expenses" | "notes";

export default function AccountPage() {
  const { workspace, t, refreshWorkspace, toast } = useApp();
  const [tab, setTab] = useState<AccountTab>("summary");

  // Wallet opening snapshot
  const [openCash, setOpenCash] = useState("0");
  const [openPhone, setOpenPhone] = useState("0");
  const [openDate, setOpenDate] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  // Expense modal
  const [expModalOpen, setExpModalOpen] = useState(false);
  const [editingExp, setEditingExp] = useState<Expense | null>(null);
  const [expAmount, setExpAmount] = useState("");
  const [expDesc, setExpDesc] = useState("");
  const [expDate, setExpDate] = useState(() => toDateInputValue(Date.now()));
  const [expMode, setExpMode] = useState<PaymentMode>("CASH");

  // Investment modal
  const [invModalOpen, setInvModalOpen] = useState(false);
  const [editingInv, setEditingInv] = useState<Investment | null>(null);
  const [invAmount, setInvAmount] = useState("");
  const [invName, setInvName] = useState("");
  const [invDate, setInvDate] = useState(() => toDateInputValue(Date.now()));
  const [invMode, setInvMode] = useState<PaymentMode>("CASH");

  useEffect(() => {
    if (!workspace?.privateSettings) return;
    setOpenCash(String(workspace.privateSettings.cashOpeningBalance));
    setOpenPhone(String(workspace.privateSettings.phonepeOpeningBalance));
    setOpenDate(
      workspace.privateSettings.walletOpeningDate
        ? toDateInputValue(workspace.privateSettings.walletOpeningDate)
        : ""
    );
    setNotes(workspace.privateSettings.accountNotes ?? "");
  }, [workspace?.privateSettings]);

  if (!workspace) return null;

  if (workspace.profile.role !== "owner" || !workspace.wallets) {
    return (
      <Card className="p-8 text-center">
        <Lock className="mx-auto mb-3 h-8 w-8 text-[var(--text-muted)]" />
        <h1 className="text-lg font-semibold">Owner only</h1>
        <p className="mt-1 text-sm text-[var(--text-muted)]">
          Wallet opening balances, expenses, investments, and private notes are visible only to the account owner.
        </p>
      </Card>
    );
  }

  const wallets = workspace.wallets;

  async function saveSnapshot(e: React.FormEvent) {
    e.preventDefault();
    const cashVal = Number(openCash);
    const phoneVal = Number(openPhone);
    if (!Number.isFinite(cashVal) || cashVal < 0 || !Number.isFinite(phoneVal) || phoneVal < 0) {
      toast("Opening balances must be 0 or greater.", "error");
      return;
    }
    let openingTs: number | null = null;
    if (openDate.trim()) {
      const parsed = parseStrictYmd(openDate);
      if (!parsed) {
        toast("Enter a valid opening date.", "error");
        return;
      }
      openingTs = parsed.startMs;
    }
    setSaving(true);
    try {
      await apiFetch("/api/account/settings", {
        method: "PATCH",
        body: JSON.stringify({
          wallets: {
            cashOpeningBalance: cashVal,
            phonepeOpeningBalance: phoneVal,
            walletOpeningDate: openingTs,
          },
        }),
      });
      await refreshWorkspace();
      toast("Wallet opening snapshot saved.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Save failed.", "error");
    } finally {
      setSaving(false);
    }
  }

  async function saveNotes() {
    setSaving(true);
    try {
      await apiFetch("/api/account/settings", {
        method: "PATCH",
        body: JSON.stringify({ accountNotes: notes }),
      });
      await refreshWorkspace();
      toast("Private notes saved.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to save notes.", "error");
    } finally {
      setSaving(false);
    }
  }

  async function saveExpense(e: React.FormEvent) {
    e.preventDefault();
    const d = parseStrictYmd(expDate);
    if (!d) return toast("Invalid date.", "error");
    setSaving(true);
    try {
      const payload = {
        amount: Number(expAmount),
        description: expDesc.trim(),
        date: d.startMs + 12 * 3600 * 1000,
        mode: expMode,
      };
      if (editingExp) {
        await apiFetch(`/api/expenses/${editingExp.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      } else {
        await apiFetch("/api/expenses", { method: "POST", body: JSON.stringify(payload) });
      }
      setExpModalOpen(false);
      await refreshWorkspace();
      toast(editingExp ? "Expense updated." : "Expense added.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed.", "error");
    } finally {
      setSaving(false);
    }
  }

  async function deleteExpense(id: string) {
    if (!confirm("Delete this expense?")) return;
    try {
      await apiFetch(`/api/expenses/${id}`, { method: "DELETE" });
      await refreshWorkspace();
      toast("Expense deleted.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Delete failed.", "error");
    }
  }

  async function saveInvestment(e: React.FormEvent) {
    e.preventDefault();
    const d = parseStrictYmd(invDate);
    if (!d) return toast("Invalid date.", "error");
    setSaving(true);
    try {
      const payload = {
        amount: Number(invAmount),
        investorName: invName.trim(),
        date: d.startMs + 12 * 3600 * 1000,
        mode: invMode,
      };
      if (editingInv) {
        await apiFetch(`/api/investments/${editingInv.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      } else {
        await apiFetch("/api/investments", { method: "POST", body: JSON.stringify(payload) });
      }
      setInvModalOpen(false);
      await refreshWorkspace();
      toast(editingInv ? "Investment updated." : "Investment added.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed.", "error");
    } finally {
      setSaving(false);
    }
  }

  async function deleteInvestment(id: string) {
    if (!confirm("Delete this investment entry?")) return;
    try {
      await apiFetch(`/api/investments/${id}`, { method: "DELETE" });
      await refreshWorkspace();
      toast("Investment deleted.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Delete failed.", "error");
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold tracking-tight">{t("accountTitle")}</h1>
        <Badge tone="warning">
          <Lock className="h-3 w-3" />
          {t("privateBadge")}
        </Badge>
      </div>

      {/* Live Wallets */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Card className="border-blue-200 bg-blue-50/40 p-4 dark:border-blue-900/40 dark:bg-blue-950/20">
          <div className="flex items-center justify-between text-sm font-medium text-blue-700 dark:text-blue-300">
            <span className="flex items-center gap-2"><Banknote className="h-4.5 w-4.5" />{t("cashWallet")}</span>
          </div>
          <div className="tabular-nums mt-2 text-2xl font-extrabold text-blue-700 dark:text-blue-300">
            {formatINR(wallets.cash.current)}
          </div>
          <div className="mt-3 space-y-1 border-t border-blue-200/70 pt-2.5 text-xs dark:border-blue-900/40">
            <div className="flex justify-between"><span>{t("opening")}</span><span className="tabular-nums">{formatINR(wallets.cash.opening)}</span></div>
            <div className="flex justify-between text-emerald-700 dark:text-emerald-400"><span>+ {t("collections")}</span><span className="tabular-nums">{formatINR(wallets.cash.collections)}</span></div>
            <div className="flex justify-between text-emerald-700 dark:text-emerald-400"><span>+ {t("investments")}</span><span className="tabular-nums">{formatINR(wallets.cash.investments)}</span></div>
            <div className="flex justify-between text-red-600 dark:text-red-400"><span>− {t("disbursed")} (net)</span><span className="tabular-nums">{formatINR(wallets.cash.disbursements)}</span></div>
            <div className="flex justify-between text-red-600 dark:text-red-400"><span>− {t("expenses")}</span><span className="tabular-nums">{formatINR(wallets.cash.expenses)}</span></div>
          </div>
        </Card>

        <Card className="border-violet-200 bg-violet-50/40 p-4 dark:border-violet-900/40 dark:bg-violet-950/20">
          <div className="flex items-center justify-between text-sm font-medium text-violet-700 dark:text-violet-300">
            <span className="flex items-center gap-2"><Smartphone className="h-4.5 w-4.5" />{t("phonepeWallet")}</span>
          </div>
          <div className="tabular-nums mt-2 text-2xl font-extrabold text-violet-700 dark:text-violet-300">
            {formatINR(wallets.phone.current)}
          </div>
          <div className="mt-3 space-y-1 border-t border-violet-200/70 pt-2.5 text-xs dark:border-violet-900/40">
            <div className="flex justify-between"><span>{t("opening")}</span><span className="tabular-nums">{formatINR(wallets.phone.opening)}</span></div>
            <div className="flex justify-between text-emerald-700 dark:text-emerald-400"><span>+ {t("collections")}</span><span className="tabular-nums">{formatINR(wallets.phone.collections)}</span></div>
            <div className="flex justify-between text-emerald-700 dark:text-emerald-400"><span>+ {t("investments")}</span><span className="tabular-nums">{formatINR(wallets.phone.investments)}</span></div>
            <div className="flex justify-between text-red-600 dark:text-red-400"><span>− {t("disbursed")} (net)</span><span className="tabular-nums">{formatINR(wallets.phone.disbursements)}</span></div>
            <div className="flex justify-between text-red-600 dark:text-red-400"><span>− {t("expenses")}</span><span className="tabular-nums">{formatINR(wallets.phone.expenses)}</span></div>
          </div>
        </Card>

        <Card className="flex flex-col justify-between border-emerald-200 bg-emerald-50/40 p-4 dark:border-emerald-900/40 dark:bg-emerald-950/20">
          <div>
            <div className="flex items-center gap-2 text-sm font-medium text-emerald-700 dark:text-emerald-300">
              <TrendingUp className="h-4.5 w-4.5" />
              {t("totalAvailable")}
            </div>
            <div className="tabular-nums mt-2 text-3xl font-extrabold text-emerald-700 dark:text-emerald-300">
              {formatINR(wallets.totalAvailable)}
            </div>
          </div>
          <p className="mt-3 text-xs text-[var(--text-muted)]">
            {wallets.openingDate
              ? `Counting movements on or after ${formatShortDate(wallets.openingDate)}.`
              : "No opening date set — counting all history."}
            {" "}Receivables are never added to cash.
          </p>
        </Card>
      </div>

      {/* Tabs */}
      <div className="no-scrollbar flex gap-1.5 overflow-x-auto rounded-2xl bg-[var(--surface-muted)] p-1.5">
        {(
          [
            { id: "summary", label: t("openingSnapshot") },
            { id: "statement", label: "Statement" },
            { id: "plans", label: "Plans & Reserve" },
            { id: "investments", label: t("investments") },
            { id: "expenses", label: t("expenses") },
            { id: "notes", label: t("privateNotes") },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`shrink-0 rounded-xl px-4 py-2 text-xs font-semibold transition-colors ${
              tab === item.id ? "bg-[var(--surface)] text-[var(--text)] shadow-xs" : "text-[var(--text-muted)]"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Period Statement Tab */}
      {tab === "statement" && <StatementPanel />}

      {/* Investment Plans & Minimum Reserve Tab */}
      {tab === "plans" && <InvestmentPlansPanel />}

      {/* Opening Snapshot Tab */}
      {tab === "summary" && (
        <Card className="p-5">
          <h2 className="text-base font-semibold">{t("openingSnapshot")}</h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Set your opening balances and effective date. Wallets ignore loans, payments, expenses, and investments dated before this date. Never included in reports or customer exports.
          </p>
          <form onSubmit={saveSnapshot} className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label={t("openingCash")}>
              <input type="number" min={0} step="any" value={openCash} onChange={(e) => setOpenCash(e.target.value)} className={inputClass} />
            </Field>
            <Field label={t("openingPhonepe")}>
              <input type="number" min={0} step="any" value={openPhone} onChange={(e) => setOpenPhone(e.target.value)} className={inputClass} />
            </Field>
            <Field label={t("openingDate")}>
              <input type="date" value={openDate} onChange={(e) => setOpenDate(e.target.value)} className={inputClass} />
            </Field>
            <div className="sm:col-span-3 flex justify-end">
              <Button type="submit" variant="cash" disabled={saving}>
                {saving ? t("loading") : t("save")}
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* Investments Tab */}
      {tab === "investments" && (
        <Card className="p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">{t("investments")}</h2>
            <Button
              variant="cash"
              size="sm"
              onClick={() => {
                setEditingInv(null);
                setInvAmount("");
                setInvName("");
                setInvDate(toDateInputValue(Date.now()));
                setInvMode("CASH");
                setInvModalOpen(true);
              }}
            >
              <Plus className="h-4 w-4" />
              {t("addInvestment")}
            </Button>
          </div>
          {workspace.investments.length === 0 ? (
            <p className="py-8 text-center text-sm text-[var(--text-muted)]">{t("nothingRecorded")}</p>
          ) : (
            <div className="mt-4 divide-y divide-[var(--border)]">
              {workspace.investments.map((inv) => (
                <div key={inv.id} className="flex items-center justify-between gap-3 py-3">
                  <div>
                    <div className="font-medium">{inv.investorName || "Capital in"}</div>
                    <div className="text-xs text-[var(--text-muted)]">{formatShortDate(inv.date)}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="tabular-nums font-bold text-emerald-600 dark:text-emerald-400">
                      +{formatINR(inv.amount)}
                    </span>
                    <Badge tone={inv.mode === "PHONE" ? "phonepe" : "cash"}>{inv.mode === "PHONE" ? t("phonepe") : t("cash")}</Badge>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingInv(inv);
                        setInvAmount(String(inv.amount));
                        setInvName(inv.investorName);
                        setInvDate(toDateInputValue(inv.date));
                        setInvMode(inv.mode);
                        setInvModalOpen(true);
                      }}
                      className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteInvestment(inv.id)}
                      className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-red-50 hover:text-red-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Expenses Tab */}
      {tab === "expenses" && (
        <Card className="p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">{t("expenses")}</h2>
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                setEditingExp(null);
                setExpAmount("");
                setExpDesc("");
                setExpDate(toDateInputValue(Date.now()));
                setExpMode("CASH");
                setExpModalOpen(true);
              }}
            >
              <Plus className="h-4 w-4" />
              {t("addExpense")}
            </Button>
          </div>
          {workspace.expenses.length === 0 ? (
            <p className="py-8 text-center text-sm text-[var(--text-muted)]">{t("nothingRecorded")}</p>
          ) : (
            <div className="mt-4 divide-y divide-[var(--border)]">
              {workspace.expenses.map((exp) => (
                <div key={exp.id} className="flex items-center justify-between gap-3 py-3">
                  <div>
                    <div className="font-medium">{exp.description}</div>
                    <div className="text-xs text-[var(--text-muted)]">{formatShortDate(exp.date)}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="tabular-nums font-bold text-red-600 dark:text-red-400">
                      −{formatINR(exp.amount)}
                    </span>
                    <Badge tone={exp.mode === "PHONE" ? "phonepe" : "cash"}>{exp.mode === "PHONE" ? t("phonepe") : t("cash")}</Badge>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingExp(exp);
                        setExpAmount(String(exp.amount));
                        setExpDesc(exp.description);
                        setExpDate(toDateInputValue(exp.date));
                        setExpMode(exp.mode);
                        setExpModalOpen(true);
                      }}
                      className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteExpense(exp.id)}
                      className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-red-50 hover:text-red-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Private Notes Tab */}
      {tab === "notes" && (
        <Card className="space-y-3 p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">{t("privateNotes")}</h2>
            <span className="text-xs text-[var(--text-muted)]">{notes.length} / 20,000</span>
          </div>
          <textarea
            rows={8}
            maxLength={20000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Private notes (never exported)…"
            className={inputClass}
          />
          <div className="flex justify-end">
            <Button variant="cash" onClick={saveNotes} disabled={saving}>
              {saving ? t("loading") : t("save")}
            </Button>
          </div>
        </Card>
      )}

      {/* Expense Modal */}
      <Modal open={expModalOpen} onClose={() => setExpModalOpen(false)} title={editingExp ? "Edit expense" : t("addExpense")}>
        <form onSubmit={saveExpense} className="space-y-4">
          <Field label={t("description")}>
            <input type="text" required maxLength={500} value={expDesc} onChange={(e) => setExpDesc(e.target.value)} className={inputClass} />
          </Field>
          <Field label="Amount">
            <input type="number" required min={1} step="any" value={expAmount} onChange={(e) => setExpAmount(e.target.value)} className={inputClass} />
          </Field>
          <Field label="Date">
            <input type="date" required value={expDate} onChange={(e) => setExpDate(e.target.value)} className={inputClass} />
          </Field>
          <Field label="Mode">
            <select value={expMode} onChange={(e) => setExpMode(e.target.value as PaymentMode)} className={inputClass}>
              <option value="CASH">{t("cash")}</option>
              <option value="PHONE">{t("phonepe")}</option>
            </select>
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setExpModalOpen(false)}>{t("cancel")}</Button>
            <Button type="submit" variant="danger" disabled={saving}>{t("save")}</Button>
          </div>
        </form>
      </Modal>

      {/* Investment Modal */}
      <Modal open={invModalOpen} onClose={() => setInvModalOpen(false)} title={editingInv ? "Edit investment" : t("addInvestment")}>
        <form onSubmit={saveInvestment} className="space-y-4">
          <Field label={t("investorName")}>
            <input type="text" maxLength={160} value={invName} onChange={(e) => setInvName(e.target.value)} className={inputClass} />
          </Field>
          <Field label="Amount">
            <input type="number" required min={1} step="any" value={invAmount} onChange={(e) => setInvAmount(e.target.value)} className={inputClass} />
          </Field>
          <Field label="Date">
            <input type="date" required value={invDate} onChange={(e) => setInvDate(e.target.value)} className={inputClass} />
          </Field>
          <Field label="Mode">
            <select value={invMode} onChange={(e) => setInvMode(e.target.value as PaymentMode)} className={inputClass}>
              <option value="CASH">{t("cash")}</option>
              <option value="PHONE">{t("phonepe")}</option>
            </select>
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setInvModalOpen(false)}>{t("cancel")}</Button>
            <Button type="submit" variant="cash" disabled={saving}>{t("save")}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
