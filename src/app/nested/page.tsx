"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Check, Pencil, Plus, Trash2, UserPlus, Users, XCircle } from "lucide-react";
import { useApp } from "@/components/AppProviders";
import { apiFetch } from "@/lib/client/api";
import { Badge, Button, Card, Field, inputClass, Modal } from "@/components/ui";
import { formatINR, formatShortDate, parseStrictYmd, toDateInputValue } from "@/lib/domain";

interface NestedAccountItem {
  id: string;
  email: string;
  label: string;
  openingFund: number;
  active: boolean;
  createdAt: number;
}

interface StagingItem {
  id: string;
  nestedUserId: string;
  accountLabel: string;
  customerId: string;
  customerName: string;
  amount: number;
  date: number;
  type: string;
  notes: string;
}

interface TempCustomerItem {
  id: string;
  name: string;
  phone: string;
  villageId: string;
  principal: number;
  realCustomerId: string | null;
}

interface StagingExpenseItem {
  id: string;
  accountLabel: string;
  amount: number;
  date: number;
  note: string;
}

export default function NestedPage() {
  const { workspace, t, refreshWorkspace, toast } = useApp();
  const isOwner = workspace?.profile.role === "owner";

  const [accounts, setAccounts] = useState<NestedAccountItem[]>([]);
  const [staging, setStaging] = useState<StagingItem[]>([]);
  const [tempCustomers, setTempCustomers] = useState<TempCustomerItem[]>([]);
  const [stagingExpenses, setStagingExpenses] = useState<StagingExpenseItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  // Owner: Create collector
  const [addAcctOpen, setAddAcctOpen] = useState(false);
  const [acctEmail, setAcctEmail] = useState("");
  const [acctPass, setAcctPass] = useState("");
  const [acctLabel, setAcctLabel] = useState("Vacation Cover");
  const [acctFund, setAcctFund] = useState("0");

  // Collector: Staging entry form
  const [stgOpen, setStgOpen] = useState(false);
  const [stgCustId, setStgCustId] = useState("");
  const [stgType, setStgType] = useState<"payment" | "DUE" | "RENEWAL_CLOSURE" | "RENEWAL_DISBURSEMENT">("payment");
  const [stgAmount, setStgAmount] = useState("");
  const [stgDate, setStgDate] = useState(() => toDateInputValue(Date.now()));
  const [stgNotes, setStgNotes] = useState("");

  // Collector: Temp customer
  const [tempOpen, setTempOpen] = useState(false);
  const [tempVillageId, setTempVillageId] = useState("");
  const [tempName, setTempName] = useState("");
  const [tempPhone, setTempPhone] = useState("");
  const [tempPrincipal, setTempPrincipal] = useState("");
  const [tempMode, setTempMode] = useState<"CASH" | "PHONE">("CASH");

  // Collector: Staging expense
  const [expOpen, setExpOpen] = useState(false);
  const [expAmt, setExpAmt] = useState("");
  const [expNote, setExpNote] = useState("");

  // Owner: Edit staging row / expense
  const [editStg, setEditStg] = useState<StagingItem | null>(null);
  const [editStgAmt, setEditStgAmt] = useState("");
  const [editStgNotes, setEditStgNotes] = useState("");

  const [editExp, setEditExp] = useState<StagingExpenseItem | null>(null);
  const [editExpAmt, setEditExpAmt] = useState("");
  const [editExpNote, setEditExpNote] = useState("");

  const loadAll = useCallback(async () => {
    try {
      const [sRes, tRes, eRes, aRes] = await Promise.all([
        apiFetch<{ items: StagingItem[] }>("/api/nested/staging"),
        apiFetch<{ tempCustomers: TempCustomerItem[] }>("/api/nested/temp-customers"),
        apiFetch<{ expenses: StagingExpenseItem[] }>("/api/nested/expenses"),
        isOwner ? apiFetch<{ accounts: NestedAccountItem[] }>("/api/nested/accounts") : Promise.resolve({ accounts: [] }),
      ]);
      setStaging(sRes.items);
      setTempCustomers(tRes.tempCustomers);
      setStagingExpenses(eRes.expenses);
      setAccounts(aRes.accounts);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to load staging data.", "error");
    }
  }, [isOwner, toast]);

  useEffect(() => {
    if (workspace) void loadAll();
  }, [workspace, loadAll]);

  if (!workspace) return null;

  async function handleCreateAccount(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await apiFetch("/api/nested/accounts", {
        method: "POST",
        body: JSON.stringify({
          email: acctEmail.trim(),
          password: acctPass,
          label: acctLabel.trim() || "Vacation Cover",
          openingFund: Number(acctFund) || 0,
        }),
      });
      setAddAcctOpen(false);
      setAcctEmail("");
      setAcctPass("");
      await loadAll();
      toast("Nested collector created.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Create failed.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(acct: NestedAccountItem) {
    try {
      await apiFetch(`/api/nested/accounts/${acct.id}`, {
        method: "PATCH",
        body: JSON.stringify({ active: !acct.active }),
      });
      await loadAll();
      toast(acct.active ? "Collector deactivated." : "Collector reactivated.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed.", "error");
    }
  }

  async function deleteAccount(acct: NestedAccountItem) {
    if (!confirm(`Delete collector account ${acct.label}?`)) return;
    try {
      await apiFetch(`/api/nested/accounts/${acct.id}`, { method: "DELETE" });
      await loadAll();
      toast("Collector deleted.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed.", "error");
    }
  }

  async function acceptSelected() {
    const ids = [...selectedIds];
    if (ids.length === 0) return toast("Select at least one staging row.", "error");
    setBusy(true);
    try {
      const res = await apiFetch<{ processed: number; skipped: number }>("/api/nested/staging/export", {
        method: "POST",
        body: JSON.stringify({ ids }),
      });
      setSelectedIds(new Set());
      await loadAll();
      await refreshWorkspace();
      toast(`Accepted ${res.processed} row(s), skipped ${res.skipped}.`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Export failed.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function discardRow(id: string) {
    if (!confirm("Discard this staging row?")) return;
    try {
      await apiFetch(`/api/nested/staging/${id}`, { method: "DELETE" });
      await loadAll();
      toast("Discarded.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Discard failed.", "error");
    }
  }

  async function saveEditStaging(e: React.FormEvent) {
    e.preventDefault();
    if (!editStg) return;
    setBusy(true);
    try {
      await apiFetch(`/api/nested/staging/${editStg.id}`, {
        method: "PATCH",
        body: JSON.stringify({ amount: Number(editStgAmt), notes: editStgNotes.trim() }),
      });
      setEditStg(null);
      await loadAll();
      toast("Staging row updated.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Update failed.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function saveEditStagingExp(e: React.FormEvent) {
    e.preventDefault();
    if (!editExp) return;
    setBusy(true);
    try {
      await apiFetch(`/api/nested/expenses/${editExp.id}`, {
        method: "PATCH",
        body: JSON.stringify({ amount: Number(editExpAmt), note: editExpNote.trim() }),
      });
      setEditExp(null);
      await loadAll();
      toast("Staging expense updated.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Update failed.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function deleteStagingExp(id: string) {
    if (!confirm("Delete this staging expense?")) return;
    try {
      await apiFetch(`/api/nested/expenses/${id}`, { method: "DELETE" });
      await loadAll();
      toast("Staging expense deleted.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Delete failed.", "error");
    }
  }

  async function handleAddStaging(e: React.FormEvent) {
    e.preventDefault();
    const d = parseStrictYmd(stgDate);
    if (!d) return toast("Invalid date.", "error");
    const realCust = workspace?.customers.find((c) => c.id === stgCustId);
    const tempCust = tempCustomers.find((c) => c.id === stgCustId);
    setBusy(true);
    try {
      await apiFetch("/api/nested/staging", {
        method: "POST",
        body: JSON.stringify({
          customerId: stgCustId,
          customerName: realCust?.name ?? tempCust?.name ?? "",
          amount: stgType === "DUE" ? 0 : Number(stgAmount),
          date: d.startMs + 12 * 3600 * 1000,
          type: stgType,
          notes: stgNotes.trim(),
        }),
      });
      setStgOpen(false);
      await loadAll();
      toast("Recorded in staging (awaits owner acceptance).", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateTemp(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await apiFetch("/api/nested/temp-customers", {
        method: "POST",
        body: JSON.stringify({
          villageId: tempVillageId,
          name: tempName.trim(),
          phone: tempPhone.trim(),
          principal: Number(tempPrincipal),
          disbursementMode: tempMode,
          processingFeeCharged: true,
        }),
      });
      setTempOpen(false);
      setTempName("");
      setTempPhone("");
      setTempPrincipal("");
      await loadAll();
      toast("Temporary customer saved.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function handleAddExp(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await apiFetch("/api/nested/expenses", {
        method: "POST",
        body: JSON.stringify({
          amount: Number(expAmt),
          date: Date.now(),
          note: expNote.trim(),
        }),
      });
      setExpOpen(false);
      setExpAmt("");
      setExpNote("");
      await loadAll();
      toast("Staging expense added.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed.", "error");
    } finally {
      setBusy(false);
    }
  }

  // Group staging rows by collector label
  const grouped = new Map<string, StagingItem[]>();
  for (const item of staging) {
    const key = item.accountLabel || "Nested Account";
    const list = grouped.get(key) ?? [];
    list.push(item);
    grouped.set(key, list);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Users className="h-6 w-6 text-violet-600 dark:text-violet-400" />
          <h1 className="text-2xl font-bold tracking-tight">
            {isOwner ? "Nested collectors & staging" : "Collector staging"}
          </h1>
        </div>

        {isOwner ? (
          <Button variant="phonepe" size="sm" onClick={() => setAddAcctOpen(true)}>
            <UserPlus className="h-4 w-4" />
            Add collector
          </Button>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button variant="cash" size="sm" onClick={() => setStgOpen(true)}>
              <Plus className="h-4 w-4" />
              Stage entry
            </Button>
            <Button variant="phonepe" size="sm" onClick={() => { setTempVillageId(workspace.villages[0]?.id ?? ""); setTempOpen(true); }}>
              <UserPlus className="h-4 w-4" />
              Temp customer
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setExpOpen(true)}>
              Expense
            </Button>
          </div>
        )}
      </div>

      {/* Owner: Collector Accounts */}
      {isOwner && (
        <Card className="p-4 sm:p-5">
          <h2 className="text-base font-semibold">Collector accounts</h2>
          {accounts.length === 0 ? (
            <p className="py-5 text-center text-sm text-[var(--text-muted)]">No nested collector accounts yet.</p>
          ) : (
            <div className="mt-3 divide-y divide-[var(--border)]">
              {accounts.map((a) => (
                <div key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <div className="flex items-center gap-2 font-medium">
                      <span>{a.label}</span>
                      <Badge tone={a.active ? "positive" : "due"}>{a.active ? "Active" : "Deactivated"}</Badge>
                    </div>
                    <div className="text-xs text-[var(--text-muted)]">
                      {a.email} · Opening fund {formatINR(a.openingFund)}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <Button variant="secondary" size="sm" onClick={() => void toggleActive(a)}>
                      {a.active ? "Deactivate" : "Reactivate"}
                    </Button>
                    <Button variant="ghost" size="sm" className="text-red-600" onClick={() => void deleteAccount(a)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Unexported Staging Rows */}
      <Card className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold">Unexported staging activity ({staging.length})</h2>
          {isOwner && staging.length > 0 && (
            <Button variant="cash" size="sm" disabled={busy || selectedIds.size === 0} onClick={acceptSelected}>
              <Check className="h-4 w-4" />
              Accept selected ({selectedIds.size})
            </Button>
          )}
        </div>
        {staging.length === 0 ? (
          <p className="py-6 text-center text-sm text-[var(--text-muted)]">No pending staging items.</p>
        ) : (
          <div className="mt-4 space-y-4">
            {[...grouped.entries()].map(([label, items]) => (
              <div key={label} className="rounded-xl border border-[var(--border)] p-3">
                <div className="mb-2 text-xs font-semibold uppercase text-[var(--text-muted)]">{label}</div>
                <div className="divide-y divide-[var(--border)]">
                  {items.map((item) => {
                    const checked = selectedIds.has(item.id);
                    return (
                      <div key={item.id} className="flex items-center justify-between gap-3 py-2.5">
                        <div className="flex min-w-0 items-center gap-3">
                          {isOwner && (
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setSelectedIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(item.id)) next.delete(item.id);
                                  else next.add(item.id);
                                  return next;
                                })
                              }
                              className="h-4.5 w-4.5 rounded accent-blue-600"
                            />
                          )}
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium">{item.customerName || item.customerId}</div>
                            <div className="text-xs text-[var(--text-muted)]">
                              {item.type} · {formatShortDate(item.date)}
                              {item.notes ? ` · ${item.notes}` : ""}
                            </div>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <span className="mr-1 tabular-nums text-sm font-bold">{formatINR(item.amount)}</span>
                          {isOwner && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditStg(item);
                                  setEditStgAmt(String(item.amount));
                                  setEditStgNotes(item.notes);
                                }}
                                className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
                                aria-label="Edit staging row"
                              >
                                <Pencil className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void discardRow(item.id)}
                                className="rounded-lg p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                                aria-label="Discard"
                              >
                                <XCircle className="h-4 w-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Staging Expenses */}
      {stagingExpenses.length > 0 && (
        <Card className="p-4 sm:p-5">
          <h2 className="text-base font-semibold">Recent staging expenses</h2>
          <div className="mt-3 divide-y divide-[var(--border)]">
            {stagingExpenses.map((e) => (
              <div key={e.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <div>
                  <div className="font-medium">{e.note || "Expense"}</div>
                  <div className="text-xs text-[var(--text-muted)]">{e.accountLabel} · {formatShortDate(e.date)}</div>
                </div>
                <div className="flex items-center gap-1">
                  <span className="mr-1 tabular-nums font-bold text-red-600">{formatINR(e.amount)}</span>
                  {isOwner && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setEditExp(e);
                          setEditExpAmt(String(e.amount));
                          setEditExpNote(e.note);
                        }}
                        className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
                        aria-label="Edit staging expense"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteStagingExp(e.id)}
                        className="rounded-lg p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                        aria-label="Delete staging expense"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Owner: Add collector modal */}
      <Modal open={addAcctOpen} onClose={() => setAddAcctOpen(false)} title="Create nested collector">
        <form onSubmit={handleCreateAccount} className="space-y-4">
          <Field label="Label"><input type="text" value={acctLabel} onChange={(e) => setAcctLabel(e.target.value)} className={inputClass} /></Field>
          <Field label="Email"><input type="email" required value={acctEmail} onChange={(e) => setAcctEmail(e.target.value)} className={inputClass} /></Field>
          <Field label="Password"><input type="password" required minLength={6} value={acctPass} onChange={(e) => setAcctPass(e.target.value)} className={inputClass} /></Field>
          <Field label="Opening balancing fund"><input type="number" min={0} step="any" value={acctFund} onChange={(e) => setAcctFund(e.target.value)} className={inputClass} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setAddAcctOpen(false)}>{t("cancel")}</Button>
            <Button type="submit" variant="phonepe" disabled={busy}>Create</Button>
          </div>
        </form>
      </Modal>

      {/* Collector: Stage entry */}
      <Modal open={stgOpen} onClose={() => setStgOpen(false)} title="Record staging entry">
        <form onSubmit={handleAddStaging} className="space-y-4">
          <Field label="Customer">
            <select required value={stgCustId} onChange={(e) => setStgCustId(e.target.value)} className={inputClass}>
              <option value="">Choose customer…</option>
              {workspace.customers.filter((c) => !c.isBlockedTombstone).map((c) => (
                <option key={c.id} value={c.id}>{c.name} ({c.phone})</option>
              ))}
              {tempCustomers.map((tc) => (
                <option key={tc.id} value={tc.id}>[Temp] {tc.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Type">
            <select value={stgType} onChange={(e) => setStgType(e.target.value as typeof stgType)} className={inputClass}>
              <option value="payment">Payment</option>
              <option value="DUE">DUE</option>
              <option value="RENEWAL_CLOSURE">Renewal closure</option>
              <option value="RENEWAL_DISBURSEMENT">Renewal disbursement</option>
            </select>
          </Field>
          {stgType !== "DUE" && (
            <Field label="Amount"><input type="number" required min={1} value={stgAmount} onChange={(e) => setStgAmount(e.target.value)} className={inputClass} /></Field>
          )}
          <Field label="Date"><input type="date" required value={stgDate} onChange={(e) => setStgDate(e.target.value)} className={inputClass} /></Field>
          <Field label="Notes (include 'PhonePe' if PhonePe)"><input type="text" maxLength={1000} value={stgNotes} onChange={(e) => setStgNotes(e.target.value)} className={inputClass} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setStgOpen(false)}>{t("cancel")}</Button>
            <Button type="submit" variant="cash" disabled={busy}>Stage</Button>
          </div>
        </form>
      </Modal>

      {/* Collector: Temp customer */}
      <Modal open={tempOpen} onClose={() => setTempOpen(false)} title="Temporary customer">
        <form onSubmit={handleCreateTemp} className="space-y-4">
          <Field label="Village">
            <select required value={tempVillageId} onChange={(e) => setTempVillageId(e.target.value)} className={inputClass}>
              {workspace.villages.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </Field>
          <Field label="Name"><input type="text" required value={tempName} onChange={(e) => setTempName(e.target.value)} className={inputClass} /></Field>
          <Field label="Phone"><input type="tel" value={tempPhone} onChange={(e) => setTempPhone(e.target.value)} className={inputClass} /></Field>
          <Field label="Principal"><input type="number" required min={1} value={tempPrincipal} onChange={(e) => setTempPrincipal(e.target.value)} className={inputClass} /></Field>
          <Field label="Mode">
            <select value={tempMode} onChange={(e) => setTempMode(e.target.value as "CASH" | "PHONE")} className={inputClass}>
              <option value="CASH">Cash</option>
              <option value="PHONE">PhonePe</option>
            </select>
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setTempOpen(false)}>{t("cancel")}</Button>
            <Button type="submit" variant="phonepe" disabled={busy}>Save temp</Button>
          </div>
        </form>
      </Modal>

      {/* Collector: Staging expense */}
      <Modal open={expOpen} onClose={() => setExpOpen(false)} title="Staging expense">
        <form onSubmit={handleAddExp} className="space-y-4">
          <Field label="Amount"><input type="number" required min={1} value={expAmt} onChange={(e) => setExpAmt(e.target.value)} className={inputClass} /></Field>
          <Field label="Note"><input type="text" required maxLength={1000} value={expNote} onChange={(e) => setExpNote(e.target.value)} className={inputClass} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setExpOpen(false)}>{t("cancel")}</Button>
            <Button type="submit" variant="cash" disabled={busy}>Save</Button>
          </div>
        </form>
      </Modal>

      {/* Owner: Edit staging row */}
      <Modal open={!!editStg} onClose={() => setEditStg(null)} title="Edit staging entry">
        <form onSubmit={saveEditStaging} className="space-y-4">
          <Field label="Amount"><input type="number" required min={0} step="any" value={editStgAmt} onChange={(e) => setEditStgAmt(e.target.value)} className={inputClass} /></Field>
          <Field label="Notes"><input type="text" maxLength={1000} value={editStgNotes} onChange={(e) => setEditStgNotes(e.target.value)} className={inputClass} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setEditStg(null)}>{t("cancel")}</Button>
            <Button type="submit" variant="cash" disabled={busy}>{t("save")}</Button>
          </div>
        </form>
      </Modal>

      {/* Owner: Edit staging expense */}
      <Modal open={!!editExp} onClose={() => setEditExp(null)} title="Edit staging expense">
        <form onSubmit={saveEditStagingExp} className="space-y-4">
          <Field label="Amount"><input type="number" required min={1} step="any" value={editExpAmt} onChange={(e) => setEditExpAmt(e.target.value)} className={inputClass} /></Field>
          <Field label="Note"><input type="text" required maxLength={1000} value={editExpNote} onChange={(e) => setEditExpNote(e.target.value)} className={inputClass} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setEditExp(null)}>{t("cancel")}</Button>
            <Button type="submit" variant="cash" disabled={busy}>{t("save")}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
