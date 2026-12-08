import { z } from 'zod';
import { hostRoles } from './hosts.js';
import { LlmJsonError, type Llm, type LlmUsage } from './llm/types.js';
import { buildChapterPrompt } from './prompts/chapter.js';
import { buildFactCheckPrompt } from './prompts/factcheck.js';
import type { GuideRequest, Outline, Script, Segment, Source } from './types.js';

export const WRITE_MODEL = 'claude-sonnet-5-5';
export const FACTCHECK_MODEL = 'claude-haiku-5-5';
const WORD_TOLERANCE = 0.15;

export class ScriptError extends Error {
  constructor(
    message: string,
    readonly usage: LlmUsage[] = [],
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'ScriptError';
  }
}

const SegmentSchema = z.object({ speaker: z.string().min(1), text: z.string().min(1) });
const ChapterReplySchema = z.object({ segments: z.array(SegmentSchema).min(1) });
const FactCheckReplySchema = z.object({
  segments: z.array(SegmentSchema).min(1),
  changes: z.array(
    z.object({
      segment: z.union([z.number(), z.string()]),
      claim: z.string(),
      problem: z.string(),
      fix: z.string(),
    }),
  ),
});

export function countWords(script: Script): number {
  let n = 0;
  for (const s of script.segments) {
    const t = s.text.trim();
    if (t) n += t.split(/\s+/).length;
  }
  return n;
}

const inBudget = (actual: number, target: number) => Math.abs(actual - target) <= target * WORD_TOLERANCE;

export async function writeChapter(
  req: GuideRequest,
  outline: Outline,
  index: number,
  sources: Source[],
  llm: Llm,
  previousSummary?: string,
): Promise<{ script: Script; usage: LlmUsage[]; warnings: string[] }> {
  const chapter = outline.chapters.find((c) => c.index === index);
  if (!chapter) throw new RangeError(`chapter index ${index} is not in the outline`);
  const { system, prompt } = buildChapterPrompt(req, outline, index, sources, previousSummary);
  const roles = new Set(hostRoles(req.hosts));
  const usage: LlmUsage[] = [];

  // Returns segments, or a failure reason.
  const attempt = async (p: string): Promise<{ segments: Segment[] } | { error: unknown }> => {
    try {
      const res = await llm.json({
        model: WRITE_MODEL,
        system,
        prompt: p,
        schema: ChapterReplySchema,
        webSearch: sources.length === 0,
      });
      usage.push(res.usage);
      const bad = res.data.segments.find((s) => !roles.has(s.speaker));
      if (bad) return { error: new Error(`unknown speaker "${bad.speaker}"`) };
      return { segments: res.data.segments };
    } catch (e) {
      if (e instanceof LlmJsonError) return { error: e };
      throw e;
    }
  };

  let first = await attempt(prompt);
  if ('error' in first) first = await attempt(prompt);
  if ('error' in first) {
    throw new ScriptError(`Chapter ${index} script was invalid twice: ${String(first.error)}`, [...usage], {
      cause: first.error,
    });
  }

  let script: Script = { chapterIndex: index, segments: first.segments };
  const warnings: string[] = [];
  const actual = countWords(script);
  if (!inBudget(actual, chapter.words)) {
    const rewritePrompt =
      `${prompt}\n\nREWRITE REQUIRED: the previous draft had ${actual} words but the target is ${chapter.words} words ` +
      `(allowed range ${Math.ceil(chapter.words * (1 - WORD_TOLERANCE))} to ${Math.floor(chapter.words * (1 + WORD_TOLERANCE))}). ` +
      `Rewrite the chapter to about ${chapter.words} words, ${actual < chapter.words ? 'expanding it' : 'tightening it'} while keeping the same content and speakers.`;
    const second = await attempt(rewritePrompt);
    if ('segments' in second) script = { chapterIndex: index, segments: second.segments };
    const finalCount = countWords(script);
    if (!inBudget(finalCount, chapter.words)) {
      warnings.push(
        `Chapter ${index} has ${finalCount} words after rewrite, outside ±15% of the ${chapter.words}-word target.`,
      );
    }
  }
  return { script, usage, warnings };
}

export async function factCheckChapter(
  script: Script,
  sources: Source[],
  llm: Llm,
): Promise<{ script: Script; issues: string[]; usage: LlmUsage[] }> {
  const { system, prompt } = buildFactCheckPrompt(script, sources);
  const res = await llm.json({
    model: FACTCHECK_MODEL,
    system,
    prompt,
    schema: FactCheckReplySchema,
    webSearch: sources.length === 0,
  });
  const usage = [res.usage];
  const issues = res.data.changes.map((c) => `${c.claim}: ${c.problem} → ${c.fix}`);
  const original = new Set(script.segments.map((s) => s.speaker));
  if (res.data.segments.some((s) => !original.has(s.speaker))) {
    issues.push('Fact-check correction rejected: it introduced speakers not in the original script; kept the original.');
    return { script, issues, usage };
  }
  const corrected: Script = { chapterIndex: script.chapterIndex, segments: res.data.segments };
  if (corrected.segments.length !== script.segments.length) {
    issues.push(
      `Fact-check correction rejected: it changed the segment count from ${script.segments.length} to ${corrected.segments.length}; kept the original.`,
    );
    return { script, issues, usage };
  }
  const before = countWords(script);
  const after = countWords(corrected);
  if (Math.abs(after - before) > before * WORD_TOLERANCE) {
    issues.push(
      `Fact-check correction rejected: it changed the word count from ${before} to ${after} (more than 15%); kept the original.`,
    );
    return { script, issues, usage };
  }
  return { script: corrected, issues, usage };
}
