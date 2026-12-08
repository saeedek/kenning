import { describe, expect, it } from 'vitest';
import { planChapters, wordBudget, wpmFor } from '../src/length.js';

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe('planChapters', () => {
  it('plans the preset lengths', () => {
    expect(planChapters(10)).toEqual([4, 4.5, 1.5]);
    expect(planChapters(20)).toEqual([4, 6.75, 6.75, 2.5]);
    expect(planChapters(30)).toEqual([4, 7.5, 7.5, 7.5, 3.5]);
  });
  it('handles short guides with a single body chapter', () => {
    expect(planChapters(5)).toEqual([3.5, 1.5]);
  });
  it('sums exactly with quarter-minute chapters for every valid length', () => {
    for (let m = 5; m <= 30; m++) {
      const plan = planChapters(m);
      expect(sum(plan)).toBe(m);
      for (const c of plan) expect(c * 4).toBe(Math.round(c * 4));
      for (const c of plan.slice(0, -1)) expect(c).toBeLessThanOrEqual(10);
      if (plan.length > 2) for (const c of plan.slice(0, -1)) expect(c).toBeGreaterThanOrEqual(4);
    }
  });
  it('rejects out-of-range or non-integer minutes', () => {
    for (const m of [4, 31, 0, -1, 7.5, NaN]) expect(() => planChapters(m)).toThrow(RangeError);
  });
});

describe('wpm and word budget', () => {
  it('maps pace to words per minute', () => {
    expect(wpmFor('relaxed')).toBe(130);
    expect(wpmFor('normal')).toBe(150);
    expect(wpmFor('fast')).toBe(180);
  });
  it('computes rounded word budgets', () => {
    expect(wordBudget(30, 'fast')).toBe(5400);
    expect(wordBudget(1.5, 'relaxed')).toBe(195);
    expect(wordBudget(6.75, 'relaxed')).toBe(878);
  });
});
