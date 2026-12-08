import { describe, it, expect } from 'vitest';
import { CostLedger, PRICES } from '../src/cost.js';

describe('CostLedger', () => {
  it('prices LLM tokens and web searches, adds TTS, totals usd', () => {
    const l = new CostLedger();
    l.addLlm({ model: 'claude-sonnet-5-5', inputTokens: 1_000_000, outputTokens: 1_000_000, webSearches: 100 });
    l.addTts('elevenlabs', 1000, { usd: 0.3, credits: 1000 });
    const lines = l.lines();
    expect(lines).toHaveLength(2);
    const llm = lines.find((x) => x.kind === 'llm')!;
    const p = PRICES['claude-sonnet-5-5']!;
    expect(llm.usd).toBeCloseTo(p.inputPerM + p.outputPerM + 1, 6);
    expect(llm.unit).toBe('tokens');
    expect(llm.units).toBe(2_000_000);
    expect(lines.find((x) => x.kind === 'tts')).toMatchObject({ provider: 'elevenlabs', units: 1000, unit: 'chars', usd: 0.3, credits: 1000 });
    expect(l.totalUsd()).toBeCloseTo(llm.usd + 0.3, 9);
  });
  it('prices haiku and throws on unknown model', () => {
    const l = new CostLedger();
    l.addLlm({ model: 'claude-haiku-5-5', inputTokens: 1_000_000, outputTokens: 0, webSearches: 0 });
    expect(l.totalUsd()).toBeCloseTo(PRICES['claude-haiku-5-5']!.inputPerM, 9);
    expect(() => l.addLlm({ model: 'gpt-x', inputTokens: 1, outputTokens: 1, webSearches: 0 })).toThrow(/gpt-x/);
  });
});
