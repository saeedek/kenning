import { chunkText } from './chunk.js';
import { ensureOk, withRetry } from './retry.js';
import * as M from './models.js';
import type { RetryOptions, TtsProvider } from './types.js';

export function openAiTts(apiKey: string, fetchImpl: typeof fetch = fetch, retry: RetryOptions = {}): TtsProvider {
  return {
    id: 'openai',
    defaultVoices: M.OPENAI_DEFAULT_VOICES,
    async synthesize(text, voice) {
      const parts: Buffer[] = [];
      for (const chunk of chunkText(text, M.CHUNK_CHARS)) {
        parts.push(
          await withRetry(async () => {
            const res = await ensureOk(
              'openai',
              await fetchImpl('https://api.openai.com/v1/audio/speech', {
                method: 'POST',
                headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: M.OPENAI_MODEL, voice, input: chunk, response_format: 'mp3' }),
              }),
            );
            return Buffer.from(await res.arrayBuffer());
          }, retry),
        );
      }
      return Buffer.concat(parts);
    },
    cost(chars) {
      return { usd: chars * M.OPENAI_USD_PER_CHAR };
    },
  };
}
