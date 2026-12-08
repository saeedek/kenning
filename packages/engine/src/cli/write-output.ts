import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { wpmFor } from '../length.js';
import { ELEVENLABS_CREDITS_PER_CHAR } from '../tts/models.js';
import type { GuideResult } from '../pipeline.js';
import type { Outline, Pace } from '../types.js';

const CHARS_PER_WORD = 6;
export const DEFAULT_CREDIT_LIMIT = 100_000;

/** ElevenLabs credits a guide with this outline is expected to use: words x 6 characters x credits per character. */
export function estimateCredits(outline: Outline, _pace?: Pace): number {
  const words = outline.chapters.reduce((s, c) => s + c.words, 0);
  return words * CHARS_PER_WORD * ELEVENLABS_CREDITS_PER_CHAR;
}

/** Same estimate from a request, before any outline exists: minutes x words per minute. */
export function estimateRequestCredits(req: { minutes: number; pace: Pace }): number {
  return req.minutes * wpmFor(req.pace) * CHARS_PER_WORD * ELEVENLABS_CREDITS_PER_CHAR;
}

export function creditLimit(env: Record<string, string | undefined>): number {
  const raw = env.ELEVENLABS_CREDIT_LIMIT?.trim();
  if (!raw) return DEFAULT_CREDIT_LIMIT;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`ELEVENLABS_CREDIT_LIMIT must be a non-negative number, got "${raw}"`);
  return n;
}

/** Throws before any audio is made when the estimated ElevenLabs credits exceed the limit. */
export function assertWithinCreditLimit(estimate: number, limit: number): void {
  if (estimate > limit) {
    throw new Error(
      `Refusing to run: estimated ${Math.round(estimate)} ElevenLabs credits exceeds ELEVENLABS_CREDIT_LIMIT of ${limit}. ` +
        'Raise ELEVENLABS_CREDIT_LIMIT in your local .env or use shorter guides.',
    );
  }
}

export function transcriptMarkdown(result: Pick<GuideResult, 'outline' | 'chapters'>): string {
  const parts = [`# ${result.outline.title}`];
  for (const c of result.chapters) {
    parts.push(`## ${c.index}. ${c.title}`);
    parts.push(c.script.segments.map((s) => `**${s.speaker}:** ${s.text}`).join('\n\n'));
  }
  return parts.join('\n\n') + '\n';
}

export function sourcesMarkdown(sources: GuideResult['sources']): string {
  const lines = sources.map((s) => `- ${s.title}${s.url ? ` - ${s.url}` : ''}`);
  return `# Sources\n\n${lines.join('\n')}\n`;
}

export async function writeGuideFolder(dir: string, result: GuideResult): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'outline.json'), JSON.stringify(result.outline, null, 2));
  for (const c of result.chapters) {
    await writeFile(join(dir, `chapter-${String(c.index).padStart(2, '0')}.mp3`), c.audio);
  }
  await writeFile(join(dir, 'transcript.md'), transcriptMarkdown(result));
  await writeFile(join(dir, 'sources.md'), sourcesMarkdown(result.sources));
  await writeFile(join(dir, 'report.json'), JSON.stringify(result.report, null, 2));
}
