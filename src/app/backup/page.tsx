"use client";

import React, { useState } from "react";
import * as XLSX from "xlsx";
import { DatabaseBackup, Download, FileSpreadsheet, Flame, Upload } from "lucide-react";
import { useApp } from "@/components/AppProviders";
import { apiFetch } from "@/lib/client/api";
import { Button, Card, Field, inputClass } from "@/components/ui";

export default function BackupPage() {
  const { workspace, refreshWorkspace, toast } = useApp();
  const [restoring, setRestoring] = useState(false);

  // Firebase migration state
  const [serviceAccountText, setServiceAccountText] = useState("");
  const [sourceUid, setSourceUid] = useState("");
  const [importingFb, setImportingFb] = useState(false);

  if (!workspace || workspace.profile.role !== "owner") {
    return (
      <Card className="p-8 text-center text-sm text-[var(--text-muted)]">
        Backup & restore are available only to the account owner.
      </Card>
    );
  }

  async function handleDownloadJson() {
    try {
      const res = await fetch("/api/backup");
      if (!res.ok) throw new Error("Failed to download backup.");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `karthikeya-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast("JSON backup downloaded.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Download failed.", "error");
    }
  }

  async function handleRestoreFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setRestoring(true);
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      const res = await apiFetch<{ merged: Record<string, number> }>("/api/backup/restore", {
        method: "POST",
        body: JSON.stringify(json),
      });
      await refreshWorkspace();
      const total = Object.values(res.merged).reduce((s, n) => s + n, 0);
      toast(`Restored (merged) ${total} records. Existing records preserved.`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Restore failed.", "error");
    } finally {
      setRestoring(false);
      e.target.value = "";
    }
  }

  async function handleFirebasePull(e: React.FormEvent) {
    e.preventDefault();
    if (!serviceAccountText.trim()) {
      toast("Paste your Firebase Service Account JSON.", "error");
      return;
    }
    setImportingFb(true);
    try {
      const res = await apiFetch<{ imported: Record<string, number> }>("/api/backup/import-firebase", {
        method: "POST",
        body: JSON.stringify({
          mode: "firestore",
          serviceAccount: serviceAccountText.trim(),
          sourceOwnerUid: sourceUid.trim() || undefined,
        }),
      });
      await refreshWorkspace();
      const summary = Object.entries(res.imported)
        .filter(([, n]) => n > 0)
        .map(([k, n]) => `${k}: ${n}`)
        .join(", ");
      toast(summary ? `Imported from Firebase (${summary})` : "Connected, no matching documents found.", "success");
      setServiceAccountText("");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Firebase import failed.", "error");
    } finally {
      setImportingFb(false);
    }
  }

  async function handleLegacyJsonImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportingFb(true);
    try {
      const json = JSON.parse(await file.text());
      const res = await apiFetch<{ imported: Record<string, number> }>("/api/backup/import-firebase", {
        method: "POST",
        body: JSON.stringify({ mode: "json", data: json }),
      });
      await refreshWorkspace();
      const total = Object.values(res.imported).reduce((s, n) => s + n, 0);
      toast(`Imported ${total} legacy records into your account.`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Legacy JSON import failed.", "error");
    } finally {
      setImportingFb(false);
      e.target.value = "";
    }
  }

  function handleExportWholeExcel() {
    if (!workspace) return;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(workspace.villages), "Villages");
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(workspace.customers.filter((c) => !c.isBlockedTombstone)),
      "Customers"
    );
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(workspace.loans), "Loans");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(workspace.payments), "Payments");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(workspace.investments), "Investments");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(workspace.expenses), "Expenses");
    XLSX.writeFile(wb, `karthikeya-export-${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast("Spreadsheet exported (private wallet fields excluded).", "success");
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2.5">
        <DatabaseBackup className="h-6 w-6 text-blue-600 dark:text-blue-400" />
        <h1 className="text-2xl font-bold tracking-tight">Backup, Export & Firebase Migration</h1>
      </div>

      {/* Firebase / Legacy Migration */}
      <Card className="space-y-4 border-amber-200/80 p-5 dark:border-amber-900/40">
        <div className="flex items-center gap-2">
          <Flame className="h-5 w-5 text-amber-500" />
          <h2 className="text-base font-semibold">Import from previous Firebase project</h2>
        </div>
        <p className="text-sm text-[var(--text-muted)]">
          Pulls villages, customers, loans (including legacy field names &amp; missing fee flags), payments, expenses, investments, balancing funds, and blocked IDs directly from Firestore or a legacy JSON export into your current Neon Postgres account.
        </p>

        <form onSubmit={handleFirebasePull} className="space-y-3">
          <Field
            label="Firebase Service Account JSON"
            hint="Firebase Console → Project Settings → Service accounts → Generate new private key"
          >
            <textarea
              rows={4}
              value={serviceAccountText}
              onChange={(e) => setServiceAccountText(e.target.value)}
              placeholder='{"type":"service_account","project_id":"...","private_key":"...","client_email":"..."}'
              className={`${inputClass} font-mono text-xs`}
            />
          </Field>
          <Field label="Previous Firebase Owner UID (optional)" hint="Leave blank if the Firebase project has only your account">
            <input
              type="text"
              value={sourceUid}
              onChange={(e) => setSourceUid(e.target.value)}
              placeholder="e.g. abc123xyz..."
              className={inputClass}
            />
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="cash" disabled={importingFb}>
              <Flame className="h-4 w-4" />
              {importingFb ? "Importing…" : "Pull from Firebase"}
            </Button>
            <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-4 py-2.5 text-sm font-medium hover:border-blue-500">
              <Upload className="h-4 w-4" />
              Or upload legacy JSON
              <input type="file" accept="application/json,.json" className="hidden" onChange={handleLegacyJsonImport} disabled={importingFb} />
            </label>
          </div>
        </form>
      </Card>

      <Card className="space-y-3 p-5">
        <h2 className="text-base font-semibold">JSON Backup (version 1)</h2>
        <p className="text-sm text-[var(--text-muted)]">
          Downloads villages, customers, loans, payments, balancing funds, investments, and expenses for your owner account. Private notes and wallet openings are excluded.
        </p>
        <Button variant="cash" onClick={handleDownloadJson}>
          <Download className="h-4 w-4" />
          Download JSON backup
        </Button>
      </Card>

      <Card className="space-y-3 p-5">
        <h2 className="text-base font-semibold">Merge Restore</h2>
        <p className="text-sm text-[var(--text-muted)]">
          Rejects backups from another account or version. Merges matching IDs and <strong>never deletes</strong> records absent from the file.
        </p>
        <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-4 py-2.5 text-sm font-medium hover:border-blue-500">
          <Upload className="h-4 w-4" />
          {restoring ? "Restoring…" : "Choose backup .json"}
          <input type="file" accept="application/json,.json" className="hidden" onChange={handleRestoreFile} disabled={restoring} />
        </label>
      </Card>

      <Card className="space-y-3 p-5">
        <h2 className="text-base font-semibold">Whole-data Spreadsheet (.xlsx)</h2>
        <p className="text-sm text-[var(--text-muted)]">
          Exports all operational records to Excel without private notes, wallet opening balances, or opening dates.
        </p>
        <Button variant="secondary" onClick={handleExportWholeExcel}>
          <FileSpreadsheet className="h-4 w-4" />
          Export Excel workbook
        </Button>
      </Card>
    </div>
  );
}
