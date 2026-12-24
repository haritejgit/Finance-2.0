"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ShieldBan, Trash2 } from "lucide-react";
import { useApp } from "@/components/AppProviders";
import { apiFetch } from "@/lib/client/api";
import { Button, Card, Field, inputClass } from "@/components/ui";
import { formatShortDate } from "@/lib/domain";
import type { BlockedIdentity } from "@/lib/domain/types";

interface BlockedRowItem extends BlockedIdentity {
  token?: string;
}

export default function BlockedIdentitiesPage() {
  const { workspace, t, refreshWorkspace, toast } = useApp();
  const [items, setItems] = useState<BlockedRowItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [aadhaar, setAadhaar] = useState("");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ blocked: BlockedIdentity[] }>("/api/blocked");
      setItems(res.blocked);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to load blocked IDs.", "error");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (workspace?.profile.role === "owner") {
      void load();
    }
  }, [workspace?.profile.role, load]);

  if (!workspace || workspace.profile.role !== "owner") {
    return (
      <Card className="p-8 text-center text-sm text-[var(--text-muted)]">
        Owner access required.
      </Card>
    );
  }

  async function handleBlock(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await apiFetch("/api/blocked", {
        method: "POST",
        body: JSON.stringify({ aadhaar: aadhaar.trim(), reason: reason.trim() }),
      });
      setAadhaar("");
      setReason("");
      await load();
      await refreshWorkspace();
      toast("Aadhaar blocked.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to block Aadhaar.", "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUnblock(id: string) {
    if (!confirm("Unblock this Aadhaar number? Registration and renewal will be allowed again.")) {
      return;
    }
    try {
      await apiFetch(`/api/blocked/${encodeURIComponent(id)}`, { method: "DELETE" });
      await load();
      await refreshWorkspace();
      toast("Aadhaar unblocked.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Unblock failed.", "error");
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <Link
          href="/settings"
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2 hover:bg-[var(--surface-muted)]"
        >
          <ArrowLeft className="h-4.5 w-4.5" />
        </Link>
        <h1 className="text-2xl font-bold tracking-tight">{t("blockedIdentities")}</h1>
      </div>

      <Card className="p-5">
        <form onSubmit={handleBlock} className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end">
          <Field label={t("aadhaar")}>
            <input
              type="text"
              inputMode="numeric"
              required
              maxLength={12}
              value={aadhaar}
              onChange={(e) => setAadhaar(e.target.value)}
              placeholder="12 digits"
              className={inputClass}
            />
          </Field>
          <Field label={t("reason")}>
            <input
              type="text"
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Default / fraud note"
              className={inputClass}
            />
          </Field>
          <Button type="submit" variant="danger" disabled={submitting}>
            <ShieldBan className="h-4 w-4" />
            {t("blockAadhaar")}
          </Button>
        </form>
      </Card>

      <Card className="p-5">
        {loading ? (
          <p className="py-6 text-center text-sm text-[var(--text-muted)]">{t("loading")}</p>
        ) : items.length === 0 ? (
          <p className="py-6 text-center text-sm text-[var(--text-muted)]">No blocked Aadhaar numbers.</p>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {items.map((item) => (
              <div key={item.token ?? item.aadhaar} className="flex items-center justify-between gap-3 py-3">
                <div>
                  <div className="font-mono text-sm font-semibold">{item.aadhaar}</div>
                  <div className="text-xs text-[var(--text-muted)]">
                    {item.reason || "No reason specified"} · {formatShortDate(item.blockedAt)}
                  </div>
                </div>
                <Button variant="secondary" size="sm" onClick={() => void handleUnblock(item.token ?? item.aadhaar)}>
                  <Trash2 className="h-3.5 w-3.5 text-red-600" />
                  {t("unblock")}
                </Button>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
