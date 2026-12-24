"use client";

import React, { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Check, Copy, QrCode } from "lucide-react";
import { Button, Field, inputClass, Modal } from "./ui";
import { formatBookNumber, formatINR } from "@/lib/domain";
import type { Customer, Loan } from "@/lib/domain/types";

export function UpiQrModal({
  target,
  initialAmount,
  onClose,
}: {
  target: { customer: Customer; loan: Loan } | null;
  initialAmount: string;
  onClose: () => void;
}) {
  const [upiId, setUpiId] = useState("karthikeyafinance@ybl");
  const [amount, setAmount] = useState(initialAmount);
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("agent_upi_id");
      if (saved) setUpiId(saved);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    setAmount(initialAmount);
  }, [initialAmount, target]);

  const numericAmount = Math.max(0, Number(amount) || 0);
  const upiUri = target
    ? `upi://pay?pa=${encodeURIComponent(upiId.trim() || "karthikeyafinance@ybl")}&pn=${encodeURIComponent(
        "Karthikeya Finance"
      )}&am=${numericAmount.toFixed(2)}&cu=INR&tn=${encodeURIComponent(
        `Loan ${formatBookNumber(target.customer.numericalId, target.customer.id)} - ${target.customer.name}`
      )}`
    : "";

  useEffect(() => {
    if (!upiUri) {
      setQrDataUrl("");
      return;
    }
    let active = true;
    QRCode.toDataURL(upiUri, { width: 260, margin: 2 })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl("");
      });
    return () => {
      active = false;
    };
  }, [upiUri]);

  function handleUpiChange(val: string) {
    setUpiId(val);
    try {
      localStorage.setItem("agent_upi_id", val);
    } catch {
      // ignore
    }
  }

  async function copyUpiLink() {
    if (!upiUri) return;
    try {
      await navigator.clipboard.writeText(upiUri);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  }

  return (
    <Modal open={!!target} onClose={onClose} title={target ? `UPI QR · ${target.customer.name}` : "UPI QR"}>
      {target && (
        <div className="space-y-4">
          <div className="flex flex-col items-center rounded-2xl border border-[var(--border)] bg-white p-5 text-slate-900">
            {qrDataUrl ? (
              <img src={qrDataUrl} alt="UPI Payment QR" className="h-56 w-56 rounded-lg" />
            ) : (
              <div className="flex h-56 w-56 items-center justify-center">
                <QrCode className="h-12 w-12 text-slate-400" />
              </div>
            )}
            <div className="mt-2 text-center">
              <div className="text-lg font-extrabold text-violet-700">{formatINR(numericAmount)}</div>
              <div className="text-xs text-slate-500">{upiId}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Amount (₹)">
              <input
                type="number"
                inputMode="decimal"
                min={1}
                step="any"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className={inputClass}
              />
            </Field>
            <Field label="Recipient UPI ID">
              <input
                type="text"
                value={upiId}
                onChange={(e) => handleUpiChange(e.target.value)}
                className={inputClass}
              />
            </Field>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" className="flex-1" onClick={copyUpiLink}>
              {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              {copied ? "Copied" : "Copy UPI Link"}
            </Button>
            <a
              href={upiUri}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-violet-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-violet-700"
            >
              Open UPI App
            </a>
          </div>
        </div>
      )}
    </Modal>
  );
}
