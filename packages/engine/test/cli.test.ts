import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseGuideArgs } from '../src/cli/guide.js';
import { assertKeys } from '../src/cli/env.js';
import { parseRows, runListenTest, summaryMarkdown } from '../src/cli/listen-test.js';
import {
  assertWithinCreditLimit,
  creditLimit,
  estimateCredits,
  writeGuideFolder,
} from '../src/cli/write-output.js';
import type { Llm } from '../src/llm/types.js';
import type { GuideResult } from '../src/pipeline.js';
import type { TtsProvider } from '../src/tts/types.js';
import type { Outline } from '../src/types.js';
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
  it('estimates words x 6 x 0.5', () => {
    expect(estimateCredits(outline, 'normal')).toBe(3000);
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
