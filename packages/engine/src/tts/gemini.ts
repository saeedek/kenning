import { runProcess } from '../audio.js';
import { chunkText } from './chunk.js';
import { ensureOk, withRetry } from './retry.js';
import * as M from './models.js';
import type { DialogueLine, RetryOptions, TtsProvider } from './types.js';

export type PcmToMp3 = (pcm: Buffer, opts: { sampleRate: number; channels: number }) => Promise<Buffer>;

/** Default converter: the system ffmpeg binary, with the same 120 s timeout as chapter rendering. */
export const ffmpegPcmToMp3: PcmToMp3 = (pcm, { sampleRate, channels }) =>
  runProcess(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-f', 's16le', '-ar', String(sampleRate), '-ac', String(channels), '-i', 'pipe:0', '-f', 'mp3', 'pipe:1'],
    { input: pcm },
  );

type GeminiReply = { candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }> } }> };

export function geminiTts(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  ffmpeg: PcmToMp3 = ffmpegPcmToMp3,
  retry: RetryOptions = {},
): TtsProvider {
  /** One generateContent call; returns raw 16-bit PCM and its sample rate. */
  const generate = (text: string, speechConfig: unknown) =>
    withRetry(async () => {
      const res = await ensureOk(
        'gemini',
        await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${M.GEMINI_MODEL}:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text }] }],
            generationConfig: { responseModalities: ['AUDIO'], speechConfig },
          }),
        }),
      );
      const json = (await res.json()) as GeminiReply;
      const inline = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
      if (!inline?.data) throw new Error('Gemini TTS reply contained no audio');
      const m = /rate=(\d+)/.exec(inline.mimeType ?? '');
      return { pcm: Buffer.from(inline.data, 'base64'), rate: m ? Number(m[1]) : M.GEMINI_PCM.sampleRate };
    }, retry);
  const single = (voice: string) => ({ voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } });

  return {
    id: 'gemini',
    defaultVoices: M.GEMINI_DEFAULT_VOICES,
    async synthesize(text, voice) {
      const pcmParts: Buffer[] = [];
      let sampleRate: number = M.GEMINI_PCM.sampleRate;
      for (const chunk of chunkText(text, M.CHUNK_CHARS)) {
        const { pcm, rate } = await generate(chunk, single(voice));
        sampleRate = rate;
        pcmParts.push(pcm);
      }
      return ffmpeg(Buffer.concat(pcmParts), { sampleRate, channels: M.GEMINI_PCM.channels });
    },
    dialogueMaxChars: M.GEMINI_DIALOGUE_MAX_CHARS,
    dialogueMaxVoices: 2,
    /**
     * Voices up to two speakers in one request (Gemini multi-speaker TTS), so a chapter needs a handful of
     * requests instead of one per line; this keeps within the free tier's daily request limit.
     */
    async synthesizeDialogue(lines: DialogueLine[]) {
      const voices = [...new Set(lines.map((l) => l.voice))];
      if (voices.length > 2) throw new RangeError(`Gemini dialogue takes at most 2 voices; got ${voices.length}`);
      const total = lines.reduce((n, l) => n + l.text.length, 0);
      if (total > M.GEMINI_DIALOGUE_MAX_CHARS) {
        throw new RangeError(`Dialogue request has ${total} characters; the limit is ${M.GEMINI_DIALOGUE_MAX_CHARS}`);
      }
      const { pcm, rate } =
        voices.length === 1
          ? await generate(lines.map((l) => l.text).join('\n'), single(voices[0]!))
          : await generate(
              `TTS the following conversation between ${voices[0]} and ${voices[1]}:\n` +
                lines.map((l) => `${l.voice}: ${l.text}`).join('\n'),
              {
                multiSpeakerVoiceConfig: {
                  speakerVoiceConfigs: voices.map((v) => ({ speaker: v, ...single(v) })),
                },
              },
            );
      return ffmpeg(pcm, { sampleRate: rate, channels: M.GEMINI_PCM.channels });
    },
    cost(chars) {
      const audioTokens = (chars / M.SPEECH_CHARS_PER_SEC) * M.GEMINI_AUDIO_TOKENS_PER_SEC;
      const textTokens = chars / 4;
      return { usd: audioTokens * M.GEMINI_USD_PER_AUDIO_TOKEN + textTokens * M.GEMINI_USD_PER_TEXT_TOKEN };
    },
  };
}
