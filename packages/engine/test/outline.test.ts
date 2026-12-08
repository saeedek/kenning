import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FakeLlm } from '../src/llm/fake.js';
import { AnthropicLlm, LlmJsonError, LlmRefusalError, type AnthropicLike } from '../src/llm/anthropic.js';
import { writeChapter } from '../src/chapter.js';
import { OutlineError, planOutline } from '../src/outline.js';
import { planChapters, wordBudget } from '../src/length.js';
import { GuideRequestSchema } from '../src/types.js';

const req = GuideRequestSchema.parse({ topic: 'Black holes', minutes: 20, pace: 'relaxed' });
const reply = (n: number) => ({
  title: 'Black Holes',
  chapters: Array.from({ length: n }, (_, i) => ({ title: `T${i + 1}`, summary: `S${i + 1}` })),
});

describe('planOutline', () => {
  it('takes minutes and words from the plan, titles and summaries from the model', async () => {
    const plan = planChapters(20);
    const llm = new FakeLlm([reply(plan.length)]);
    const { outline, usage } = await planOutline(req, [], llm);
    expect(outline.title).toBe('Black Holes');
    expect(outline.chapters.map((c) => c.index)).toEqual(plan.map((_, i) => i + 1));
    expect(outline.chapters.map((c) => c.minutes)).toEqual(plan);
    expect(outline.chapters.map((c) => c.words)).toEqual(plan.map((m) => wordBudget(m, 'relaxed')));
    expect(outline.chapters[1]).toMatchObject({ title: 'T2', summary: 'S2' });
    expect(outline.chapters.map((c) => c.isRecap)).toEqual(plan.map((_, i) => i === plan.length - 1));
    expect(usage).toHaveLength(1);
    expect(llm.calls[0]!.model).toBe('claude-sonnet-5-5');
  });

  it('retries once on wrong chapter count, then succeeds', async () => {
    const n = planChapters(20).length;
    const llm = new FakeLlm([reply(n + 1), reply(n)]);
    const { outline, usage } = await planOutline(req, [], llm);
    expect(outline.chapters).toHaveLength(n);
    expect(llm.calls).toHaveLength(2);
    expect(usage).toHaveLength(2);
  });

  it('throws OutlineError after exactly one retry', async () => {
    const llm = new FakeLlm(() => reply(2));
    await expect(planOutline(req, [], llm)).rejects.toBeInstanceOf(OutlineError);
    expect(llm.calls).toHaveLength(2);
  });

  it('treats schema failure (LlmJsonError) as retryable', async () => {
    const n = planChapters(20).length;
    const llm = new FakeLlm([{ nope: true }, reply(n)]);
    await expect(planOutline(req, [], llm)).resolves.toBeDefined();
    expect(llm.calls).toHaveLength(2);
  });
});

describe('FakeLlm', () => {
  it('throws when the queue is exhausted and validates through the schema', async () => {
    const llm = new FakeLlm([{ a: 1 }]);
    const opts = { model: 'm', system: 's', prompt: 'p', schema: z.object({ a: z.number() }) };
    const r = await llm.json(opts);
    expect(r.data).toEqual({ a: 1 });
    expect(r.usage).toEqual({ model: 'm', inputTokens: 0, outputTokens: 0, webSearches: 0 });
    await expect(llm.json(opts)).rejects.toThrow();
    const bad = new FakeLlm([{ a: 'x' }]);
    await expect(bad.json(opts)).rejects.toBeInstanceOf(LlmJsonError);
  });
});

describe('AnthropicLlm', () => {
  const stub = (text: string, extra: Record<string, unknown> = {}) => {
    const seen: unknown[] = [];
    const client: AnthropicLike = {
      messages: {
        create: async (p) => {
          seen.push(p);
          return {
            content: [{ type: 'text', text }],
            usage: { input_tokens: 11, output_tokens: 7, ...extra },
          };
        },
      },
    };
    return { client, seen };
  };
  const schema = z.object({ x: z.number() });
  const opts = { model: 'claude-haiku-5-5', system: 's', prompt: 'p', schema };

  it('extracts the first JSON object from fenced / chatty text and maps usage', async () => {
    const { client } = stub('Sure!\n```json\n{"x": 1, "s": "a } b"}\n```\n{"x": 2}');
    const llm = new AnthropicLlm('k', client);
    const r = await llm.json({ ...opts, schema: z.object({ x: z.number(), s: z.string() }) });
    expect(r.data).toEqual({ x: 1, s: 'a } b' });
    expect(r.usage).toEqual({ model: 'claude-haiku-5-5', inputTokens: 11, outputTokens: 7, webSearches: 0 });
  });

  it('counts web searches and adds the web search tool', async () => {
    const { client, seen } = stub('{"x":1}', { server_tool_use: { web_search_requests: 3 } });
    const r = await new AnthropicLlm('k', client).json({ ...opts, webSearch: true });
    expect(r.usage.webSearches).toBe(3);
    expect(JSON.stringify(seen[0])).toContain('web_search');
  });

  it('throws LlmJsonError on no JSON or schema mismatch', async () => {
    await expect(new AnthropicLlm('k', stub('no json').client).json(opts)).rejects.toBeInstanceOf(LlmJsonError);
    await expect(new AnthropicLlm('k', stub('{"x":"a"}').client).json(opts)).rejects.toBeInstanceOf(LlmJsonError);
  });

  const scripted = (turns: Array<{ text: string; stop: string; ws?: number }>) => {
    const seen: Array<{ messages: unknown[] }> = [];
    let n = 0;
    const client: AnthropicLike = {
      messages: {
        create: async (p) => {
          seen.push({ messages: [...(p.messages as unknown[])] });
          const t = turns[Math.min(n++, turns.length - 1)]!;
          return {
            content: [{ type: 'text', text: t.text }],
            stop_reason: t.stop,
            usage: { input_tokens: 10, output_tokens: 5, server_tool_use: { web_search_requests: t.ws ?? 0 } },
          };
        },
      },
    };
    return { client, seen };
  };

  it('resumes on pause_turn, concatenates text and sums usage across turns', async () => {
    const { client, seen } = scripted([
      { text: '{"x":', stop: 'pause_turn', ws: 2 },
      { text: '7}', stop: 'end_turn', ws: 1 },
    ]);
    const r = await new AnthropicLlm('k', client).json({ ...opts, webSearch: true });
    expect(r.data).toEqual({ x: 7 });
    expect(seen).toHaveLength(2);
    expect(seen[1]!.messages).toHaveLength(2);
    expect(r.usage).toEqual({ model: 'claude-haiku-5-5', inputTokens: 20, outputTokens: 10, webSearches: 3 });
  });

  it('throws a named error when pause_turn continuations hit the cap', async () => {
    const { client, seen } = scripted([{ text: '', stop: 'pause_turn' }]);
    const err = await new AnthropicLlm('k', client).json(opts).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmJsonError);
    expect((err as Error).message).toMatch(/pause_turn/);
    expect((err as Error).message).toMatch(/5/);
    expect(seen).toHaveLength(6);
  });

  it('throws LlmRefusalError (not LlmJsonError) when the model refuses', async () => {
    const { client } = scripted([{ text: 'I can not help with that.', stop: 'refusal' }]);
    const err = await new AnthropicLlm('k', client).json(opts).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmRefusalError);
    expect(err).not.toBeInstanceOf(LlmJsonError);
    expect((err as Error).message).toBe('The model declined to write this.');
  });

  it('a refusal is not retried by the outline or chapter retry paths', async () => {
    let calls = 0;
    const refusing = new FakeLlm(() => {
      calls++;
      throw new LlmRefusalError();
    });
    await expect(planOutline(req, [], refusing)).rejects.toBeInstanceOf(LlmRefusalError);
    expect(calls).toBe(1);
    calls = 0;
    const outline = {
      title: 'T',
      chapters: [{ index: 1, title: 'A', summary: 's', minutes: 5, words: 100, isRecap: false }],
    };
    await expect(writeChapter(req, outline, 1, [], refusing)).rejects.toBeInstanceOf(LlmRefusalError);
    expect(calls).toBe(1);
  });

  it('names truncation when stop_reason is max_tokens', async () => {
    const { client } = scripted([{ text: '{"x": 1', stop: 'max_tokens' }]);
    const err = await new AnthropicLlm('k', client).json({ ...opts, maxTokens: 123 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmJsonError);
    expect((err as Error).message).toMatch(/truncated/);
    expect((err as Error).message).toMatch(/123/);
  });
});
