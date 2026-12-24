import type { PaymentMode } from "@/lib/domain/types";

export interface PendingCollectionEntry {
  id: string;
  idempotencyKey: string;
  loanId: string;
  customerId: string;
  customerName: string;
  amount: number;
  date: number;
  mode: PaymentMode;
  notes: string;
  queuedAt: number;
  lastError?: string;
}

const STORAGE_KEY = "kf_pending_collections_v1";

export function loadPendingCollections(): PendingCollectionEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is PendingCollectionEntry =>
        Boolean(x && typeof x === "object" && typeof x.idempotencyKey === "string" && typeof x.loanId === "string")
    );
  } catch {
    return [];
  }
}

export function savePendingCollections(entries: PendingCollectionEntry[]): void {
  if (typeof window === "undefined") return;
  try {
    if (entries.length === 0) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    }
  } catch {
    // ignore storage quota errors
  }
}
