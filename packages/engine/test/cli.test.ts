import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseGuideArgs } from '../src/cli/guide.js';
import { assertEnoughVoices, assertKeys, makeProvider, voicesFromEnv, VOICES } from '../src/cli/env.js';
import { mmss, parseRows, runListenTest, summaryMarkdown } from '../src/cli/listen-test.js';
import {
  assertWithinCreditLimit,
  creditLimit,
  estimateCredits,
  writeGuideFolder,
} from '../src/cli/write-output.js';
import type { Llm } from '../src/llm/types.js';
import type { GuideResult } from '../src/pipeline.js';
import type { TtsProvider } from '../src/tts/types.js';
import { GuideRequestSchema, type Outline } from '../src/types.js';
import type { Row } from '../src/cli/listen-test.js';
import type { makeGuide } from '../src/pipeline.js';
import type { renderChapter } from '../src/audio.js';
import { readFileSync } from 'node:fs';

const base = ['--topic', 'vaccines', '--minutes', '10', '--voice', 'openai'];

describe('parseGuideArgs', () => {
  it('maps flags to a valid GuideRequest', () => {
    const a = parseGuideArgs([
      ...base, '--level', 'intermediate', '--style', 'stories', '--pace', 'fast', '--hosts', '2',
      '--background', 'IT', '--note', 'short', '--url', 'https://x.test/a', '--out', 'out/x',
    ]);
    expect(a.voice).toBe('openai');
    expect(a.out).toBe('out/x');
    expect(a.req).toEqual({
      topic: 'vaccines', minutes: 10, level: 'intermediate', style: 'stories', pace: 'fast', hosts: 2,
      background: 'IT', note: 'short', source: { kind: 'url', url: 'https://x.test/a' },
    });
  });
  it('maps --pdf and applies defaults', () => {
    const a = parseGuideArgs([...base, '--pdf', 'a.pdf']);
    expect(a.req.source).toEqual({ kind: 'pdf', path: 'a.pdf' });
    expect(a.req.pace).toBe('normal');
    expect(a.out).toBe('out/guide');
  });
  it('rejects --minutes 45', () => {
    expect(() => parseGuideArgs(['--topic', 't', '--minutes', '45', '--voice', 'openai'])).toThrow(/minutes/);
  });
  it('rejects a bad voice, two sources and unknown flags', () => {
    expect(() => parseGuideArgs(['--topic', 't', '--minutes', '10', '--voice', 'x'])).toThrow(/--voice/);
    expect(() => parseGuideArgs([...base, '--pdf', 'a', '--url', 'b'])).toThrow(/at most one/);
    expect(() => parseGuideArgs([...base, '--bogus', '1'])).toThrow();
  });
});

const outline: Outline = {
  title: 'T',
  chapters: [
    { index: 1, title: 'One', summary: 's', minutes: 4, words: 600, isRecap: false },
    { index: 2, title: 'Two', summary: 's', minutes: 4, words: 400, isRecap: true },
  ],
};

describe('writeGuideFolder', () => {
  it('writes the five artifacts with zero-padded chapter names', async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'kn-')), 'nested', 'g');
    const mk = (index: number, text: string) => ({
      index, title: `Ch ${index}`, audio: Buffer.from(`mp3-${index}`), seconds: 60, words: 2,
      script: { chapterIndex: index, segments: [{ speaker: 'Teacher', text }, { speaker: 'Learner', text: 'Why?' }] },
    });
    const result: GuideResult = {
      outline,
      chapters: [mk(1, 'Hello'), mk(2, 'Bye')],
      sources: [{ title: 'Src', url: 'https://s.test', text: 'x' }],
      report: { request: { topic: 't', minutes: 5, level: 'beginner', style: 'examples', pace: 'normal', hosts: 2 }, outline,
        firstChapterMs: 1, totalMs: 2, targetSeconds: 300, actualSeconds: 120, deviationPct: -60, costs: [] },
    };
    await writeGuideFolder(dir, result);
    expect((await readdir(dir)).sort()).toEqual(
      ['chapter-01.mp3', 'chapter-02.mp3', 'outline.json', 'report.json', 'sources.md', 'transcript.md'],
    );
    expect((await readFile(join(dir, 'chapter-02.mp3'))).toString()).toBe('mp3-2');
    const t = await readFile(join(dir, 'transcript.md'), 'utf8');
    expect(t).toContain('## 1. Ch 1');
    expect(t).toContain('**Teacher:** Hello');
    expect(t).toContain('**Learner:** Why?');
    expect(await readFile(join(dir, 'sources.md'), 'utf8')).toContain('Src - https://s.test');
    expect(JSON.parse(await readFile(join(dir, 'outline.json'), 'utf8')).title).toBe('T');
    expect(JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')).deviationPct).toBe(-60);
  });
});

describe('spend guard', () => {
  it('estimates words x 6 x 1 (v4 credits)', () => {
    expect(estimateCredits(outline, 'normal')).toBe(6000);
  });
  it('reads the limit, defaulting to 100000 when unset or empty', () => {
    expect(creditLimit({})).toBe(100000);
    expect(creditLimit({ ELEVENLABS_CREDIT_LIMIT: '' })).toBe(100000);
    expect(creditLimit({ ELEVENLABS_CREDIT_LIMIT: '500' })).toBe(500);
  });
  it('refuses over the limit with a clear message', () => {
    expect(() => assertWithinCreditLimit(70200, 70200)).not.toThrow();
    expect(() => assertWithinCreditLimit(70201, 1000)).toThrow(/ELEVENLABS_CREDIT_LIMIT.*70201|70201.*ELEVENLABS_CREDIT_LIMIT/s);
  });
  it('the listen test refuses before any TTS or LLM call', async () => {
    const calls: string[] = [];
    const tts = (id: TtsProvider['id']): TtsProvider => ({
      id, defaultVoices: ['a', 'b', 'c'],
      synthesize: async () => { calls.push(id); return Buffer.from('x'); },
      cost: () => ({ usd: 0 }),
    });
    const llm: Llm = { json: async () => { calls.push('llm'); throw new Error('no'); } };
    const rows = parseRows(readFileSync('listen-test.yaml', 'utf8'));
    await expect(
      runListenTest(rows, {
        llm, providers: [tts('elevenlabs'), tts('openai')], limit: 1000, outDir: join(tmpdir(), 'kn-never'),
        fetch, readFile: async () => Buffer.alloc(0), log: () => undefined,
      }),
    ).rejects.toThrow(/ELEVENLABS_CREDIT_LIMIT/);
    expect(calls).toEqual([]);
  });
});

describe('listen-test.yaml', () => {
  const rows = parseRows(readFileSync('listen-test.yaml', 'utf8'));
  it('has five 30-minute rows; the two placeholder rows are skipped', () => {
    expect(rows).toHaveLength(5);
    expect(rows.map((r) => r.req === null)).toEqual([false, false, false, true, true]);
    expect(rows.every((r) => r.req === null || r.req.minutes === 30)).toBe(true);
    expect(rows[1]!.req).toMatchObject({ level: 'intermediate', style: 'examples', hosts: 2, background: 'IT' });
  });
  it('summary rounds durations before splitting minutes and seconds', () => {
    expect(mmss(119.6)).toBe('2:00');
    expect(mmss(59.4)).toBe('0:59');
    expect(mmss(1800)).toBe('30:00');
  });
  it('summary marks skipped rows', () => {
    expect(summaryMarkdown(rows, [])).toContain('skipped: no source chosen yet');
  });
});

describe('assertKeys', () => {
  it('names missing variables but never values', () => {
    expect(() => assertKeys(['openai'], { ANTHROPIC_API_KEY: 'sk-secret' })).toThrow(/OPENAI_API_KEY/);
    try { assertKeys(['openai'], { ANTHROPIC_API_KEY: 'sk-secret' }); } catch (e) { expect(String(e)).not.toContain('sk-secret'); }
    expect(() => assertKeys(['openai'], { ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'b' })).not.toThrow();
  });
});

describe('listen test runs', () => {
  const mkReq = (topic: string) => GuideRequestSchema.parse({ topic, minutes: 30 });
  const rows: Row[] = [{ n: 1, req: mkReq('one') }, { n: 2, req: mkReq('two') }];
  // 4,500 words per guide -> 27,000 ElevenLabs credits each, same as the request estimate.
  const guideOutline: Outline = {
    title: 'G',
    chapters: [
      { index: 1, title: 'A', summary: 's', minutes: 26, words: 3900, isRecap: false },
      { index: 2, title: 'R', summary: 's', minutes: 4, words: 600, isRecap: true },
    ],
  };
  const provider = (id: TtsProvider['id']): TtsProvider => ({
    id, defaultVoices: ['a', 'b', 'c'], synthesize: async () => Buffer.from('x'), cost: () => ({ usd: 0.01 }),
  });

  function harness(failOn?: string) {
    const generated: string[] = [];
    const rendered: string[] = [];
    const gen = (async (req, deps, events) => {
      if (req.topic === failOn) throw new Error(`boom ${req.topic}`);
      generated.push(`${req.topic}:${deps.tts.id}`);
      events?.onOutline?.(guideOutline);
      const script = { chapterIndex: 1, segments: [{ speaker: 'Narrator', text: 'This guide was written and voiced by AI.' }] };
      const chapters = guideOutline.chapters.map((c) => ({
        index: c.index, title: c.title, audio: Buffer.from('mp3'), seconds: c.minutes * 60, words: c.words,
        script: { ...script, chapterIndex: c.index },
      }));
      return {
        outline: guideOutline, chapters, sources: [],
        report: { request: req, outline: guideOutline, firstChapterMs: 5, totalMs: 9, targetSeconds: 1800,
          actualSeconds: 1800, deviationPct: 0, costs: [], warnings: ['Chapter 1: w'], factCheckIssues: ['a', 'b'] },
      };
    }) as typeof makeGuide;
    const render = (async (_s, tts) => {
      rendered.push(tts.id);
      return { audio: Buffer.from('mp3'), seconds: 900, chars: 10 };
    }) as typeof renderChapter;
    return { generated, rendered, gen, render };
  }

  const deps = (outDir: string, h: ReturnType<typeof harness>, limit = 100_000) => ({
    llm: {} as Llm, providers: [provider('openai'), provider('elevenlabs')], limit, outDir,
    fetch, readFile: async () => Buffer.alloc(0), log: () => undefined, makeGuide: h.gen, render: h.render,
  });

  it('voices ElevenLabs last so it only revoices finished scripts', () => {
    expect(VOICES.at(-1)).toBe('elevenlabs');
    expect(VOICES[0]).not.toBe('elevenlabs');
  });

  it('skips guides and providers that already have a report on rerun', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kn-lt-'));
    const a = harness();
    const firstSummary = await runListenTest(rows, deps(dir, a));
    expect(a.generated).toEqual(['one:openai', 'two:openai']);
    expect(a.rendered.filter((id) => id === 'elevenlabs')).toHaveLength(4);
    expect(JSON.parse(await readFile(join(dir, '1', 'guide.json'), 'utf8')).chapters).toHaveLength(2);

    const b = harness();
    const again = await runListenTest(rows, deps(dir, b));
    expect(b.generated).toEqual([]);
    expect(b.rendered).toEqual([]);
    expect(again).toBe(firstSummary);

    // Only ElevenLabs is missing for guide 2: revoice it from the saved script, no rewrite.
    await rm(join(dir, '2', 'elevenlabs'), { recursive: true });
    const c = harness();
    await runListenTest(rows, deps(dir, c));
    expect(c.generated).toEqual([]);
    expect(c.rendered).toEqual(['elevenlabs', 'elevenlabs']);
    expect(await readdir(join(dir, '2', 'elevenlabs'))).toContain('report.json');
  });

  it('writes summary.md after each guide', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kn-lt-'));
    const h = harness('two');
    await expect(runListenTest(rows, deps(dir, h))).rejects.toThrow(/boom two/);
    const summary = await readFile(join(dir, 'summary.md'), 'utf8');
    expect(summary).toMatch(/## Guide 1: one\n\n\| Provider/);
    expect(summary).toContain('| elevenlabs |');
    expect(summary).toMatch(/\| openai \|.*\| 1 \| 2 \|\n/); // warning and fact-check issue counts
    expect(summary).toMatch(/## Guide 2: two\n\nnot run yet/);
  });

  it('counts only ElevenLabs work still to do in the spend guard', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kn-lt-'));
    // One guide's worth of credits fits; two do not.
    await expect(runListenTest(rows, deps(dir, harness(), 40_000))).rejects.toThrow(/ELEVENLABS_CREDIT_LIMIT/);
    await runListenTest([rows[0]!], deps(dir, harness(), 40_000));
    const h = harness();
    await runListenTest(rows, deps(dir, h, 40_000));
    expect(h.generated).toEqual(['two:openai']);
  });
});

describe('voice choice', () => {
  it('reads <PROVIDER>_VOICES as a comma list in host order', () => {
    expect(voicesFromEnv('elevenlabs', { ELEVENLABS_VOICES: ' a1, b2 ,c3 ' })).toEqual(['a1', 'b2', 'c3']);
    expect(voicesFromEnv('elevenlabs', { ELEVENLABS_VOICES: '' })).toBeUndefined();
    expect(voicesFromEnv('gemini', {})).toBeUndefined();
  });
  it('makeProvider uses the configured voices instead of the built-in ones', () => {
    const p = makeProvider('elevenlabs', { ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICES: 'x,y' });
    expect(p.defaultVoices).toEqual(['x', 'y']);
    expect(makeProvider('elevenlabs', { ELEVENLABS_API_KEY: 'k' }).defaultVoices).toHaveLength(3);
  });
  it('refuses when a guide has more hosts than voices', () => {
    const p = makeProvider('elevenlabs', { ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICES: 'x,y' });
    expect(() => assertEnoughVoices(p, 2, 'elevenlabs')).not.toThrow();
    expect(() => assertEnoughVoices(p, 3, 'elevenlabs')).toThrow(/3 hosts need 3 voices.*ELEVENLABS_VOICES lists 2/);
  });
});
