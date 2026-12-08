import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Script } from './types.js';
import type { TtsProvider } from './tts/types.js';

const SILENCE_SECONDS = 0.35;
const TIMEOUT_MS = 120_000;
const RATE = '44100';

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error(`${cmd} timed out after ${TIMEOUT_MS / 1000}s: ${err.slice(-300)}`))),
      TIMEOUT_MS,
    );
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => finish(() => reject(new Error(`${cmd} failed to start: ${e.message}`))));
    child.on('close', (code) =>
      finish(() => (code === 0 ? resolve(out) : reject(new Error(`${cmd} exited with code ${code}: ${err.slice(-300)}`)))),
    );
  });
}

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'kenning-audio-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function probeDurationSeconds(mp3: Buffer): Promise<number> {
  return withTempDir(async (dir) => {
    const file = join(dir, 'in.mp3');
    await writeFile(file, mp3);
    const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]);
    const s = Number.parseFloat(out.trim());
    if (!Number.isFinite(s)) throw new Error(`ffprobe returned no duration: ${out.slice(0, 100)}`);
    return s;
  });
}

export async function renderChapter(
  script: Script,
  tts: TtsProvider,
  voices: Record<string, string>,
): Promise<{ audio: Buffer; seconds: number; chars: number }> {
  for (const seg of script.segments) {
    if (!voices[seg.speaker]) throw new Error(`No voice configured for speaker "${seg.speaker}"`);
  }
  let chars = 0;
  const clips: Buffer[] = [];
  for (const seg of script.segments) {
    chars += seg.text.length;
    clips.push(await tts.synthesize(seg.text, voices[seg.speaker]!));
  }
  if (clips.length === 0) throw new Error('Script has no segments');

  const audio = await withTempDir(async (dir) => {
    const silence = join(dir, 'silence.mp3');
    await run('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', `anullsrc=r=${RATE}:cl=mono`,
      '-t', String(SILENCE_SECONDS), '-ar', RATE, '-ac', '1', '-b:a', '128k', silence,
    ]);
    const lines: string[] = [];
    for (let i = 0; i < clips.length; i++) {
      const f = join(dir, `seg${i}.mp3`);
      await writeFile(f, clips[i]!);
      if (i > 0 && script.segments[i]!.speaker !== script.segments[i - 1]!.speaker) lines.push(`file '${silence}'`);
      lines.push(`file '${f}'`);
    }
    const list = join(dir, 'list.txt');
    await writeFile(list, lines.join('\n'));
    const outFile = join(dir, 'out.mp3');
    await run('ffmpeg', [
      '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list,
      '-c:a', 'libmp3lame', '-ar', RATE, '-ac', '1', '-b:a', '128k', outFile,
    ]);
    return readFile(outFile);
  });
  return { audio, seconds: await probeDurationSeconds(audio), chars };
}
