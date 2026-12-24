"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  AlertTriangle,
  BarChart3,
  Bot,
  CloudOff,
  DatabaseBackup,
  FileSpreadsheet,
  History,
  Home,
  Lightbulb,
  MapPin,
  Menu,
  RefreshCw,
  Settings,
  ShieldBan,
  Users,
  Wallet,
  WifiOff,
  X,
} from "lucide-react";
import { useApp } from "./AppProviders";
import { formatINR } from "@/lib/domain";

export function AppShell({ children }: { children: React.ReactNode }) {
  const {
    workspace,
    authChecked,
    workspaceError,
    workspaceLoading,
    refreshWorkspace,
    isOnline,
    pendingPayments,
    syncingPending,
    syncPendingPayments,
    removePendingPayment,
    t,
  } = useApp();
  const pathname = usePathname();
  const router = useRouter();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const isAuthPage = pathname.startsWith("/auth");

  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!authChecked) return;
    if (!workspace && !workspaceError && !isAuthPage) {
      router.replace("/auth");
    } else if (workspace && isAuthPage) {
      router.replace("/");
    }
  }, [authChecked, workspace, workspaceError, isAuthPage, router]);

  if (isAuthPage) {
    return <>{children}</>;
  }

  if (authChecked && !workspace && workspaceError) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[var(--bg)] p-6">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center shadow-lg">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
            <CloudOff className="h-6 w-6" />
          </div>
          <h1 className="text-lg font-semibold">Connection Unavailable</h1>
          <p className="text-sm text-[var(--text-muted)]">{workspaceError}</p>
          <div className="flex flex-wrap justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => void refreshWorkspace()}
              disabled={workspaceLoading}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${workspaceLoading ? "animate-spin" : ""}`} />
              Retry Connection
            </button>
            <Link
              href="/auth"
              className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--border)] px-4 py-2.5 text-sm font-medium hover:bg-[var(--surface-muted)]"
            >
              Sign in screen
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!authChecked || !workspace) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[var(--bg)] p-6">
        <div className="flex flex-col items-center gap-3 text-[var(--text-muted)]">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--border)] border-t-blue-600" />
          <p className="text-sm font-medium">{t("loading")}</p>
        </div>
      </div>
    );
  }

  const isOwner = workspace.profile.role === "owner";

  const primaryNav = [
    { href: "/", label: t("navDashboard"), icon: Home, match: (p: string) => p === "/" },
    {
      href: "/routes",
      label: t("navRoutes"),
      icon: MapPin,
      match: (p: string) => p.startsWith("/routes") || p.startsWith("/villages") || p.startsWith("/customers"),
    },
    { href: "/account", label: t("navAccount"), icon: Wallet, match: (p: string) => p.startsWith("/account") },
    { href: "/reports", label: "Reports", icon: FileSpreadsheet, match: (p: string) => p.startsWith("/reports") },
    {
      href: "/settings",
      label: t("navSettings"),
      icon: Settings,
      match: (p: string) => p.startsWith("/settings") || p.startsWith("/blocked") || p.startsWith("/backup"),
    },
  ];

  const secondaryNav = [
    { href: "/analytics", label: "Analytics", icon: BarChart3, ownerOnly: true },
    { href: "/insights", label: "Insights", icon: Lightbulb, ownerOnly: true },
    { href: "/history", label: t("navHistory"), icon: History, ownerOnly: false },
    { href: "/nested", label: isOwner ? "Collectors" : "Staging", icon: Users, ownerOnly: false },
    { href: "/advisor", label: "AI Advisor", icon: Bot, ownerOnly: true },
    { href: "/backup", label: "Backup", icon: DatabaseBackup, ownerOnly: true },
    { href: "/blocked", label: t("navBlocked"), icon: ShieldBan, ownerOnly: true },
  ].filter((item) => !item.ownerOnly || isOwner);

  return (
    <div className="min-h-dvh bg-[var(--bg)] text-[var(--text)] md:flex">
      {/* Desktop Sidebar */}
      <aside className="no-print hidden md:sticky md:top-0 md:flex md:h-dvh md:w-64 md:shrink-0 md:flex-col md:border-r md:border-[var(--border)] md:bg-[var(--surface)]">
        <div className="flex items-center gap-3 border-b border-[var(--border)] px-5 py-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-violet-600 text-lg font-extrabold text-white shadow-sm">
            ₹
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-bold tracking-tight">{t("appName")}</div>
            <div className="truncate text-xs text-[var(--text-muted)]">
              {workspace.profile.displayName || workspace.profile.email}
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto p-3">
          {primaryNav.map((item) => {
            const Icon = item.icon;
            const active = item.match(pathname);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors ${
                  active
                    ? "bg-blue-600/10 text-blue-700 dark:bg-blue-500/15 dark:text-blue-400"
                    : "text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                }`}
              >
                <Icon className="h-4.5 w-4.5 shrink-0" />
                <span>{item.label}</span>
              </Link>
            );
          })}

          <div className="my-2 border-t border-[var(--border)] pt-2">
            {secondaryNav.map((item) => {
              const Icon = item.icon;
              const active = pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex items-center justify-between rounded-xl px-3.5 py-2 text-sm font-medium transition-colors ${
                    active
                      ? "bg-blue-600/10 text-blue-700 dark:bg-blue-500/15 dark:text-blue-400"
                      : "text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                  }`}
                >
                  <span className="flex items-center gap-3">
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </span>
                  {item.href === "/blocked" && workspace.blockedCount > 0 && (
                    <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-700 dark:bg-red-950/60 dark:text-red-300">
                      {workspace.blockedCount}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        </nav>

        <div className="border-t border-[var(--border)] px-5 py-3 text-xs text-[var(--text-muted)]">
          <div className="font-medium capitalize">{workspace.profile.role} account</div>
          <div className="truncate">{workspace.profile.email}</div>
        </div>
      </aside>

      {/* Mobile Sticky Top Header */}
      <div className="no-print safe-pt safe-px sticky top-0 z-30 flex items-center justify-between border-b border-[var(--border)] bg-[var(--surface)]/95 py-2.5 backdrop-blur md:hidden">
        <Link href="/" className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-blue-600 to-violet-600 text-sm font-extrabold text-white">
            ₹
          </div>
          <span className="text-sm font-bold tracking-tight">{t("appName")}</span>
        </Link>
        <div className="flex items-center gap-1.5">
          {!isOnline && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
              <WifiOff className="h-3 w-3" />
              Offline
            </span>
          )}
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text)] hover:bg-[var(--surface-muted)]"
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Mobile Slide-Over Menu Drawer */}
      {drawerOpen && (
        <div
          className="no-print fixed inset-0 z-50 flex justify-end bg-slate-950/50 backdrop-blur-[2px] md:hidden"
          onClick={() => setDrawerOpen(false)}
        >
          <div
            className="safe-pt safe-pb flex h-full w-72 max-w-[82vw] flex-col bg-[var(--surface)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3.5">
              <div className="min-w-0">
                <div className="truncate text-sm font-bold">{workspace.profile.displayName || t("appName")}</div>
                <div className="truncate text-xs text-[var(--text-muted)]">{workspace.profile.email}</div>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="flex h-10 w-10 items-center justify-center rounded-xl hover:bg-[var(--surface-muted)]"
                aria-label="Close menu"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 space-y-1 overflow-y-auto p-3">
              {secondaryNav.map((item) => {
                const Icon = item.icon;
                const active = pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`flex min-h-[44px] items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-medium ${
                      active
                        ? "bg-blue-600/10 text-blue-700 dark:bg-blue-500/15 dark:text-blue-400"
                        : "text-[var(--text)] hover:bg-[var(--surface-muted)]"
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <Icon className="h-4.5 w-4.5 shrink-0" />
                      <span>{item.label}</span>
                    </span>
                    {item.href === "/blocked" && workspace.blockedCount > 0 && (
                      <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-700 dark:bg-red-950/60 dark:text-red-300">
                        {workspace.blockedCount}
                      </span>
                    )}
                  </Link>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="min-w-0 flex-1 pb-[calc(5.25rem+env(safe-area-inset-bottom,0px))] md:pb-10">
        <div className="mx-auto w-full max-w-6xl space-y-4 px-3.5 py-4 sm:px-6 md:px-8 md:py-6">
          {/* Weak-Network / Pending Offline Queue Status Banners */}
          {(!isOnline || workspaceError) && (
            <div className="no-print flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-medium text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
              <span className="flex items-center gap-2">
                <WifiOff className="h-4 w-4 shrink-0" />
                {!isOnline
                  ? "You are offline. Cached screen shown — new payments can be queued locally until reconnected."
                  : `Sync warning: ${workspaceError} Showing last saved data.`}
              </span>
              <button
                type="button"
                onClick={() => void refreshWorkspace()}
                disabled={workspaceLoading || !isOnline}
                className="rounded-lg bg-amber-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {workspaceLoading ? "Syncing…" : "Retry"}
              </button>
            </div>
          )}

          {pendingPayments.length > 0 && (
            <div className="no-print space-y-2 rounded-2xl border border-amber-400 bg-amber-50/90 p-3.5 text-xs dark:border-amber-700 dark:bg-amber-950/50">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-2 font-semibold text-amber-900 dark:text-amber-200">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                  Pending Sync ({pendingPayments.length}) — Not confirmed on server yet
                </span>
                <button
                  type="button"
                  onClick={() => void syncPendingPayments()}
                  disabled={syncingPending || !isOnline}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-amber-700 px-3 py-1 font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncingPending ? "animate-spin" : ""}`} />
                  {syncingPending ? "Syncing…" : "Sync Now"}
                </button>
              </div>
              <div className="divide-y divide-amber-200/70 dark:divide-amber-800/60">
                {pendingPayments.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                    <div>
                      <span className="font-semibold">{item.customerName}</span>{" "}
                      <span className="tabular-nums font-bold">{formatINR(item.amount)}</span>{" "}
                      <span className="rounded bg-amber-200/70 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-900 dark:bg-amber-900/60 dark:text-amber-200">
                        Pending {item.mode}
                      </span>
                      {item.lastError && (
                        <div className="text-[11px] text-red-700 dark:text-red-300">{item.lastError}</div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => removePendingPayment(item.id)}
                      className="rounded px-2 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-200/60 dark:text-amber-200"
                    >
                      Discard
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {children}
        </div>
      </main>

      {/* Mobile Bottom Navigation (44px+ hit targets + safe area) */}
      <nav className="no-print safe-pb fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur md:hidden">
        <div className="grid grid-cols-5">
          {primaryNav.map((item) => {
            const Icon = item.icon;
            const active = item.match(pathname);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 px-1 py-2 text-[11px] font-medium ${
                  active ? "text-blue-600 dark:text-blue-400" : "text-[var(--text-muted)]"
                }`}
              >
                <Icon className="h-5 w-5" />
                <span className="max-w-full truncate">{item.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
