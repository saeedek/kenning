import { describe, it, expect, beforeAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { renderChapter, probeDurationSeconds } from '../src/audio.js';
import type { TtsProvider } from '../src/tts/types.js';

let silent: Buffer;
beforeAll(() => {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '1', '-b:a', '128k', '-f', 'mp3', 'pipe:1'], { maxBuffer: 1 << 24 });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
  silent = r.stdout;
});

function fakeTts() {
  const calls: Array<{ text: string; voice: string }> = [];
  const tts: TtsProvider = {
    id: 'openai',
    defaultVoices: ['a', 'b', 'c'],
    async synthesize(text, voice) { calls.push({ text, voice }); return silent; },
    cost: (c) => ({ usd: c }),
  };
  return { tts, calls };
}

describe('renderChapter', () => {
  it('two speakers: ~2.35 s, voices by role, chars counted', async () => {
    const { tts, calls } = fakeTts();
    const out = await renderChapter(
      { chapterIndex: 0, segments: [{ speaker: 'host', text: 'Hello there.' }, { speaker: 'guest', text: 'Hi!' }] },
      tts, { host: 'v-host', guest: 'v-guest' },
    );
    expect(calls.map((c) => c.voice)).toEqual(['v-host', 'v-guest']);
    expect(out.chars).toBe('Hello there.'.length + 'Hi!'.length);
    expect(out.seconds).toBeGreaterThan(2.2);
    expect(out.seconds).toBeLessThan(2.55);
    expect(Math.abs((await probeDurationSeconds(out.audio)) - out.seconds)).toBeLessThan(0.01);
  });
  it('same speaker twice: no silence (~2.0 s)', async () => {
    const { tts } = fakeTts();
    const out = await renderChapter(
      { chapterIndex: 0, segments: [{ speaker: 'host', text: 'One.' }, { speaker: 'host', text: 'Two.' }] },
      tts, { host: 'v' },
    );
    expect(out.seconds).toBeGreaterThan(1.9);
    expect(out.seconds).toBeLessThan(2.2);
  });
  it('throws naming a missing speaker', async () => {
    const { tts } = fakeTts();
    await expect(renderChapter({ chapterIndex: 0, segments: [{ speaker: 'ghost', text: 'x' }] }, tts, { host: 'v' })).rejects.toThrow(/ghost/);
  });
});
