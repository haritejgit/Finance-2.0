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

const DEFAULT_TIMEOUT_MS = 15_000;
const RETRYABLE_STATUSES = new Set([502, 503, 504]);

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function apiFetch<T>(url: string, init?: ApiFetchOptions): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const isRead = method === "GET" || method === "HEAD";
  const maxRetries = init?.retries ?? (isRead ? 2 : 0);
  const timeoutMs = init?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const externalSignal = init?.signal;

    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...((init?.headers as Record<string, string> | undefined) ?? {}),
      };
      if (init?.idempotencyKey && !isRead) {
        headers["Idempotency-Key"] = init.idempotencyKey;
      }

      const res = await fetch(url, {
        ...init,
        headers,
        signal: controller.signal,
        cache: "no-store",
      });

      let data: unknown = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }

      if (!res.ok) {
        if (isRead && RETRYABLE_STATUSES.has(res.status) && attempt < maxRetries) {
          await wait(350 * 2 ** attempt);
          continue;
        }
        const errMsg =
          data &&
          typeof data === "object" &&
          "error" in data &&
          typeof (data as { error: unknown }).error === "string"
            ? (data as { error: string }).error
            : `Request failed (${res.status})`;
        throw new ApiError(errMsg, { status: res.status });
      }

      return data as T;
    } catch (err) {
      if (err instanceof ApiError) throw err;

      const aborted = err instanceof DOMException && err.name === "AbortError";
      if (aborted && externalSignal?.aborted && !timedOut) {
        throw new ApiError("Request cancelled.", { isNetworkError: false, isTimeout: false });
      }

      const isTransient = timedOut || !aborted || err instanceof TypeError;
      if (isRead && isTransient && attempt < maxRetries) {
        await wait(350 * 2 ** attempt);
        continue;
      }

      throw new ApiError(
        timedOut
          ? "Request timed out on weak network. Please check your connection and try again."
          : "Network connection error. Please check your signal and try again.",
        { isNetworkError: true, isTimeout: timedOut }
      );
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }
  }

  throw new ApiError("Unable to complete request.", { isNetworkError: true });
}
