import { TtsError } from './types.js';
import type { RetryOptions } from './types.js';

function retriable(e: unknown): boolean {
  if (e instanceof TtsError) return e.status === 429 || e.status >= 500;
  return true; // network error thrown by fetch
}

/** Retries on 429, 5xx and network errors; 3 attempts total, exponential backoff. */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const attempts = opts.attempts ?? 3;
  const baseMs = opts.baseMs ?? 500;
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= attempts || !retriable(e)) throw e;
      await new Promise((r) => setTimeout(r, baseMs * 2 ** (i - 1)));
    }
  }
}

/** Shared helper: throw TtsError for non-ok responses. */
export async function ensureOk(provider: TtsError['provider'], res: Response): Promise<Response> {
  if (!res.ok) throw new TtsError(provider, res.status, (await res.text()).slice(0, 300));
  return res;
}
