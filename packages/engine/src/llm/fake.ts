import type { Llm, LlmJsonOptions, LlmUsage } from './types.js';
import { validateJson } from './types.js';

export class FakeLlm implements Llm {
  readonly calls: LlmJsonOptions<unknown>[] = [];
  private readonly next: (opts: LlmJsonOptions<unknown>) => unknown;

  constructor(responses: unknown[] | ((opts: LlmJsonOptions<unknown>) => unknown)) {
    if (typeof responses === 'function') {
      this.next = responses;
    } else {
      const queue = [...responses];
      this.next = () => {
        if (queue.length === 0) throw new Error('FakeLlm: no responses left');
        return queue.shift();
      };
    }
  }

  async json<T>(opts: LlmJsonOptions<T>): Promise<{ data: T; usage: LlmUsage }> {
    this.calls.push(opts as LlmJsonOptions<unknown>);
    const data = validateJson(this.next(opts as LlmJsonOptions<unknown>), opts.schema);
    return { data, usage: { model: opts.model, inputTokens: 0, outputTokens: 0, webSearches: 0 } };
  }
}
