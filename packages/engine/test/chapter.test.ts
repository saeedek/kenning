import { describe, expect, it } from 'vitest';
import { FakeLlm } from '../src/llm/fake.js';
import { LlmJsonError } from '../src/llm/types.js';
import { ScriptError, countWords, factCheckChapter, writeChapter } from '../src/chapter.js';
import { GuideRequestSchema, type Outline, type Script } from '../src/types.js';

const req = GuideRequestSchema.parse({ topic: 'Black holes', minutes: 10, hosts: 2 });
const outline: Outline = {
  title: 'T',
  chapters: [
    { index: 1, title: 'One', summary: 'S1', minutes: 5, words: 100, isRecap: false },
    { index: 2, title: 'Two', summary: 'S2', minutes: 5, words: 100, isRecap: true },
  ],
};
const words = (n: number) => Array.from({ length: n }, () => 'word').join(' ');
const reply = (n: number, speaker = 'Teacher') => ({ segments: [{ speaker, text: words(n) }] });

describe('countWords', () => {
  it('counts whitespace-separated words across segments', () => {
    const s: Script = { chapterIndex: 1, segments: [{ speaker: 'A', text: 'a b  c' }, { speaker: 'B', text: ' d\ne ' }] };
    expect(countWords(s)).toBe(5);
  });
});

describe('writeChapter', () => {
  it('returns the script with 1-based chapterIndex and no warnings when in budget', async () => {
    const llm = new FakeLlm([reply(100)]);
    const r = await writeChapter(req, outline, 2, [], llm, 'prev');
    expect(r.script.chapterIndex).toBe(2);
    expect(r.warnings).toEqual([]);
    expect(r.usage).toHaveLength(1);
    expect(llm.calls[0]!.model).toBe('claude-sonnet-5-5');
  });

  it('retries once on a wrong speaker, then succeeds', async () => {
    const llm = new FakeLlm([reply(100, 'Bob'), reply(100)]);
    const r = await writeChapter(req, outline, 1, [], llm);
    expect(llm.calls).toHaveLength(2);
    expect(r.usage).toHaveLength(2);
    expect(r.script.segments[0]!.speaker).toBe('Teacher');
  });

  it('throws ScriptError after a second wrong-speaker reply', async () => {
    const llm = new FakeLlm([reply(100, 'Bob'), reply(100, 'Bob')]);
    await expect(writeChapter(req, outline, 1, [], llm)).rejects.toBeInstanceOf(ScriptError);
    expect(llm.calls).toHaveLength(2);
  });

  it('counts an LlmJsonError on the first call as retriable', async () => {
    let n = 0;
    const llm = new FakeLlm(() => {
      if (n++ === 0) throw new LlmJsonError('bad');
      return reply(100);
    });
    const r = await writeChapter(req, outline, 1, [], llm);
    expect(r.script.segments).toHaveLength(1);
    expect(llm.calls).toHaveLength(2);
  });

  it('requests exactly one rewrite at 70% of budget, naming target and actual counts', async () => {
    const llm = new FakeLlm([reply(70), reply(100)]);
    const r = await writeChapter(req, outline, 1, [], llm);
    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[1]!.prompt).toContain('70 words');
    expect(llm.calls[1]!.prompt).toContain('100 words');
    expect(countWords(r.script)).toBe(100);
    expect(r.warnings).toEqual([]);
    expect(r.usage).toHaveLength(2);
  });

  it('accepts a second miss with a warning', async () => {
    const llm = new FakeLlm([reply(70), reply(72)]);
    const r = await writeChapter(req, outline, 1, [], llm);
    expect(llm.calls).toHaveLength(2);
    expect(countWords(r.script)).toBe(72);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/72/);
  });

  it('passes sources into the prompt and disables web search', async () => {
    const llm = new FakeLlm([reply(100)]);
    await writeChapter(req, outline, 1, [{ title: 'Doc', text: 'ZZSOURCEFACT' }], llm);
    expect(llm.calls[0]!.prompt).toContain('ZZSOURCEFACT');
    expect(llm.calls[0]!.webSearch).toBe(false);
  });

  it('uses web search when there are no sources', async () => {
    const llm = new FakeLlm([reply(100)]);
    await writeChapter(req, outline, 1, [], llm);
    expect(llm.calls[0]!.webSearch).toBe(true);
  });

  it('attaches usage spent so far to ScriptError', async () => {
    const llm = new FakeLlm([reply(100, 'Bob'), reply(100, 'Bob')]);
    const err = await writeChapter(req, outline, 1, [], llm).catch((e) => e);
    expect(err).toBeInstanceOf(ScriptError);
    expect((err as ScriptError).usage).toHaveLength(2);
  });

  it('rejects an out-of-range chapter index', async () => {
    await expect(writeChapter(req, outline, 9, [], new FakeLlm([]))).rejects.toThrow(RangeError);
  });
});

describe('factCheckChapter', () => {
  const script: Script = {
    chapterIndex: 1,
    segments: [
      { speaker: 'Teacher', text: 'Light is slow.' },
      { speaker: 'Learner', text: 'Really?' },
    ],
  };

  it('returns the corrected script and issue strings, using haiku', async () => {
    const llm = new FakeLlm([
      {
        segments: [
          { speaker: 'Teacher', text: 'Light is fast.' },
          { speaker: 'Learner', text: 'Really?' },
        ],
        changes: [{ segment: 1, claim: 'Light is slow', problem: 'wrong', fix: 'Light is fast' }],
      },
    ]);
    const r = await factCheckChapter(script, [], llm);
    expect(llm.calls[0]!.model).toBe('claude-haiku-5-5');
    expect(r.script.segments[0]!.text).toBe('Light is fast.');
    expect(r.script.chapterIndex).toBe(1);
    expect(r.issues).toEqual(['Light is slow: wrong → Light is fast']);
    expect(r.usage).toHaveLength(1);
  });

  it('returns no issues when nothing changed', async () => {
    const llm = new FakeLlm([{ segments: script.segments, changes: [] }]);
    const r = await factCheckChapter(script, [], llm);
    expect(r.issues).toEqual([]);
    expect(r.script).toEqual(script);
  });

  it('rejects a correction that introduces new speakers', async () => {
    const llm = new FakeLlm([
      {
        segments: [{ speaker: 'Expert', text: 'Light is fast.' }],
        changes: [{ segment: 1, claim: 'c', problem: 'p', fix: 'f' }],
      },
    ]);
    const r = await factCheckChapter(script, [], llm);
    expect(r.script).toEqual(script);
    expect(r.issues.some((i) => /rejected/i.test(i))).toBe(true);
  });

  it('rejects a correction that changes the segment count', async () => {
    const llm = new FakeLlm([
      {
        segments: [
          { speaker: 'Teacher', text: 'Light is fast.' },
          { speaker: 'Learner', text: 'Really?' },
          { speaker: 'Teacher', text: 'Yes.' },
        ],
        changes: [{ segment: 1, claim: 'c', problem: 'p', fix: 'f' }],
      },
    ]);
    const r = await factCheckChapter(script, [], llm);
    expect(r.script).toEqual(script);
    expect(r.issues).toContain('c: p → f');
    expect(r.issues.some((i) => /rejected.*segment count/i.test(i))).toBe(true);
  });

  it('rejects a correction that moves the word count more than 15%', async () => {
    const long: Script = {
      chapterIndex: 2,
      segments: [
        { speaker: 'Teacher', text: words(100) },
        { speaker: 'Learner', text: words(100) },
      ],
    };
    const shrunk = new FakeLlm([
      { segments: [{ speaker: 'Teacher', text: words(60) }, { speaker: 'Learner', text: words(100) }], changes: [] },
    ]);
    const r = await factCheckChapter(long, [], shrunk);
    expect(r.script).toEqual(long);
    expect(r.issues.some((i) => /rejected.*word count/i.test(i))).toBe(true);

    const within = new FakeLlm([
      { segments: [{ speaker: 'Teacher', text: words(80) }, { speaker: 'Learner', text: words(100) }], changes: [] },
    ]);
    const ok = await factCheckChapter(long, [], within);
    expect(countWords(ok.script)).toBe(180);
    expect(ok.issues).toEqual([]);
  });
});
