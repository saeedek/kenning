import type { z } from 'zod';

export type LlmUsage = { model: string; inputTokens: number; outputTokens: number; webSearches: number };

export type LlmJsonOptions<T> = {
  model: string;
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  webSearch?: boolean;
  maxTokens?: number;
};

export interface Llm {
  json<T>(opts: LlmJsonOptions<T>): Promise<{ data: T; usage: LlmUsage }>;
}

export class LlmJsonError extends Error {
  constructor(message: string, readonly raw?: string) {
    super(message);
    this.name = 'LlmJsonError';
  }
}

/** The model declined the request (stop_reason "refusal"). Deliberately not an LlmJsonError, so it is never retried. */
export class LlmRefusalError extends Error {
  constructor(readonly raw?: string) {
    super('The model declined to write this.');
    this.name = 'LlmRefusalError';
  }
}

/** Find the first top-level JSON object in text (tolerates code fences and prose). */
export function extractJsonObject(text: string): unknown {
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i]!;
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          break; // not valid JSON from this start; try the next '{'
        }
      }
    }
  }
  throw new LlmJsonError('No JSON object found in model reply', text);
}

export function validateJson<T>(raw: unknown, schema: z.ZodType<T>, text?: string): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new LlmJsonError(`Reply failed schema validation: ${parsed.error.message}`, text);
  return parsed.data;
}
