const inrFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2,
});

const inrWholeFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

const numberFormatter = new Intl.NumberFormat("en-IN", {
  maximumFractionDigits: 2,
});

export function toFiniteNumber(value: unknown, fallback = 0): number {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export function formatINR(amount: number, opts?: { whole?: boolean }): string {
  const safe = toFiniteNumber(amount, 0);
  if (opts?.whole || Number.isInteger(safe)) {
    return inrWholeFormatter.format(safe);
  }
  return inrFormatter.format(safe);
}

export function formatIndianNumber(value: number): string {
  return numberFormatter.format(toFiniteNumber(value, 0));
}

export function formatBookNumber(numericalId: number | null | undefined, internalId?: string): string {
  if (typeof numericalId === "number" && Number.isInteger(numericalId) && numericalId >= 0) {
    return `#${String(numericalId).padStart(4, "0")}`;
  }
  if (internalId && internalId.length > 0) {
    return `ID:${internalId.slice(0, 6)}`;
  }
  return "NEW";
}

export function maskAadhaar(aadhaar: string | null | undefined): string {
  const digits = (aadhaar ?? "").replace(/\D/g, "");
  if (digits.length !== 12) return digits ? `XXXX-${digits.slice(-4)}` : "";
  return `XXXX-XXXX-${digits.slice(8)}`;
}

export function normalizeIndianPhoneForWhatsApp(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (/^[6-9]\d{9}$/.test(digits)) {
    return `91${digits}`;
  }
  if (/^91[6-9]\d{9}$/.test(digits)) {
    return digits;
  }
  return null;
}

export function digitsOnly(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "");
}
