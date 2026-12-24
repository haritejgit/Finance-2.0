"use client";

import React, { useEffect, useState } from "react";
import { Check, Copy, MessageCircle, ShieldCheck } from "lucide-react";
import { formatINR, normalizeIndianPhoneForWhatsApp } from "@/lib/domain/money";
import { Button, Field, inputClass } from "./ui";

export type PhoneVerifyStatus = "pending" | "verified" | "skipped";

export function PhoneVerifyPanel({
  phone,
  amount,
  kind,
  status,
  onStatusChange,
}: {
  phone: string;
  amount: number;
  kind: "loan" | "renewal";
  status: PhoneVerifyStatus;
  onStatusChange: (next: PhoneVerifyStatus) => void;
}) {
  const [code, setCode] = useState<string>("");
  const [entered, setEntered] = useState<string>("");
  const [copied, setCopied] = useState(false);

  // PRD §6.6: Changing phone resets verification to pending
  useEffect(() => {
    setCode("");
    setEntered("");
    onStatusChange("pending");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone]);

  const waPhone = normalizeIndianPhoneForWhatsApp(phone);
  const formattedAmt = formatINR(amount || 0);
  const label = kind === "renewal" ? "loan renewal" : "loan";
  const message = code
    ? `Dear customer, to approve your ${label} of ${formattedAmt}, please share code ${code} with the agent. - Karthikeya Finance`
    : "";

  function generate() {
    const next = String(Math.floor(100000 + Math.random() * 900000));
    setCode(next);
    setEntered("");
    onStatusChange("pending");
  }

  function handleVerify() {
    if (code && entered.trim() === code) {
      onStatusChange("verified");
    }
  }

  async function copyMessage() {
    if (!message) return;
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/50 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          <ShieldCheck className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <span>Phone verification (optional)</span>
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase ${
            status === "verified"
              ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
              : status === "skipped"
                ? "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                : "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
          }`}
        >
          {status}
        </span>
      </div>

      {!waPhone ? (
        <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
          <span>Enter a valid +91 10-digit mobile number to send a code.</span>
          <Button type="button" variant="secondary" size="sm" onClick={() => onStatusChange("skipped")}>
            Skip
          </Button>
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={generate}>
              {code ? "Regenerate code" : "Generate code"}
            </Button>
            {code && (
              <>
                <Button type="button" variant="secondary" size="sm" onClick={copyMessage}>
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? "Copied" : "Copy"}
                </Button>
                <a
                  href={`https://wa.me/${waPhone}?text=${encodeURIComponent(message)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  WhatsApp
                </a>
                <a
                  href={`sms:+${waPhone}?body=${encodeURIComponent(message)}`}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-muted)]"
                >
                  SMS
                </a>
              </>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={() => onStatusChange("skipped")}>
              Skip
            </Button>
          </div>

          {code && status !== "verified" && (
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Field label={`Enter code shared by customer (${code})`}>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={entered}
                    onChange={(e) => setEntered(e.target.value)}
                    placeholder="6-digit code"
                    className={inputClass}
                  />
                </Field>
              </div>
              <Button type="button" variant="cash" size="md" onClick={handleVerify}>
                Verify
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
