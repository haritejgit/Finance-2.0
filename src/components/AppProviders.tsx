"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { translate, type Language, type TranslationKey } from "@/lib/i18n/translations";
import type { CashFlowRadarResult } from "@/lib/domain/analytics";
import type {
  Customer,
  Expense,
  Investment,
  Loan,
  Payment,
  PublicProfile,
  Village,
  WalletsSummary,
} from "@/lib/domain/types";
import { apiFetch } from "@/lib/client/api";
import {
  loadPendingCollections,
  savePendingCollections,
  type PendingCollectionEntry,
} from "@/lib/client/offlineQueue";

export type ThemeMode = "light" | "dark" | "system";

export interface PrivateSettings {
  accountNotes: string;
  cashOpeningBalance: number;
  phonepeOpeningBalance: number;
  walletOpeningDate: number | null;
}

export interface WorkspaceNestedActivity {
  id: string;
  nestedUserId: string;
  groupLabel: string;
  customerName: string;
  amount: number;
  date: number;
  type: string;
}

export interface WorkspaceTempCustomer {
  id: string;
  name: string;
  phone: string;
  villageId: string;
  principal: number;
  createdAt: number;
}

export interface WorkspaceNestedExpense {
  id: string;
  amount: number;
  date: number;
  note: string;
}

export interface WorkspaceData {
  profile: PublicProfile;
  privateSettings: PrivateSettings | null;
  villages: Village[];
  customers: Customer[];
  loans: Loan[];
  payments: Payment[];
  expenses: Expense[];
  investments: Investment[];
  wallets: WalletsSummary | null;
  radar: CashFlowRadarResult | null;
  blockedCount: number;
  nestedActivity: WorkspaceNestedActivity[];
  tempCustomers: WorkspaceTempCustomer[];
  nestedExpenses: WorkspaceNestedExpense[];
}

interface ToastItem {
  id: number;
  message: string;
  tone: "success" | "error" | "info";
}

interface AppContextValue {
  lang: Language;
  setLang: (lang: Language) => void;
  t: (key: TranslationKey) => string;
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  workspace: WorkspaceData | null;
  authChecked: boolean;
  workspaceLoading: boolean;
  workspaceError: string | null;
  isOnline: boolean;
  lastUpdatedAt: number | null;
  summaryRefreshTick: number;
  bumpSummaryRefresh: () => void;
  pendingPayments: PendingCollectionEntry[];
  syncingPending: boolean;
  queuePendingPayment: (entry: Omit<PendingCollectionEntry, "id" | "queuedAt">) => void;
  removePendingPayment: (id: string) => void;
  syncPendingPayments: () => Promise<void>;
  refreshWorkspace: () => Promise<WorkspaceData | null>;
  clearWorkspace: () => void;
  toast: (message: string, tone?: "success" | "error" | "info") => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProviders({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Language>("en");
  const [theme, setThemeState] = useState<ThemeMode>("system");
  const [workspace, setWorkspace] = useState<WorkspaceData | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(true);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [summaryRefreshTick, setSummaryRefreshTick] = useState(0);
  const [pendingPayments, setPendingPayments] = useState<PendingCollectionEntry[]>([]);
  const [syncingPending, setSyncingPending] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const workspaceAbortRef = useRef<AbortController | null>(null);
  const syncInFlightRef = useRef(false);

  // Register PWA service worker safely
  useEffect(() => {
    if (typeof window !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);

  // Track online/offline state and persisted offline payment queue
  useEffect(() => {
    if (typeof window === "undefined") return;
    setIsOnline(navigator.onLine);
    setPendingPayments(loadPendingCollections());

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  // Load persisted language & theme
  useEffect(() => {
    try {
      const savedLang = localStorage.getItem("kf_lang");
      if (savedLang === "en" || savedLang === "te") setLangState(savedLang);
      const savedTheme = localStorage.getItem("kf_theme");
      if (savedTheme === "light" || savedTheme === "dark" || savedTheme === "system") {
        setThemeState(savedTheme);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  // Apply theme class to document element
  useEffect(() => {
    const apply = () => {
      const root = document.documentElement;
      const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      const useDark = theme === "dark" || (theme === "system" && prefersDark);
      root.classList.toggle("dark", useDark);
    };
    apply();
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);

  const setLang = useCallback((next: Language) => {
    setLangState(next);
    try {
      localStorage.setItem("kf_lang", next);
    } catch {
      // ignore
    }
  }, []);

  const setTheme = useCallback((next: ThemeMode) => {
    setThemeState(next);
    try {
      localStorage.setItem("kf_theme", next);
    } catch {
      // ignore
    }
  }, []);

  const t = useCallback((key: TranslationKey) => translate(lang, key), [lang]);

  const toast = useCallback((message: string, tone: "success" | "error" | "info" = "info") => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3600);
  }, []);

  const bumpSummaryRefresh = useCallback(() => {
    setSummaryRefreshTick((n) => n + 1);
  }, []);

  const clearWorkspace = useCallback(() => {
    workspaceAbortRef.current?.abort();
    setWorkspace(null);
    setWorkspaceError(null);
    setLastUpdatedAt(null);
    setAuthChecked(true);
  }, []);

  const refreshWorkspace = useCallback(async () => {
    workspaceAbortRef.current?.abort();
    const controller = new AbortController();
    workspaceAbortRef.current = controller;

    setWorkspaceLoading(true);
    setWorkspaceError(null);
    try {
      const data = await apiFetch<WorkspaceData>("/api/workspace", {
        signal: controller.signal,
        timeoutMs: 20_000,
      });
      setWorkspace(data);
      setLastUpdatedAt(Date.now());
      setSummaryRefreshTick((n) => n + 1);
      setAuthChecked(true);
      return data;
    } catch (err) {
      if (err instanceof Error && err.message === "Request cancelled.") {
        return null;
      }
      const status = (err as { status?: number }).status;
      if (status === 401) {
        setWorkspace(null);
        setAuthChecked(true);
        return null;
      }
      // Preserve last loaded workspace in memory on transient failure
      setWorkspaceError(err instanceof Error ? err.message : "Failed to load workspace.");
      setAuthChecked(true);
      return null;
    } finally {
      setWorkspaceLoading(false);
    }
  }, []);

  const queuePendingPayment = useCallback((entry: Omit<PendingCollectionEntry, "id" | "queuedAt">) => {
    setPendingPayments((prev) => {
      if (prev.some((x) => x.idempotencyKey === entry.idempotencyKey)) return prev;
      const next: PendingCollectionEntry[] = [
        ...prev,
        {
          ...entry,
          id: entry.idempotencyKey,
          queuedAt: Date.now(),
        },
      ];
      savePendingCollections(next);
      return next;
    });
  }, []);

  const removePendingPayment = useCallback((id: string) => {
    setPendingPayments((prev) => {
      const next = prev.filter((x) => x.id !== id);
      savePendingCollections(next);
      return next;
    });
  }, []);

  const syncPendingPayments = useCallback(async () => {
    if (syncInFlightRef.current || (typeof navigator !== "undefined" && !navigator.onLine)) return;
    const queue = loadPendingCollections();
    if (queue.length === 0) return;

    syncInFlightRef.current = true;
    setSyncingPending(true);
    let syncedCount = 0;
    const remaining: PendingCollectionEntry[] = [];

    for (const item of queue) {
      try {
        await apiFetch("/api/payments", {
          method: "POST",
          idempotencyKey: item.idempotencyKey,
          body: JSON.stringify({
            loanId: item.loanId,
            customerId: item.customerId,
            amount: item.amount,
            date: item.date,
            mode: item.mode,
            notes: item.notes,
          }),
        });
        syncedCount += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Sync failed";
        remaining.push({ ...item, lastError: msg });
      }
    }

    savePendingCollections(remaining);
    setPendingPayments(remaining);
    syncInFlightRef.current = false;
    setSyncingPending(false);

    if (syncedCount > 0) {
      toast(`Synced ${syncedCount} pending payment${syncedCount > 1 ? "s" : ""} safely.`, "success");
      await refreshWorkspace();
    } else if (remaining.length > 0) {
      toast("Some queued payments could not sync yet. They remain preserved locally.", "error");
    }
  }, [refreshWorkspace, toast]);

  useEffect(() => {
    let active = true;
    let unsub: (() => void) | undefined;
    import("firebase/auth").then(({ onAuthStateChanged }) =>
      import("@/lib/firebase/config").then(({ getFirebaseAuth }) => {
        if (!active) return;
        unsub = onAuthStateChanged(getFirebaseAuth(), (user) => {
          if (!active) return;
          if (user) {
            void refreshWorkspace();
          } else {
            setWorkspace(null);
            setAuthChecked(true);
            setWorkspaceLoading(false);
          }
        });
      })
    );
    return () => {
      active = false;
      unsub?.();
    };
  }, [refreshWorkspace]);

  // Auto-sync queued payments when connectivity returns while authenticated
  useEffect(() => {
    if (isOnline && workspace && pendingPayments.length > 0) {
      void syncPendingPayments();
    }
  }, [isOnline, workspace, pendingPayments.length, syncPendingPayments]);

  return (
    <AppContext.Provider
      value={{
        lang,
        setLang,
        t,
        theme,
        setTheme,
        workspace,
        authChecked,
        workspaceLoading,
        workspaceError,
        isOnline,
        lastUpdatedAt,
        summaryRefreshTick,
        bumpSummaryRefresh,
        pendingPayments,
        syncingPending,
        queuePendingPayment,
        removePendingPayment,
        syncPendingPayments,
        refreshWorkspace,
        clearWorkspace,
        toast,
      }}
    >
      {children}
      {/* Toast Stack */}
      <div className="no-print pointer-events-none fixed bottom-20 left-1/2 z-50 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 flex-col gap-2 md:bottom-6">
        {toasts.map((item) => (
          <div
            key={item.id}
            className={`pointer-events-auto rounded-xl border px-4 py-3 text-sm font-medium shadow-lg backdrop-blur ${
              item.tone === "error"
                ? "border-red-300 bg-red-600 text-white"
                : item.tone === "success"
                  ? "border-emerald-300 bg-emerald-600 text-white"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
            }`}
          >
            {item.message}
          </div>
        ))}
      </div>
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used within AppProviders");
  return ctx;
}
