import { describe, it, expect, beforeAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { dialogueBatches, renderChapter, probeDurationSeconds, runProcess } from '../src/audio.js';
import { ffmpegPcmToMp3 } from '../src/tts/gemini.js';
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

function tone(volume: number): Buffer {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=44100:duration=2`, '-af', `volume=${volume}`, '-ac', '1', '-b:a', '128k', '-f', 'mp3', 'pipe:1'], { maxBuffer: 1 << 24 });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
  return r.stdout;
}

function meanVolumeDb(mp3: Buffer, start: number, duration: number): number {
  const r = spawnSync('ffmpeg', ['-v', 'info', '-ss', String(start), '-t', String(duration), '-i', 'pipe:0', '-af', 'volumedetect', '-f', 'null', '-'], { input: mp3, maxBuffer: 1 << 24 });
  const m = /mean_volume: (-?[\d.]+) dB/.exec(r.stderr.toString());
  if (!m) throw new Error(`no volumedetect output: ${r.stderr}`);
  return Number(m[1]);
}

describe('renderChapter with a dialogue provider', () => {
  it('sends consecutive lines together, splits at the character limit, and adds no pause inside a request', async () => {
    const requests: Array<Array<{ text: string; voice: string }>> = [];
    const tts: TtsProvider = {
      id: 'elevenlabs',
      defaultVoices: ['a', 'b', 'c'],
      async synthesize() { throw new Error('line-by-line must not be used'); },
      dialogueMaxChars: 25,
      async synthesizeDialogue(lines) { requests.push(lines); return silent; },
      cost: (c) => ({ usd: c }),
    };
    const out = await renderChapter(
      { chapterIndex: 1, segments: [
        { speaker: 'Teacher', text: 'Ten chars.' },   // 10
        { speaker: 'Learner', text: 'Ok, I see.' },   // 10 -> 20 so far
        { speaker: 'Teacher', text: 'Next part.' },   // would be 30 -> new request
      ] },
      tts, { Teacher: 'vT', Learner: 'vL' },
    );
    expect(requests).toEqual([
      [{ text: 'Ten chars.', voice: 'vT' }, { text: 'Ok, I see.', voice: 'vL' }],
      [{ text: 'Next part.', voice: 'vT' }],
    ]);
    expect(out.chars).toBe(30);
    // Two 1 s clips plus one 0.35 s pause where the speaker changes between requests.
    expect(out.seconds).toBeGreaterThan(2.2);
    expect(out.seconds).toBeLessThan(2.55);
  });
  it('splits a single line longer than the limit at sentence ends', () => {
    const batches = dialogueBatches(
      { chapterIndex: 1, segments: [{ speaker: 'Narrator', text: 'One two three. Four five six. Seven eight.' }] },
      20,
    );
    expect(batches.length).toBeGreaterThan(1);
    for (const b of batches) expect(b.reduce((n, l) => n + l.text.length, 0)).toBeLessThanOrEqual(20);
    expect(batches.flat().map((l) => l.text).join(' ')).toBe('One two three. Four five six. Seven eight.');
  });
});

describe('renderChapter with a dialogue provider limited to two voices', () => {
  it('voices a three-speaker script line by line', async () => {
    let dialogueCalls = 0;
    const lineCalls: string[] = [];
    const tts: TtsProvider = {
      id: 'gemini',
      defaultVoices: ['a', 'b', 'c'],
      async synthesize(_t, voice) { lineCalls.push(voice); return silent; },
      dialogueMaxVoices: 2,
      async synthesizeDialogue() { dialogueCalls++; return silent; },
      cost: (c) => ({ usd: c }),
    };
    await renderChapter(
      { chapterIndex: 1, segments: [{ speaker: 'Teacher', text: 'a' }, { speaker: 'Learner', text: 'b' }, { speaker: 'Expert', text: 'c' }] },
      tts, { Teacher: 'vT', Learner: 'vL', Expert: 'vE' },
    );
    expect(dialogueCalls).toBe(0);
    expect(lineCalls).toEqual(['vT', 'vL', 'vE']);
  });
});

describe('renderChapter loudness', () => {
  it('levels a loud and a quiet host to about the same loudness', async () => {
    const loud = tone(1.0);
    const quiet = tone(0.05); // about 26 dB quieter
    const tts: TtsProvider = {
      id: 'elevenlabs',
      defaultVoices: ['a', 'b', 'c'],
      async synthesize(_t, voice) { return voice === 'loud' ? loud : quiet; },
      cost: (c) => ({ usd: c }),
    };
    const out = await renderChapter(
      { chapterIndex: 1, segments: [{ speaker: 'Teacher', text: 'one' }, { speaker: 'Learner', text: 'two' }] },
      tts, { Teacher: 'loud', Learner: 'quiet' },
    );
    expect(Math.abs(meanVolumeDb(loud, 0.5, 1) - meanVolumeDb(quiet, 0.5, 1))).toBeGreaterThan(20);
    const first = meanVolumeDb(out.audio, 0.5, 1);
    const second = meanVolumeDb(out.audio, 2.85, 1);
    expect(Math.abs(first - second)).toBeLessThan(2);
  });
});

describe('runProcess', () => {
  it('pipes input to stdin and returns stdout as a buffer', async () => {
    const out = await runProcess(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], { input: Buffer.from('hello') });
    expect(out.toString()).toBe('hello');
  });
  it('kills the process and rejects after the timeout', async () => {
    await expect(runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { timeoutMs: 50 })).rejects.toThrow(/timed out/);
  });
  it('rejects with the exit code and stderr tail', async () => {
    await expect(runProcess(process.execPath, ['-e', 'process.stderr.write("nope"); process.exit(3)'])).rejects.toThrow(/code 3: nope/);
  });
});

describe('ffmpegPcmToMp3', () => {
  it('converts PCM to mp3 through the shared runner', async () => {
    const pcm = Buffer.alloc(24000 * 2); // one second of 24 kHz mono silence
    const mp3 = await ffmpegPcmToMp3(pcm, { sampleRate: 24000, channels: 1 });
    expect(await probeDurationSeconds(mp3)).toBeGreaterThan(0.9);
  });
});
