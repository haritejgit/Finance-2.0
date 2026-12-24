"use client";

import React, { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowRight, MapPin, Pencil, Plus, Trash2 } from "lucide-react";
import { useApp } from "@/components/AppProviders";
import { apiFetch, villageHref } from "@/lib/client/api";
import { Badge, Button, Card, Field, inputClass, Modal } from "@/components/ui";
import { getLocalWeekdayName } from "@/lib/domain";
import { WEEKDAYS, type Shift, type Village, type Weekday } from "@/lib/domain/types";

function RoutesContent() {
  const { workspace, t, refreshWorkspace, toast } = useApp();
  const params = useSearchParams();

  const [selectedDay, setSelectedDay] = useState<string>(
    params.get("day") || getLocalWeekdayName(Date.now())
  );
  const [selectedShift, setSelectedShift] = useState<Shift>(
    params.get("shift") === "Evening" ? "Evening" : "Morning"
  );

  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [saving, setSaving] = useState(false);

  const [editing, setEditing] = useState<Village | null>(null);
  const [editName, setEditName] = useState("");
  const [editDay, setEditDay] = useState("");
  const [editShift, setEditShift] = useState<Shift>("Morning");

  const [deleting, setDeleting] = useState<Village | null>(null);

  const filteredVillages = useMemo(() => {
    if (!workspace) return [];
    return workspace.villages.filter(
      (v) => v.dayOfWeek === selectedDay && v.shift === selectedShift
    );
  }, [workspace, selectedDay, selectedShift]);

  const countByVillage = useMemo(() => {
    const map = new Map<string, number>();
    if (!workspace) return map;
    for (const c of workspace.customers) {
      if (c.isBlockedTombstone || !c.active) continue;
      map.set(c.villageId, (map.get(c.villageId) ?? 0) + 1);
    }
    return map;
  }, [workspace]);

  if (!workspace) return null;

  const isOwner = workspace.profile.role === "owner";

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) {
      toast("Village name is required.", "error");
      return;
    }
    setSaving(true);
    try {
      await apiFetch("/api/villages", {
        method: "POST",
        body: JSON.stringify({
          name: newName.trim(),
          dayOfWeek: selectedDay,
          shift: selectedShift,
        }),
      });
      setNewName("");
      setAddOpen(false);
      await refreshWorkspace();
      toast("Village added.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to add village.", "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    try {
      await apiFetch(`/api/villages/${editing.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: editName.trim(),
          dayOfWeek: editDay,
          shift: editShift,
        }),
      });
      setEditing(null);
      await refreshWorkspace();
      toast("Village updated.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to update village.", "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!deleting) return;
    setSaving(true);
    try {
      await apiFetch(`/api/villages/${deleting.id}`, { method: "DELETE" });
      setDeleting(null);
      await refreshWorkspace();
      toast("Village deleted.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to delete village.", "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t("routesTitle")}</h1>
          <p className="text-sm text-[var(--text-muted)]">
            {t(selectedDay as Weekday)} · {t(selectedShift === "Morning" ? "morning" : "evening")}
          </p>
        </div>
        {isOwner && (
          <Button variant="cash" onClick={() => setAddOpen(true)}>
            <Plus className="h-4 w-4" />
            {t("addVillage")}
          </Button>
        )}
      </div>

      {/* Picker */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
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
          <div className="inline-flex rounded-xl bg-[var(--surface-muted)] p-1 text-xs font-medium">
            {(["Morning", "Evening"] as const).map((shift) => (
              <button
                key={shift}
                type="button"
                onClick={() => setSelectedShift(shift)}
                className={`rounded-lg px-3.5 py-1.5 ${
                  selectedShift === shift ? "bg-[var(--surface)] text-[var(--text)] shadow-xs" : "text-[var(--text-muted)]"
                }`}
              >
                {t(shift === "Morning" ? "morning" : "evening")}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {/* Village Cards */}
      {filteredVillages.length === 0 ? (
        <Card className="p-8 text-center">
          <p className="text-sm text-[var(--text-muted)]">{t("noVillagesPrompt")}</p>
          {isOwner && (
            <Button variant="cash" className="mt-4" onClick={() => setAddOpen(true)}>
              <Plus className="h-4 w-4" />
              {t("addVillage")}
            </Button>
          )}
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {filteredVillages.map((village) => (
            <Card key={village.id} className="flex flex-col justify-between p-4">
              <div className="flex items-start justify-between gap-3">
                <Link href={`/villages/${village.id}`} className="group min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-base font-semibold group-hover:text-blue-600 dark:group-hover:text-blue-400">
                    <MapPin className="h-4.5 w-4.5 shrink-0 text-blue-600 dark:text-blue-400" />
                    <span className="truncate">{village.name}</span>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Badge tone="neutral">{countByVillage.get(village.id) ?? 0} active</Badge>
                    <Badge tone="cash">{t(village.shift === "Morning" ? "morning" : "evening")}</Badge>
                  </div>
                </Link>
                {isOwner && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(village);
                        setEditName(village.name);
                        setEditDay(village.dayOfWeek);
                        setEditShift(village.shift);
                      }}
                      className="rounded-lg p-2 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                      aria-label={t("renameVillage")}
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleting(village)}
                      className="rounded-lg p-2 text-[var(--text-muted)] hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                      aria-label={t("deleteVillage")}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </div>

              <div className="mt-4 border-t border-[var(--border)] pt-3">
                <Link
                  href={villageHref(village.id)}
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  Open customers
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* Add Village Modal */}
      <Modal open={addOpen} onClose={() => setAddOpen(false)} title={t("addVillage")}>
        <form onSubmit={handleAdd} className="space-y-4">
          <Field label={t("villageName")}>
            <input
              type="text"
              required
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className={inputClass}
              placeholder="Rampur"
            />
          </Field>
          <p className="text-xs text-[var(--text-muted)]">
            Route: {t(selectedDay as Weekday)} · {t(selectedShift === "Morning" ? "morning" : "evening")}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setAddOpen(false)}>
              {t("cancel")}
            </Button>
            <Button type="submit" variant="cash" disabled={saving}>
              {saving ? t("loading") : t("save")}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Edit / Move Village Modal */}
      <Modal open={!!editing} onClose={() => setEditing(null)} title={t("moveVillage")}>
        <form onSubmit={handleEdit} className="space-y-4">
          <Field label={t("villageName")}>
            <input
              type="text"
              required
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className={inputClass}
            />
          </Field>
          <Field label={t("dayOfWeek")}>
            <select value={editDay} onChange={(e) => setEditDay(e.target.value)} className={inputClass}>
              {WEEKDAYS.map((d) => (
                <option key={d} value={d}>
                  {t(d)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("shift")}>
            <select
              value={editShift}
              onChange={(e) => setEditShift(e.target.value as Shift)}
              className={inputClass}
            >
              <option value="Morning">{t("morning")}</option>
              <option value="Evening">{t("evening")}</option>
            </select>
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setEditing(null)}>
              {t("cancel")}
            </Button>
            <Button type="submit" variant="cash" disabled={saving}>
              {saving ? t("loading") : t("save")}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Delete Village Warning Modal */}
      <Modal open={!!deleting} onClose={() => setDeleting(null)} title={t("deleteVillage")}>
        <div className="space-y-4">
          <p className="text-sm text-red-600 dark:text-red-400">{t("deleteVillageWarn")}</p>
          <p className="text-sm font-medium">Village: {deleting?.name}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setDeleting(null)}>
              {t("cancel")}
            </Button>
            <Button type="button" variant="danger" disabled={saving} onClick={handleDelete}>
              {saving ? t("loading") : t("delete")}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export default function RoutesPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-sm text-[var(--text-muted)]">Loading…</div>}>
      <RoutesContent />
    </Suspense>
  );
}
