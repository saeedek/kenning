import Anthropic from '@anthropic-ai/sdk';
import { extractJsonObject, validateJson, LlmJsonError } from './types.js';
import type { Llm, LlmJsonOptions, LlmUsage } from './types.js';

export { LlmJsonError };

/** The subset of the Anthropic client we use; lets tests inject a stub. */
export type AnthropicLike = {
  messages: {
    create(params: Record<string, unknown>): Promise<{
      content: Array<{ type: string; text?: string }>;
      stop_reason?: string | null;
      usage: { input_tokens: number; output_tokens: number; server_tool_use?: { web_search_requests?: number } | null };
    }>;
  };
};

const MAX_CONTINUATIONS = 5;

export class AnthropicLlm implements Llm {
  private readonly client: AnthropicLike;

  constructor(apiKey: string, client?: AnthropicLike) {
    this.client = client ?? (new Anthropic({ apiKey }) as unknown as AnthropicLike);
  }

  async json<T>(opts: LlmJsonOptions<T>): Promise<{ data: T; usage: LlmUsage }> {
    const usage: LlmUsage = { model: opts.model, inputTokens: 0, outputTokens: 0, webSearches: 0 };
    const messages: Array<{ role: 'user' | 'assistant'; content: unknown }> = [{ role: 'user', content: opts.prompt }];
    let text = '';
    for (let turn = 0; turn <= MAX_CONTINUATIONS; turn++) {
      const res = await this.client.messages.create({
        model: opts.model,
        max_tokens: opts.maxTokens ?? 16000,
        system: opts.system,
        messages,
        ...(opts.webSearch ? { tools: [{ type: 'web_search_20260318', name: 'web_search' }] } : {}),
      });
      usage.inputTokens += res.usage.input_tokens;
      usage.outputTokens += res.usage.output_tokens;
      usage.webSearches += res.usage.server_tool_use?.web_search_requests ?? 0;
      text += res.content.map((b) => (b.type === 'text' ? (b.text ?? '') : '')).join('');
      if (res.stop_reason !== 'pause_turn') break;
      messages.push({ role: 'assistant', content: res.content }); // server tool paused; resume
    }
    const data = validateJson(extractJsonObject(text), opts.schema, text);
    return { data, usage };
  }
}
