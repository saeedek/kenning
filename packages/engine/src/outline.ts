import { z } from 'zod';
import { planChapters, wordBudget } from './length.js';
import { buildOutlinePrompt } from './prompts/outline.js';
import { LlmJsonError } from './llm/types.js';
import type { Llm, LlmUsage } from './llm/types.js';
import type { GuideRequest, Outline, Source } from './types.js';

export class OutlineError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'OutlineError';
  }
}

const OutlineReplySchema = z.object({
  title: z.string().min(1),
  chapters: z.array(z.object({ title: z.string().min(1), summary: z.string().min(1) })),
});

export async function planOutline(
  req: GuideRequest,
  sources: Source[],
  llm: Llm,
): Promise<{ outline: Outline; usage: LlmUsage[] }> {
  const plan = planChapters(req.minutes);
  const { system, prompt } = buildOutlinePrompt(req, sources, plan);
  const usage: LlmUsage[] = [];
  let lastError: unknown;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await llm.json({
        model: 'claude-sonnet-5-5',
        system,
        prompt,
        schema: OutlineReplySchema,
        webSearch: sources.length === 0,
      });
      usage.push(res.usage);
      if (res.data.chapters.length !== plan.length) {
        lastError = new Error(`expected ${plan.length} chapters, got ${res.data.chapters.length}`);
        continue;
      }
      const outline: Outline = {
        title: res.data.title,
        chapters: res.data.chapters.map((c, i) => ({
          index: i + 1,
          title: c.title,
          summary: c.summary,
          minutes: plan[i]!,
          words: wordBudget(plan[i]!, req.pace),
          isRecap: i === plan.length - 1,
        })),
      };
      return { outline, usage };
    } catch (e) {
      if (!(e instanceof LlmJsonError)) throw e;
      lastError = e;
    }
  }
  throw new OutlineError(`Could not plan outline after retry: ${String(lastError)}`, { cause: lastError });
}
