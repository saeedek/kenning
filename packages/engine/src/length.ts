import type { Pace } from './types.js';

const WPM: Record<Pace, 130 | 150 | 180> = { relaxed: 130, normal: 150, fast: 180 };

export function wpmFor(pace: Pace): 130 | 150 | 180 {
  return WPM[pace];
}

export function wordBudget(minutes: number, pace: Pace): number {
  return Math.round(minutes * wpmFor(pace));
}

const roundTo = (x: number, step: number) => Math.round(x / step) * step;

/** Minutes per chapter; the last entry is the recap chapter. */
export function planChapters(minutes: number): number[] {
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 30) {
    throw new RangeError(`minutes must be an integer from 5 to 30, got ${minutes}`);
  }
  const recap = roundTo(Math.max(1.5, 0.12 * minutes), 0.5);
  const body = minutes - recap;
  // First chapter is 4 min; every later body chapter must stay within 8 min (hard cap 10).
  const k = body <= 8 ? 1 : 1 + Math.ceil((body - 4) / 8);
  if (k === 1) return [body, recap];
  const first = roundTo(Math.min(4, body / k), 0.25);
  const rest = roundTo((body - first) / (k - 1), 0.25);
  const chapters = [first, ...Array<number>(k - 1).fill(rest)];
  // Rounding remainder goes on the last body chapter so the total is exact.
  chapters[k - 1] = body - first - rest * (k - 2);
  return [...chapters, recap];
}
