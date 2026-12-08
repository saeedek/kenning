import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Outline, Script } from '../src/types.js';
import { GuideRequestSchema } from '../src/types.js';
import type { Llm } from '../src/llm/types.js';
import type { TtsProvider } from '../src/tts/types.js';

const h = vi.hoisted(() => ({
  log: [] as string[],
  writeOutlines: [] as unknown[],
  previous: {} as Record<number, string | undefined>,
  speaker: 'Narrator',
  lead: '',
  issues: [] as string[],
  warnings: [] as string[],
}));

vi.mock('../src/outline.js', async () => {
  const { planChapters, wordBudget } = await import('../src/length.js');
  return {
    planOutline: async (req: { minutes: number; pace: 'normal' }) => ({
      outline: {
        title: 'T',
        chapters: planChapters(req.minutes).map((m, i, a) => ({
          index: i + 1,
          title: `C${i + 1}`,
          summary: `S${i + 1}`,
          minutes: m,
          words: wordBudget(m, req.pace),
          isRecap: i === a.length - 1,
        })),
      },
      usage: [{ model: 'claude-sonnet-5-5', inputTokens: 1000, outputTokens: 1000, webSearches: 0 }],
    }),
  };
});

vi.mock('../src/chapter.js', async (orig) => {
  const actual = await orig<typeof import('../src/chapter.js')>();
  return {
    ...actual,
    writeChapter: async (_req: unknown, outline: Outline, index: number, _s: unknown, _l: unknown, prev?: string) => {
      h.log.push(`write:${index}`);
      const ch = outline.chapters.find((c) => c.index === index)!;
      h.writeOutlines.push([index, ch.words, ch.minutes]);
      h.previous[index] = prev;
      await new Promise((r) => setTimeout(r, 5));
      const words = outline.chapters.find((c) => c.index === index)!.words;
      const script: Script = { chapterIndex: index, segments: [{ speaker: h.speaker, text: h.lead + Array(words).fill('w').join(' ') }] };
      return { script, usage: [{ model: 'claude-sonnet-5-5', inputTokens: 10, outputTokens: 10, webSearches: 0 }], warnings: [...h.warnings] };
    },
    factCheckChapter: async (script: Script) => ({
      script,
      issues: [...h.issues],
      usage: [{ model: 'claude-haiku-5-5', inputTokens: 10, outputTokens: 10, webSearches: 0 }],
    }),
  };
});

const { makeGuide, revoiceGuide } = await import('../src/pipeline.js');
const { DISCLOSURE_LINE } = await import('../src/prompts/chapter.js');

const req = GuideRequestSchema.parse({ topic: 'Black holes', minutes: 30 });
const tts: TtsProvider = {
  id: 'openai',
  defaultVoices: ['v1', 'v2', 'v3'],
  synthesize: async () => Buffer.from('x'),
  cost: (chars) => ({ usd: chars / 1000 }),
};
const llm = {} as Llm;
const base = { llm, tts, sources: [], fetch: globalThis.fetch, readFile: async () => Buffer.alloc(0) };

let maxInFlight = 0;
/** Fake render: audio runs 10% longer than 150 wpm speech would. */
const makeRender = (factor = 1.1) =>
  (async (script: Script) => {
    const idx = script.chapterIndex;
    await new Promise((r) => setTimeout(r, 5));
    h.log.push(`voice:${idx}`);
    const words = script.segments.reduce((n, s) => n + s.text.split(' ').length, 0);
    return { audio: Buffer.from(`a${idx}`), seconds: (words / 150) * 60 * factor, chars: words * 2 };
  }) as unknown as typeof import('../src/audio.js').renderChapter;

beforeEach(() => {
  h.log.length = 0;
  h.writeOutlines.length = 0;
  h.previous = {};
  h.speaker = 'Narrator';
  h.lead = '';
  h.issues = [];
  h.warnings = [];
  maxInFlight = 0;
});

describe('makeGuide', () => {
  it('fires onOutline before any onChapter and finishes chapter 1 before others write', async () => {
    const order: string[] = [];
    await makeGuide(req, { ...base, render: makeRender() }, {
      onOutline: () => order.push('outline'),
      onChapter: (c) => order.push(`chapter:${c.index}`),
    });
    expect(order[0]).toBe('outline');
    expect(order[1]).toBe('chapter:1');
    const firstOtherWrite = h.log.findIndex((e) => e.startsWith('write:') && e !== 'write:1');
    expect(h.log.indexOf('voice:1')).toBeLessThan(firstOtherWrite);
    expect(h.log.at(-2)).toMatch(/^write:/); // recap is last and alone
  });

  it('runs at most 3 chapters at once and passes the previous summary', async () => {
    const render = makeRender();
    let active = 0;
    const tracked = (async (s: Script, t: TtsProvider, v: Record<string, string>) => {
      const r = await render(s, t, v);
      active--;
      return r;
    }) as typeof render;
    const orig = h.log.push.bind(h.log);
    h.log.push = (...items: string[]) => {
      for (const i of items) if (i.startsWith('write:')) maxInFlight = Math.max(maxInFlight, ++active);
      return orig(...items);
    };
    try {
      const res = await makeGuide({ ...req, minutes: 30 }, { ...base, render: tracked });
      expect(res.chapters.length).toBeGreaterThan(4);
    } finally {
      h.log.push = orig;
    }
    expect(maxInFlight).toBe(3);
    expect(h.previous[1]).toBeUndefined();
    expect(h.previous[3]).toBe('S2');
  });

  it('shrinks the recap budget when audio runs 10% long and stays within 10% of target', async () => {
    const res = await makeGuide(req, { ...base, render: makeRender(1.1) });
    const recap = res.outline.chapters.find((c) => c.isRecap)!;
    const passed = (h.writeOutlines as [number, number][]).find(([i]) => i === recap.index)![1];
    expect(passed).toBeLessThan(recap.words);
    expect(passed).toBeGreaterThanOrEqual(150);
    expect(Math.abs(res.report.deviationPct)).toBeLessThanOrEqual(10);
    expect(res.report.targetSeconds).toBe(1800);
    expect(res.report.deviationPct).toBeCloseTo(((res.report.actualSeconds - 1800) / 1800) * 100, 6);
    expect(res.chapters.map((c) => c.index)).toEqual(res.outline.chapters.map((c) => c.index));
  });

  it('sets recap minutes from the adjusted words at the measured pace', async () => {
    const res = await makeGuide(req, { ...base, render: makeRender(1.1) });
    const recap = res.outline.chapters.find((c) => c.isRecap)!;
    const [, words, minutes] = (h.writeOutlines as [number, number, number][]).find(([i]) => i === recap.index)!;
    const measuredWpm = 150 / 1.1;
    expect(minutes).toBe(Math.round((words / measuredWpm) * 10) / 10);
    expect(minutes).not.toBe(recap.minutes);
  });

  it('clamps the recap to twice its planned words when audio runs fast', async () => {
    const res = await makeGuide(req, { ...base, render: makeRender(0.5) });
    const recap = res.outline.chapters.find((c) => c.isRecap)!;
    const [, words, minutes] = (h.writeOutlines as [number, number, number][]).find(([i]) => i === recap.index)!;
    expect(words).toBe(2 * recap.words);
    expect(minutes).toBe(Math.round((words / 300) * 10) / 10);
  });

  it('collects chapter warnings and fact-check issues into the report, tagged by chapter', async () => {
    h.warnings = ['Word budget missed.'];
    h.issues = ['Light is slow: wrong → Light is fast'];
    const res = await makeGuide({ ...req, minutes: 5 }, { ...base, render: makeRender() });
    expect(res.chapters).toHaveLength(2);
    expect(res.report.warnings).toEqual(['Chapter 1: Word budget missed.', 'Chapter 2: Word budget missed.']);
    expect(res.report.factCheckIssues).toEqual([
      'Chapter 1: Light is slow: wrong → Light is fast',
      'Chapter 2: Light is slow: wrong → Light is fast',
    ]);
  });

  it('measures firstChapterMs from start to chapter 1 and records costs', async () => {
    let t = 0;
    const res = await makeGuide(req, { ...base, render: makeRender(), now: () => (t += 10) });
    expect(res.report.firstChapterMs).toBeGreaterThan(0);
    expect(res.report.firstChapterMs).toBeLessThan(res.report.totalMs);
    expect(res.report.costs.some((c) => c.kind === 'tts' && c.provider === 'openai')).toBe(true);
    expect(res.report.costs.some((c) => c.kind === 'llm' && c.model === 'claude-haiku-5-5')).toBe(true);
  });

  it('prefixes the disclosure line when chapter 1 opens with the first host but omits it', async () => {
    const res = await makeGuide(req, { ...base, render: makeRender() });
    const first = res.chapters[0]!.script.segments;
    expect(first).toHaveLength(1);
    expect(first[0]!.speaker).toBe('Narrator');
    expect(first[0]!.text.startsWith(`${DISCLOSURE_LINE} w w`)).toBe(true);
    expect(res.chapters[1]!.script.segments[0]!.text.startsWith(DISCLOSURE_LINE)).toBe(false);
  });

  it('prepends a disclosure segment for the first host when another host opens chapter 1', async () => {
    h.speaker = 'Learner';
    const res = await makeGuide({ ...req, hosts: 2 }, { ...base, render: makeRender() });
    const first = res.chapters[0]!.script.segments;
    expect(first[0]).toEqual({ speaker: 'Teacher', text: DISCLOSURE_LINE });
    expect(first[1]!.speaker).toBe('Learner');
  });

  it('leaves chapter 1 alone when it already starts with the disclosure line', async () => {
    h.lead = `${DISCLOSURE_LINE} `;
    const res = await makeGuide({ ...req, minutes: 5 }, { ...base, render: makeRender() });
    const segs = res.chapters[0]!.script.segments;
    expect(segs).toHaveLength(1);
    expect(segs[0]!.text.split(DISCLOSURE_LINE)).toHaveLength(2); // exactly once
  });

  it('rejects with the chapter index when a chapter fails', async () => {
    const good = makeRender();
    const failing = (async (s: Script, t: TtsProvider, v: Record<string, string>) => {
      if (s.chapterIndex === 3) throw new Error('tts down');
      return good(s, t, v);
    }) as typeof good;
    const err = await makeGuide(req, { ...base, render: failing }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('Chapter 3');
    expect(err.message).toContain('tts down');
    expect((err.cause as Error).message).toBe('tts down');
  });
});

describe('revoiceGuide', () => {
  it('re-renders scripts with the given voices and keeps the scripts', async () => {
    const seen: Record<string, string>[] = [];
    const render = (async (_s: Script, _t: TtsProvider, v: Record<string, string>) => {
      seen.push(v);
      return { audio: Buffer.from('new'), seconds: 7, chars: 1 };
    }) as unknown as typeof import('../src/audio.js').renderChapter;
    const script: Script = { chapterIndex: 1, segments: [{ speaker: 'Teacher', text: 'a' }, { speaker: 'Learner', text: 'b' }] };
    const old = [{ index: 1, title: 'C1', audio: Buffer.from('old'), seconds: 1, words: 2, script }];
    const out = await revoiceGuide(old, tts, ['x', 'y'], render);
    expect(seen[0]).toMatchObject({ Teacher: 'x', Learner: 'y' });
    expect(out[0]!.audio.toString()).toBe('new');
    expect(out[0]!.seconds).toBe(7);
    expect(out[0]!.script).toBe(script);
  });
});
