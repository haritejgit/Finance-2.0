import type {
  Customer,
  Expense,
  Investment,
  Loan,
  Payment,
  Profile,
  Village,
} from "@/lib/domain/types";
import type { InvestmentPlan } from "@/lib/domain/analytics";

export interface WorkspaceCacheSnapshot {
  version: 2;
  uid: string;
  ownerId: string;
  lastSyncAt: number;
  profile: Profile;
  villages: Village[];
  customers: Customer[];
  loans: Loan[];
  payments: Payment[];
  expenses: Expense[];
  investments: Investment[];
  plans: InvestmentPlan[];
  minimumReserve: number;
  blockedCount: number;
}

const DB_NAME = "kfinance_v2_local_cache";
const STORE_NAME = "snapshots";
const DB_VERSION = 1;

const memorySnapshots = new Map<string, WorkspaceCacheSnapshot>();

function openDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || !("indexedDB" in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "uid" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadCachedWorkspace(uid: string): Promise<WorkspaceCacheSnapshot | null> {
  const mem = memorySnapshots.get(uid);
  if (mem) return mem;

  const db = await openDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(uid);
      req.onsuccess = () => {
        const val = req.result as WorkspaceCacheSnapshot | undefined;
        if (val && val.version === 2) {
          memorySnapshots.set(uid, val);
          resolve(val);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveCachedWorkspace(snapshot: WorkspaceCacheSnapshot): Promise<void> {
  memorySnapshots.set(snapshot.uid, snapshot);
  const db = await openDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(snapshot);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearCachedWorkspace(uid?: string): Promise<void> {
  if (uid) {
    memorySnapshots.delete(uid);
  } else {
    memorySnapshots.clear();
  }
  const db = await openDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      if (uid) {
        store.delete(uid);
      } else {
        store.clear();
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
