"use client";

import React, { Suspense, useEffect, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { CheckCircle2, Globe, Lock, Mail, Moon, Sun, UserPlus } from "lucide-react";
import { useApp } from "@/components/AppProviders";
import {
  firebaseApplyEmailVerification,
  firebaseConfirmResetPassword,
  firebaseSendResetEmail,
  firebaseSignIn,
  firebaseSignUp,
  firebaseVerifyResetCode,
} from "@/lib/firebase/backend";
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
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [resetEmail, setResetEmail] = useState<string | null>(null);
  const [resetCodeValid, setResetCodeValid] = useState(false);
  const [checkingAction, setCheckingAction] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const verifiedParam = params.get("verified");
  const actionMode = params.get("mode");
  const oobCode = params.get("oobCode");

  useEffect(() => {
    if (verifiedParam === "1") {
      setInfo("Email verified. Please sign in to continue.");
      toast("Email verified.", "success");
    }
  }, [verifiedParam, toast]);

  useEffect(() => {
    if (!actionMode && !oobCode) return;
    let active = true;

    (async () => {
      if (actionMode === "resetPassword" && oobCode) {
        setCheckingAction(true);
        setError(null);
        try {
          const accountEmail = await firebaseVerifyResetCode(oobCode);
          if (!active) return;
          setResetEmail(accountEmail);
          setEmail(accountEmail);
          setResetCodeValid(true);
        } catch {
          if (!active) return;
          setResetCodeValid(false);
          setTab("reset");
          setError("This password reset link has expired or was already used. Request a fresh link below.");
        } finally {
          if (active) setCheckingAction(false);
        }
      } else if (actionMode === "verifyEmail" && oobCode) {
        setCheckingAction(true);
        setError(null);
        try {
          await firebaseApplyEmailVerification(oobCode);
          if (!active) return;
          setInfo("Email verified successfully. Please sign in to continue.");
          toast("Email verified!", "success");
          router.replace("/auth?verified=1");
        } catch {
          if (!active) return;
          setError("This verification link is invalid or already used. Please sign in normally.");
        } finally {
          if (active) setCheckingAction(false);
        }
      } else {
        setTab("reset");
        setError("This email action link is incomplete or invalid. Enter your email below to send a fresh reset link.");
      }
    })();

    return () => {
      active = false;
    };
  }, [actionMode, oobCode, router, toast]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setSubmitting(true);

    try {
      if (actionMode === "resetPassword" && oobCode && resetCodeValid) {
        if (newPassword.length < 8) {
          throw new Error("Password must be at least 8 characters.");
        }
        if (newPassword !== confirmNewPassword) {
          throw new Error("Passwords do not match.");
        }
        await firebaseConfirmResetPassword(oobCode, newPassword);
        setNewPassword("");
        setConfirmNewPassword("");
        setResetCodeValid(false);
        setInfo("Password updated! Sign in with your new password below.");
        toast("Password updated!", "success");
        setTab("signin");
        router.replace("/auth");
      } else if (tab === "signin" || tab === "nested") {
        await firebaseSignIn(email, password);
        await refreshWorkspace();
        router.replace("/");
      } else if (tab === "register") {
        await firebaseSignUp(email, password, displayName);
        await refreshWorkspace();
        toast("Account created! A verification email was sent to your inbox.", "success");
        router.replace("/");
      } else if (tab === "reset") {
        await firebaseSendResetEmail(email);
        setInfo("Password reset link sent to your email inbox. Check Spam/Promotions if not visible.");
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

          {error && (
            <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
              {error}
            </div>
          )}

          {info && (
            <div className="mb-4 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-3 text-sm text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{info}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {checkingAction ? (
              <div className="py-6 text-center text-sm text-[var(--text-muted)]">Verifying link…</div>
            ) : actionMode === "resetPassword" && oobCode && resetCodeValid ? (
              <>
                <div>
                  <h2 className="text-base font-semibold">{t("resetPassword")}</h2>
                  {resetEmail && (
                    <p className="mt-0.5 text-xs text-[var(--text-muted)]">{resetEmail}</p>
                  )}
                </div>
                <Field label={t("newPassword")}>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute top-3 left-3.5 h-4 w-4 text-[var(--text-muted)]" />
                    <input
                      type="password"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className={`${inputClass} pl-10`}
                      placeholder="Minimum 8 characters"
                    />
                  </div>
                </Field>
                <Field label="Confirm password">
                  <div className="relative">
                    <Lock className="pointer-events-none absolute top-3 left-3.5 h-4 w-4 text-[var(--text-muted)]" />
                    <input
                      type="password"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={confirmNewPassword}
                      onChange={(e) => setConfirmNewPassword(e.target.value)}
                      className={`${inputClass} pl-10`}
                      placeholder="Re-enter password"
                    />
                  </div>
                </Field>
                <Button type="submit" variant="cash" className="w-full" disabled={submitting}>
                  {submitting ? t("loading") : t("save")}
                </Button>
                <div className="flex items-center justify-center pt-1 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setResetCodeValid(false);
                      setError(null);
                      router.replace("/auth");
                    }}
                    className="font-medium text-[var(--text-muted)] hover:text-[var(--text)] hover:underline"
                  >
                    {t("backToSignIn")}
                  </button>
                </div>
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
