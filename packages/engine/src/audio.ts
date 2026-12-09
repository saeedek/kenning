import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Script } from './types.js';
import type { TtsProvider } from './tts/types.js';
import { chunkText } from './tts/chunk.js';

const SILENCE_SECONDS = 0.35;
const TIMEOUT_MS = 120_000;
const RATE = '44100';
/** Every spoken line is levelled to this loudness (EBU R128 single pass) so hosts sound equally loud. */
export const LOUDNORM_FILTER = 'loudnorm=I=-16:TP=-1.5:LRA=11';

/**
 * Spawn a command, optionally piping `input` to stdin; resolves stdout. Killed and rejected after `timeoutMs`
 * (default 120 s) so a stuck ffmpeg never hangs a guide.
 */
export function runProcess(
  cmd: string,
  args: string[],
  opts: { input?: Buffer; timeoutMs?: number } = {},
): Promise<Buffer> {
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: [opts.input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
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
      () => finish(() => reject(new Error(`${cmd} timed out after ${timeoutMs / 1000}s: ${err.slice(-300)}`))),
      timeoutMs,
    );
    child.stdout!.on('data', (d: Buffer) => out.push(d));
    child.stderr!.on('data', (d) => (err += d));
    child.on('error', (e) => finish(() => reject(new Error(`${cmd} failed to start: ${e.message}`))));
    child.on('close', (code) =>
      finish(() =>
        code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${cmd} exited with code ${code}: ${err.trim().slice(-300)}`)),
      ),
    );
    if (opts.input) {
      child.stdin!.on('error', () => undefined);
      child.stdin!.end(opts.input);
    }
  });
}

const run = async (cmd: string, args: string[]): Promise<string> => (await runProcess(cmd, args)).toString();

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

type Piece = { audio: Buffer; firstSpeaker: string; lastSpeaker: string };

async function voiceLineByLine(script: Script, tts: TtsProvider, voices: Record<string, string>): Promise<Piece[]> {
  const pieces: Piece[] = [];
  for (const seg of script.segments) {
    pieces.push({ audio: await tts.synthesize(seg.text, voices[seg.speaker]!), firstSpeaker: seg.speaker, lastSpeaker: seg.speaker });
  }
  return pieces;
}

/**
 * Groups consecutive lines into requests of at most `dialogueMaxChars` characters (a longer line is split at
 * sentence ends), so the provider voices each group as one conversation with natural turn-taking.
 */
export function dialogueBatches(
  script: Script,
  maxChars: number,
): Array<Array<{ speaker: string; text: string }>> {
  const batches: Array<Array<{ speaker: string; text: string }>> = [];
  let current: Array<{ speaker: string; text: string }> = [];
  let size = 0;
  for (const seg of script.segments) {
    for (const text of seg.text.length > maxChars ? chunkText(seg.text, maxChars) : [seg.text]) {
      if (size + text.length > maxChars && current.length) {
        batches.push(current);
        current = [];
        size = 0;
      }
      current.push({ speaker: seg.speaker, text });
      size += text.length;
    }
  }
  if (current.length) batches.push(current);
  return batches;
}

async function voiceAsDialogue(script: Script, tts: TtsProvider, voices: Record<string, string>): Promise<Piece[]> {
  const pieces: Piece[] = [];
  for (const batch of dialogueBatches(script, tts.dialogueMaxChars ?? 2000)) {
    const audio = await tts.synthesizeDialogue!(batch.map((l) => ({ text: l.text, voice: voices[l.speaker]! })));
    pieces.push({ audio, firstSpeaker: batch[0]!.speaker, lastSpeaker: batch.at(-1)!.speaker });
  }
  return pieces;
}

export async function renderChapter(
  script: Script,
  tts: TtsProvider,
  voices: Record<string, string>,
): Promise<{ audio: Buffer; seconds: number; chars: number }> {
  for (const seg of script.segments) {
    if (!voices[seg.speaker]) throw new Error(`No voice configured for speaker "${seg.speaker}"`);
  }
  if (script.segments.length === 0) throw new Error('Script has no segments');
  const chars = script.segments.reduce((n, seg) => n + seg.text.length, 0);
  const speakers = new Set(script.segments.map((s) => s.speaker)).size;
  const dialogue = tts.synthesizeDialogue && speakers <= (tts.dialogueMaxVoices ?? Infinity);
  const pieces = dialogue ? await voiceAsDialogue(script, tts, voices) : await voiceLineByLine(script, tts, voices);
  const clips = pieces.map((p) => p.audio);

  const audio = await withTempDir(async (dir) => {
    const silence = join(dir, 'silence.wav');
    await run('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', `anullsrc=r=${RATE}:cl=mono`,
      '-t', String(SILENCE_SECONDS), '-ar', RATE, '-ac', '1', '-c:a', 'pcm_s16le', silence,
    ]);
    const lines: string[] = [];
    for (let i = 0; i < clips.length; i++) {
      const raw = join(dir, `raw${i}.mp3`);
      const f = join(dir, `seg${i}.wav`);
      await writeFile(raw, clips[i]!);
      // Levelled lines stay uncompressed WAV until the final encode (and LAME can't take loudnorm's output on pure silence).
      await run('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-af', LOUDNORM_FILTER, '-ar', RATE, '-ac', '1', '-c:a', 'pcm_s16le', f]);
      if (i > 0 && pieces[i]!.firstSpeaker !== pieces[i - 1]!.lastSpeaker) lines.push(`file '${silence}'`);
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
