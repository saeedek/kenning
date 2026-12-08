import type { CostLine } from './types.js';
import type { LlmUsage } from './llm/types.js';

/** USD per million tokens (Claude API pricing, cached 2026-11-03). Haiku 5.5 rates apply to prompts up to 100K tokens. */
export const PRICES: Record<string, { inputPerM: number; outputPerM: number }> = {
  'claude-sonnet-5-5': { inputPerM: 2, outputPerM: 10 },
  'claude-haiku-5-5': { inputPerM: 0.1, outputPerM: 0.5 },
};
export const WEB_SEARCH_USD_PER_1000 = 10;

export class CostLedger {
  private readonly items: CostLine[] = [];

  addLlm(u: LlmUsage): void {
    const p = PRICES[u.model];
    if (!p) throw new Error(`Unknown model for pricing: ${u.model}`);
    const usd =
      (u.inputTokens * p.inputPerM + u.outputTokens * p.outputPerM) / 1_000_000 +
      (u.webSearches * WEB_SEARCH_USD_PER_1000) / 1000;
    this.items.push({ kind: 'llm', provider: 'anthropic', model: u.model, units: u.inputTokens + u.outputTokens, unit: 'tokens', usd });
  }

  addTts(provider: string, chars: number, cost: { usd: number; credits?: number }): void {
    const line: CostLine = { kind: 'tts', provider, units: chars, unit: 'chars', usd: cost.usd };
    if (cost.credits !== undefined) line.credits = cost.credits;
    this.items.push(line);
  }

  lines(): CostLine[] {
    return this.items.map((l) => ({ ...l }));
  }

  totalUsd(): number {
    return this.items.reduce((s, l) => s + l.usd, 0);
  }
}
