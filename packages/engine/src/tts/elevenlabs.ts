import { chunkText } from './chunk.js';
import { ensureOk, withRetry } from './retry.js';
import * as M from './models.js';
import type { DialogueLine, RetryOptions, TtsProvider } from './types.js';

export function elevenLabs(apiKey: string, fetchImpl: typeof fetch = fetch, retry: RetryOptions = {}): TtsProvider {
  return {
    id: 'elevenlabs',
    defaultVoices: M.ELEVENLABS_DEFAULT_VOICES,
    async synthesize(text, voice) {
      const parts: Buffer[] = [];
      for (const chunk of chunkText(text, M.CHUNK_CHARS)) {
        const buf = await withRetry(async () => {
          const res = await ensureOk(
            'elevenlabs',
            await fetchImpl(
              `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=${M.ELEVENLABS_OUTPUT_FORMAT}`,
              {
                method: 'POST',
                headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
                body: JSON.stringify({ text: chunk, model_id: M.ELEVENLABS_MODEL }),
              },
            ),
          );
          return Buffer.from(await res.arrayBuffer());
        }, retry);
        parts.push(buf);
      }
      return Buffer.concat(parts);
    },
    dialogueMaxChars: M.ELEVENLABS_DIALOGUE_MAX_CHARS,
    async synthesizeDialogue(lines: DialogueLine[]) {
      const total = lines.reduce((n, l) => n + l.text.length, 0);
      if (total > M.ELEVENLABS_DIALOGUE_MAX_CHARS) {
        throw new RangeError(`Dialogue request has ${total} characters; the limit is ${M.ELEVENLABS_DIALOGUE_MAX_CHARS}`);
      }
      return withRetry(async () => {
        const res = await ensureOk(
          'elevenlabs',
          await fetchImpl(`https://api.elevenlabs.io/v1/text-to-dialogue?output_format=${M.ELEVENLABS_OUTPUT_FORMAT}`, {
            method: 'POST',
            headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
            body: JSON.stringify({
              inputs: lines.map((l) => ({ text: l.text, voice_id: l.voice })),
              model_id: M.ELEVENLABS_MODEL,
            }),
          }),
        );
        return Buffer.from(await res.arrayBuffer());
      }, retry);
    },
    cost(chars) {
      return { usd: chars * M.ELEVENLABS_USD_PER_CHAR, credits: chars * M.ELEVENLABS_CREDITS_PER_CHAR };
    },
  };
}
