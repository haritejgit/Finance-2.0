"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Calculator,
  ChevronRight,
  Globe,
  LogOut,
  Monitor,
  Moon,
  ShieldBan,
  Sun,
} from "lucide-react";
import { useApp, type ThemeMode } from "@/components/AppProviders";
import { apiFetch } from "@/lib/client/api";
import { Badge, Button, Card, Field, inputClass } from "@/components/ui";
import {
  calculateLoanTotals,
  calculateStandardProcessingFee,
  calculateWeeklyTarget,
  formatINR,
} from "@/lib/domain";

export default function SettingsPage() {
  const { workspace, t, lang, setLang, theme, setTheme, clearWorkspace, toast } = useApp();
  const router = useRouter();
  const [calcPrincipal, setCalcPrincipal] = useState("10000");

  if (!workspace) return null;

  const p = Number(calcPrincipal) || 0;
  const totals = calculateLoanTotals(p);
  const fee = calculateStandardProcessingFee(p);
  const net = Math.max(0, p - fee);
  const weekly = calculateWeeklyTarget(p, totals.totalPayable);

  async function handleLogout() {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore
    }
    clearWorkspace();
    router.replace("/auth");
    toast("Signed out.", "info");
  }

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold tracking-tight">{t("settingsTitle")}</h1>

      {/* Profile Card */}
      <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
        <div>
          <div className="text-lg font-semibold">{workspace.profile.displayName || "Account owner"}</div>
          <div className="text-sm text-[var(--text-muted)]">{workspace.profile.email}</div>
          <div className="mt-2">
            <Badge tone="cash">{workspace.profile.role}</Badge>
          </div>
        </div>
        <Button variant="danger" size="sm" onClick={handleLogout}>
          <LogOut className="h-4 w-4" />
          {t("signOut")}
        </Button>
      </Card>

      {/* Theme & Language */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card className="space-y-3 p-5">
          <div className="text-sm font-semibold">{t("appearance")}</div>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: "light", label: t("themeLight"), icon: Sun },
                { id: "dark", label: t("themeDark"), icon: Moon },
                { id: "system", label: t("themeSystem"), icon: Monitor },
              ] as Array<{ id: ThemeMode; label: string; icon: React.ComponentType<{ className?: string }> }>
            ).map((opt) => {
              const Icon = opt.icon;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTheme(opt.id)}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-medium ${
                    theme === opt.id
                      ? "border-blue-600 bg-blue-600 text-white"
                      : "border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)]"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {opt.label}
                </button>
              );
            })}
          </div>
        </Card>

        <Card className="space-y-3 p-5">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Globe className="h-4 w-4" />
            {t("language")}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setLang("en")}
              className={`rounded-xl border px-3 py-2.5 text-sm font-medium ${
                lang === "en"
                  ? "border-blue-600 bg-blue-600 text-white"
                  : "border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)]"
              }`}
            >
              English
            </button>
            <button
              type="button"
              onClick={() => setLang("te")}
              className={`rounded-xl border px-3 py-2.5 text-sm font-medium ${
                lang === "te"
                  ? "border-blue-600 bg-blue-600 text-white"
                  : "border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)]"
              }`}
            >
              తెలుగు (Telugu)
            </button>
          </div>
        </Card>
      </div>

      {/* Blocked Identities Link */}
      {workspace.profile.role === "owner" && (
        <Link href="/blocked">
          <Card className="flex items-center justify-between p-4 hover:border-red-400">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-50 text-red-600 dark:bg-red-950/40 dark:text-red-400">
                <ShieldBan className="h-5 w-5" />
              </div>
              <div>
                <div className="font-semibold">{t("blockedIdentities")}</div>
                <div className="text-xs text-[var(--text-muted)]">
                  {workspace.blockedCount} blocked 12-digit Aadhaar number(s)
                </div>
              </div>
            </div>
            <ChevronRight className="h-5 w-5 text-[var(--text-muted)]" />
          </Card>
        </Link>
      )}

      {/* Read-only Loan Calculator (PRD §13.9) */}
      <Card className="space-y-4 p-5">
        <div className="flex items-center gap-2 text-base font-semibold">
          <Calculator className="h-4.5 w-4.5 text-blue-600 dark:text-blue-400" />
          {t("loanCalculator")}
        </div>
        <Field label={t("principal")} hint="Read-only preview. Writes nothing.">
          <input
            type="number"
            min={0}
            step="any"
            value={calcPrincipal}
            onChange={(e) => setCalcPrincipal(e.target.value)}
            className={inputClass}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3 rounded-xl bg-[var(--surface-muted)] p-4 text-sm sm:grid-cols-5">
          <div>
            <div className="text-xs text-[var(--text-muted)]">{t("interest20")}</div>
            <div className="tabular-nums font-semibold">{formatINR(totals.interest)}</div>
          </div>
          <div>
            <div className="text-xs text-[var(--text-muted)]">{t("totalPayable")}</div>
            <div className="tabular-nums font-semibold">{formatINR(totals.totalPayable)}</div>
          </div>
          <div>
            <div className="text-xs text-[var(--text-muted)]">Standard fee</div>
            <div className="tabular-nums font-semibold">{formatINR(fee)}</div>
          </div>
          <div>
            <div className="text-xs text-[var(--text-muted)]">{t("cashToHand")}</div>
            <div className="tabular-nums font-bold text-blue-600 dark:text-blue-400">{formatINR(net)}</div>
          </div>
          <div>
            <div className="text-xs text-[var(--text-muted)]">{t("weeklyTarget")}</div>
            <div className="tabular-nums font-bold">{formatINR(weekly)}</div>
          </div>
        </div>
      </Card>

      {/* Quick Tools & Phase 2 Modules */}
      <Card className="p-5">
        <div className="text-sm font-semibold">Workspace tools</div>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {[
            { href: "/reports", label: "Reports & Bulk" },
            { href: "/analytics", label: "Analytics & Radar" },
            { href: "/insights", label: "Insights & Risk" },
            { href: "/nested", label: "Nested Collectors" },
            { href: "/advisor", label: "AI Advisor" },
            { href: "/backup", label: "Backup & Restore" },
          ].map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="flex min-h-[44px] items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-xs font-semibold hover:border-blue-500"
            >
              <span>{item.label}</span>
              <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
            </Link>
          ))}
        </div>
      </Card>
    </div>
  );
}
