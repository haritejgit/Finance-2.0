"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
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
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Register PWA service worker safely
  useEffect(() => {
    if (typeof window !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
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
    }, 3400);
  }, []);

  const clearWorkspace = useCallback(() => {
    setWorkspace(null);
    setWorkspaceError(null);
    setAuthChecked(true);
  }, []);

  const refreshWorkspace = useCallback(async () => {
    setWorkspaceLoading(true);
    setWorkspaceError(null);
    try {
      const data = await apiFetch<WorkspaceData>("/api/workspace");
      setWorkspace(data);
      setAuthChecked(true);
      return data;
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 401) {
        setWorkspace(null);
        setAuthChecked(true);
        return null;
      }
      setWorkspaceError(err instanceof Error ? err.message : "Failed to load workspace.");
      setAuthChecked(true);
      return null;
    } finally {
      setWorkspaceLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshWorkspace();
  }, [refreshWorkspace]);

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
