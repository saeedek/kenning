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

/** Optional per-provider voice list, e.g. ELEVENLABS_VOICES=id1,id2,id3 (host order). */
export const VOICES_VAR: Record<VoiceId, string> = {
  elevenlabs: 'ELEVENLABS_VOICES',
  openai: 'OPENAI_VOICES',
  gemini: 'GEMINI_VOICES',
};

export function voicesFromEnv(id: VoiceId, env: Record<string, string | undefined>): string[] | undefined {
  const list = (env[VOICES_VAR[id]] ?? '').split(',').map((v) => v.trim()).filter(Boolean);
  return list.length ? list : undefined;
}

/** Throws when the provider has fewer voices than the guide has hosts, so no host silently reuses a voice. */
export function assertEnoughVoices(tts: TtsProvider, hosts: number, id: VoiceId): void {
  if (tts.defaultVoices.length < hosts) {
    throw new Error(`${hosts} hosts need ${hosts} voices, but ${VOICES_VAR[id]} lists ${tts.defaultVoices.length}. Add more voice ids, separated by commas.`);
  }
}

/** Builds the provider; its defaultVoices come from <PROVIDER>_VOICES when set. */
export function makeProvider(id: VoiceId, env: Record<string, string | undefined>): TtsProvider {
  const key = env[KEY_VAR[id]]!;
  const p = id === 'elevenlabs' ? elevenLabs(key) : id === 'openai' ? openAiTts(key) : geminiTts(key);
  const voices = voicesFromEnv(id, env);
  if (voices) p.defaultVoices = voices;
  return p;
}
