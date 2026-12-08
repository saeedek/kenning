import { describe, expect, it } from 'vitest';
import type { renderChapter } from '../src/audio.js';
import { FACTCHECK_MODEL, WRITE_MODEL } from '../src/chapter.js';
import { FakeLlm } from '../src/llm/fake.js';
import type { LlmJsonOptions } from '../src/llm/types.js';
import { makeGuide } from '../src/pipeline.js';
import { DISCLOSURE_LINE } from '../src/prompts/chapter.js';
import type { TtsProvider } from '../src/tts/types.js';
import { GuideRequestSchema, type Script, type Segment } from '../src/types.js';

/**
 * End to end through the real planOutline, writeChapter and factCheckChapter with a scripted FakeLlm
 * and a fake renderer: no network, no ffmpeg.
 */
describe('makeGuide integration', () => {
  it('produces a disclosed, voiced, costed guide from real prompts', async () => {
    const req = GuideRequestSchema.parse({ topic: 'Tides', minutes: 10, hosts: 2 });
    const words = (n: number) => Array.from({ length: n }, () => 'tide').join(' ');
    const writePrompts: string[] = [];
    let lastWritten: Segment[] = [];

    const llm = new FakeLlm((opts: LlmJsonOptions<unknown>) => {
      if (opts.model === FACTCHECK_MODEL) return { segments: lastWritten, changes: [] };
      const m = /Write chapter (\d+) of \d+/.exec(opts.prompt);
      if (!m) {
        return {
          title: 'Tides',
          chapters: [
            { title: 'Why the sea moves', summary: 'The moon pulls.' },
            { title: 'Spring and neap', summary: 'Sun and moon together.' },
            { title: 'Recap', summary: 'Quiz and next steps.' },
          ],
        };
      }
      writePrompts.push(opts.prompt);
      const target = Number(/about (\d+) words/.exec(opts.prompt)![1]);
      const half = Math.floor(target / 2);
      // The Learner opens and the disclosure is missing: the pipeline must repair chapter 1.
      lastWritten = [
        { speaker: 'Learner', text: words(half) },
        { speaker: 'Teacher', text: words(target - half) },
      ];
      return { segments: lastWritten };
    });

    const voiceMaps: Record<string, string>[] = [];
    const render = (async (script: Script, _tts: TtsProvider, voices: Record<string, string>) => {
      voiceMaps.push(voices);
      const n = script.segments.reduce((s, x) => s + x.text.split(/\s+/).length, 0);
      return { audio: Buffer.from(`a${script.chapterIndex}`), seconds: (n / 150) * 60, chars: n * 5 };
    }) as typeof renderChapter;
    const tts: TtsProvider = {
      id: 'openai',
      defaultVoices: ['v-one', 'v-two', 'v-three'],
      synthesize: async () => Buffer.alloc(0),
      cost: (chars) => ({ usd: chars / 1e6 }),
    };

    const res = await makeGuide(req, {
      llm, tts, render, sources: [], fetch: globalThis.fetch, readFile: async () => Buffer.alloc(0),
    });

    expect(res.chapters.map((c) => c.index)).toEqual([1, 2, 3]);
    expect(writePrompts[0]).toContain(DISCLOSURE_LINE);
    expect(res.chapters[0]!.script.segments[0]).toEqual({ speaker: 'Teacher', text: DISCLOSURE_LINE });
    expect(res.chapters[1]!.script.segments[0]!.text).not.toContain(DISCLOSURE_LINE);

    const recapPrompt = writePrompts.find((p) => p.includes('Write chapter 3 of 3'))!;
    expect(recapPrompt).toMatch(/3 quiz questions/);
    expect(recapPrompt).toMatch(/what to learn next/i);

    for (const v of voiceMaps) expect(v).toEqual({ Teacher: 'v-one', Learner: 'v-two' });

    const costs = res.report.costs;
    const llmLines = (model: string) => costs.filter((c) => c.kind === 'llm' && c.model === model).length;
    expect(llmLines(WRITE_MODEL)).toBe(1 + 3); // outline + three chapter writes
    expect(llmLines(FACTCHECK_MODEL)).toBe(3);
    expect(costs.filter((c) => c.kind === 'tts' && c.provider === 'openai')).toHaveLength(3);
    expect(res.report.warnings).toEqual([]);
    expect(res.report.factCheckIssues).toEqual([]);
  });
});
