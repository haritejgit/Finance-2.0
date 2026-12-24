import { ZodError } from "zod";
import { firebaseApiRouter } from "@/lib/firebase/backend";
import { BackendHttpError } from "@/lib/firebase/backup";

export interface ApiFetchOptions extends RequestInit {
  timeoutMs?: number;
  retries?: number;
  idempotencyKey?: string;
}

export class ApiError extends Error {
  status?: number;
  isNetworkError: boolean;
  isTimeout: boolean;

  constructor(
    message: string,
    opts?: { status?: number; isNetworkError?: boolean; isTimeout?: boolean }
  ) {
    super(message);
    this.name = "ApiError";
    this.status = opts?.status;
    this.isNetworkError = Boolean(opts?.isNetworkError);
    this.isTimeout = Boolean(opts?.isTimeout);
  }
}

export function createIdempotencyKey(prefix = "req"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

export function villageHref(villageId: string): string {
  return `/villages?id=${encodeURIComponent(villageId)}`;
}

export function customerHref(customerId: string): string {
  return `/customers?id=${encodeURIComponent(customerId)}`;
}

export async function apiFetch<T>(url: string, init?: ApiFetchOptions): Promise<T> {
  if (init?.signal?.aborted) {
    throw new ApiError("Request cancelled.");
  }

  const headers: Record<string, string> = {
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  };
  if (init?.idempotencyKey) {
    headers["Idempotency-Key"] = init.idempotencyKey;
  }

  try {
    return await firebaseApiRouter<T>(url, { ...init, headers });
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof BackendHttpError) {
      throw new ApiError(err.message, { status: err.status });
    }
    if (err instanceof ZodError) {
      const firstIssue = err.issues[0];
      throw new ApiError(firstIssue?.message || "Invalid input.", { status: 400 });
    }
    const msg = err instanceof Error ? err.message : "Unable to complete request.";
    const isOffline =
      typeof navigator !== "undefined" && !navigator.onLine
        ? true
        : /unavailable|network|offline|failed to get document because the client is offline/i.test(msg);
    throw new ApiError(msg, { isNetworkError: isOffline });
  }
}
