"use client";

import React, { Suspense, useEffect, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { CheckCircle2, Globe, Lock, Mail, Moon, Sun, UserPlus } from "lucide-react";
import { useApp } from "@/components/AppProviders";
import { apiFetch } from "@/lib/client/api";
import { Button, Card, Field, inputClass } from "@/components/ui";

type AuthTab = "signin" | "register" | "reset" | "nested";

function AuthContent() {
  const { t, lang, setLang, theme, setTheme, refreshWorkspace, toast } = useApp();
  const params = useSearchParams();
  const router = useRouter();

  const [tab, setTab] = useState<AuthTab>("signin");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [devVerifyUrl, setDevVerifyUrl] = useState<string | null>(null);
  const [devResetUrl, setDevResetUrl] = useState<string | null>(null);

  const verifyTokenParam = params.get("verify");
  const resetTokenParam = params.get("reset");

  useEffect(() => {
    if (!verifyTokenParam) return;
    let active = true;
    (async () => {
      try {
        const res = await apiFetch<{ message: string; email?: string }>("/api/auth/verify", {
          method: "POST",
          body: JSON.stringify({ token: verifyTokenParam }),
        });
        if (!active) return;
        setInfo(res.message);
        setError(null);
        if (res.email) setEmail(res.email);
        setTab("signin");
        toast(res.message, "success");
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Verification failed.");
      }
    })();
    return () => {
      active = false;
    };
  }, [verifyTokenParam, toast]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setDevVerifyUrl(null);
    setDevResetUrl(null);
    setSubmitting(true);

    try {
      if (resetTokenParam) {
        const res = await apiFetch<{ message: string }>("/api/auth/reset-confirm", {
          method: "POST",
          body: JSON.stringify({ token: resetTokenParam, password: newPassword }),
        });
        setInfo(res.message);
        setNewPassword("");
        router.replace("/auth");
        setTab("signin");
      } else if (tab === "signin" || tab === "nested") {
        await apiFetch("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ email, password, mode: tab === "nested" ? "nested" : "owner" }),
        });
        await refreshWorkspace();
        router.replace("/");
      } else if (tab === "register") {
        const res = await apiFetch<{ message: string; verificationUrl?: string }>("/api/auth/register", {
          method: "POST",
          body: JSON.stringify({ displayName, email, password }),
        });
        setInfo(res.message);
        if (res.verificationUrl) setDevVerifyUrl(res.verificationUrl);
        setPassword("");
      } else if (tab === "reset") {
        const res = await apiFetch<{ message: string; resetUrl?: string }>("/api/auth/reset-request", {
          method: "POST",
          body: JSON.stringify({ email }),
        });
        setInfo(res.message);
        if (res.resetUrl) setDevResetUrl(res.resetUrl);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-[var(--bg)] px-4 py-8">
      <div className="w-full max-w-md space-y-5">
        {/* Top bar controls */}
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setLang(lang === "en" ? "te" : "en")}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-muted)]"
          >
            <Globe className="h-3.5 w-3.5" />
            {lang === "en" ? "తెలుగు" : "English"}
          </button>
          <button
            type="button"
            onClick={() => {
              const isCurrentlyDark = document.documentElement.classList.contains("dark");
              setTheme(isCurrentlyDark ? "light" : "dark");
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-medium hover:bg-[var(--surface-muted)]"
            aria-label="Toggle theme"
          >
            {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
        </div>

        {/* Brand */}
        <div className="text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600 to-violet-600 text-2xl font-extrabold text-white shadow-lg shadow-blue-600/20">
            ₹
          </div>
          <h1 className="text-2xl font-bold tracking-tight">{t("appName")}</h1>
          <p className="mt-1 text-sm text-[var(--text-muted)]">{t("authSubtitle")}</p>
        </div>

        <Card className="p-6">
          {!resetTokenParam && (
            <div className="mb-5 grid grid-cols-3 gap-1 rounded-xl bg-[var(--surface-muted)] p-1 text-xs font-medium">
              {(
                [
                  { id: "signin", label: t("signIn") },
                  { id: "register", label: t("createAccount") },
                  { id: "nested", label: t("nestedSignIn") },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setTab(item.id);
                    setError(null);
                    setInfo(null);
                  }}
                  className={`rounded-lg px-2 py-2 transition-colors ${
                    tab === item.id
                      ? "bg-[var(--surface)] text-[var(--text)] shadow-xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text)]"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}

          {error && (
            <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
              {error}
            </div>
          )}

          {info && (
            <div className="mb-4 space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-3 text-sm text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200">
              <div className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{info}</span>
              </div>
              {devVerifyUrl && (
                <div className="pt-1">
                  <a
                    href={devVerifyUrl}
                    className="inline-flex items-center rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                  >
                    {t("verifyEmailNow")}
                  </a>
                </div>
              )}
              {devResetUrl && (
                <div className="pt-1">
                  <a
                    href={devResetUrl}
                    className="inline-flex items-center rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                  >
                    Open password reset link
                  </a>
                </div>
              )}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {resetTokenParam ? (
              <>
                <h2 className="text-base font-semibold">{t("resetPassword")}</h2>
                <Field label={t("newPassword")}>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className={inputClass}
                    placeholder="••••••••"
                  />
                </Field>
                <Button type="submit" variant="cash" className="w-full" disabled={submitting}>
                  {submitting ? t("loading") : t("save")}
                </Button>
              </>
            ) : (
              <>
                {tab === "register" && (
                  <Field label={t("fullName")}>
                    <input
                      type="text"
                      required
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      className={inputClass}
                      placeholder="Karthikeya Rao"
                    />
                  </Field>
                )}

                <Field label={t("email")}>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute top-3 left-3.5 h-4 w-4 text-[var(--text-muted)]" />
                    <input
                      type="email"
                      required
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className={`${inputClass} pl-10`}
                      placeholder="owner@example.com"
                    />
                  </div>
                </Field>

                {tab !== "reset" && (
                  <Field label={t("password")}>
                    <div className="relative">
                      <Lock className="pointer-events-none absolute top-3 left-3.5 h-4 w-4 text-[var(--text-muted)]" />
                      <input
                        type="password"
                        required
                        minLength={tab === "register" ? 8 : 1}
                        autoComplete={tab === "register" ? "new-password" : "current-password"}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className={`${inputClass} pl-10`}
                        placeholder="••••••••"
                      />
                    </div>
                  </Field>
                )}

                <Button type="submit" variant={tab === "nested" ? "phonepe" : "cash"} className="w-full" disabled={submitting}>
                  {tab === "register" && <UserPlus className="h-4 w-4" />}
                  {submitting
                    ? t("loading")
                    : tab === "signin"
                      ? t("signIn")
                      : tab === "nested"
                        ? t("nestedSignIn")
                        : tab === "register"
                          ? t("createAccount")
                          : t("sendResetLink")}
                </Button>

                <div className="flex items-center justify-center pt-1 text-xs">
                  {tab === "reset" ? (
                    <button
                      type="button"
                      onClick={() => {
                        setTab("signin");
                        setError(null);
                        setInfo(null);
                      }}
                      className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                    >
                      {t("backToSignIn")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setTab("reset");
                        setError(null);
                        setInfo(null);
                      }}
                      className="font-medium text-[var(--text-muted)] hover:text-[var(--text)] hover:underline"
                    >
                      {t("resetPassword")}?
                    </button>
                  )}
                </div>
              </>
            )}
          </form>
        </Card>
      </div>
    </div>
  );
}

export default function AuthPage() {
  return (
    <Suspense fallback={<div className="flex min-h-dvh items-center justify-center text-sm text-[var(--text-muted)]">Loading…</div>}>
      <AuthContent />
    </Suspense>
  );
}
