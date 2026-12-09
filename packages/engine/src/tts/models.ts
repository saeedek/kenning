// Prices and model ids checked against provider docs on 2026-12-08.

/** Eleven v4: chosen by Saeed by ear on 2026-12-08 (Flash sounded unnatural). Used for single lines and Text to Dialogue. */
export const ELEVENLABS_MODEL = 'eleven_v4';
/** Credits per character for v4 (1 credit per character, twice Flash). */
export const ELEVENLABS_CREDITS_PER_CHAR = 1;
/** Pay-as-you-go v4/v3/Multilingual: $0.08 per 1K characters (elevenlabs.io/pricing/api, 2026-12-08). */
export const ELEVENLABS_USD_PER_CHAR = 0.08 / 1000;
/** Text to Dialogue: total characters of all inputs per request (elevenlabs.io/docs/api-reference/text-to-dialogue). */
export const ELEVENLABS_DIALOGUE_MAX_CHARS = 2000;
export const ELEVENLABS_OUTPUT_FORMAT = 'mp3_44100_128';
/** Premade English voices: Rachel, Adam, Antoni... ids from ElevenLabs default library. */
export const ELEVENLABS_DEFAULT_VOICES = [
  '21m00Tcm4TlvDq8ikWAM', // Rachel
  'iP95p4xoKVk53GoZ742B', // Chris (replaces Adam, the voice heard everywhere on social media)
  'EXAVITQu4vr4xnSDxMaL', // Sarah
];

export const OPENAI_MODEL = 'gpt-4o-mini-tts';
/**
 * ESTIMATE: OpenAI's docs pages did not state a price on 2026-12-08; ~$0.015 per
 * minute of audio, ~1000 characters per minute. NOTE: gpt-4o-mini-tts is marked
 * deprecated with shutdown 2027-01-06.
 */
export const OPENAI_USD_PER_CHAR = 0.015 / 1000;
export const OPENAI_DEFAULT_VOICES = ['marin', 'cedar', 'coral'];

export const GEMINI_MODEL = 'gemini-2.5-flash-preview-tts';
/** Output: $10 per 1M audio tokens at 25 tokens/sec; input $0.50 per 1M text tokens (ai.google.dev pricing, 2026-12-08). */
export const GEMINI_USD_PER_AUDIO_TOKEN = 10 / 1_000_000;
export const GEMINI_USD_PER_TEXT_TOKEN = 0.5 / 1_000_000;
export const GEMINI_AUDIO_TOKENS_PER_SEC = 25;
/** Spoken speech is roughly 15 characters per second. */
export const SPEECH_CHARS_PER_SEC = 15;
export const GEMINI_PCM = { sampleRate: 24000, channels: 1 };
/** Characters per Gemini multi-speaker request: a few minutes of audio, well inside the model's limits. */
export const GEMINI_DIALOGUE_MAX_CHARS = 4000;
export const GEMINI_DEFAULT_VOICES = ['Kore', 'Puck', 'Charon'];

export const CHUNK_CHARS = 2500;
