import { TtsError } from './types.js';
import type { RetryOptions } from './types.js';

const MAX_RETRY_AFTER_MS = 30_000;
const RATE_LIMIT_FACTOR = 4;

function retriable(e: unknown): boolean {
  if (e instanceof TtsError) return e.status === 429 || e.status >= 500;
  return true; // network error thrown by fetch
}

/** Retry-After as milliseconds (delta-seconds or HTTP date), capped at 30 s; undefined when absent or unparseable. */
export function parseRetryAfter(value: string | undefined, now = Date.now()): number | undefined {
  const v = value?.trim();
  if (!v) return undefined;
  let ms: number;
  if (/^\d+(\.\d+)?$/.test(v)) ms = Number(v) * 1000;
  else {
    const at = Date.parse(v);
    if (Number.isNaN(at)) return undefined;
    ms = at - now;
  }
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, ms));
}

function delayFor(e: unknown, attempt: number, baseMs: number): number {
  if (e instanceof TtsError && (e.status === 429 || e.status === 503)) {
    const hinted = parseRetryAfter(e.retryAfter);
    if (hinted !== undefined) return hinted;
  }
  const base = e instanceof TtsError && e.status === 429 ? baseMs * RATE_LIMIT_FACTOR : baseMs;
  return base * 2 ** (attempt - 1);
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Retries on 429, 5xx and network errors; 3 attempts total, exponential backoff.
 * 429 and 503 honour Retry-After (capped at 30 s); 429 otherwise backs off 2 s, 4 s.
 */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const attempts = opts.attempts ?? 3;
  const baseMs = opts.baseMs ?? 500;
  const sleep = opts.sleep ?? defaultSleep;
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= attempts || !retriable(e)) throw e;
      await sleep(delayFor(e, i, baseMs));
    }
  }
}

/** Shared helper: throw TtsError for non-ok responses. */
export async function ensureOk(provider: TtsError['provider'], res: Response): Promise<Response> {
  if (!res.ok) {
    const retryAfter = res.headers.get('retry-after') ?? undefined;
    throw new TtsError(provider, res.status, (await res.text()).slice(0, 300), retryAfter);
  }
  return res;
}
