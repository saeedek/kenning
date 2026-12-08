import { existsSync } from 'node:fs';
import { elevenLabs } from '../tts/elevenlabs.js';
import { geminiTts } from '../tts/gemini.js';
import { openAiTts } from '../tts/openai.js';
import type { TtsProvider } from '../tts/types.js';

/** Listen-test voicing order: the first generates each script; ElevenLabs is last, a revoice of finished scripts. */
export const VOICES = ['openai', 'gemini', 'elevenlabs'] as const;
export type VoiceId = (typeof VOICES)[number];

const KEY_VAR: Record<VoiceId, string> = {
  elevenlabs: 'ELEVENLABS_API_KEY',
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
};

export function loadDotEnv(): void {
  if (existsSync('.env')) process.loadEnvFile('.env');
}

/** Throws, naming the missing variables (never their values), before any paid call. */
export function assertKeys(voices: VoiceId[], env: Record<string, string | undefined>): void {
  const needed = ['ANTHROPIC_API_KEY', ...voices.map((v) => KEY_VAR[v])];
  const missing = needed.filter((n) => !env[n]?.trim());
  if (missing.length) throw new Error(`Missing environment variable(s): ${missing.join(', ')}. Set them in your local .env file.`);
}

export function makeProvider(id: VoiceId, env: Record<string, string | undefined>): TtsProvider {
  const key = env[KEY_VAR[id]]!;
  if (id === 'elevenlabs') return elevenLabs(key);
  if (id === 'openai') return openAiTts(key);
  return geminiTts(key);
}
