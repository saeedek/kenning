export interface TtsProvider {
  id: 'elevenlabs' | 'openai' | 'gemini';
  /** Three distinct voices; index = host order. */
  defaultVoices: string[];
  /** Returns mp3 audio. */
  synthesize(text: string, voice: string): Promise<Buffer>;
  cost(chars: number): { usd: number; credits?: number };
}

export interface RetryOptions {
  attempts?: number;
  baseMs?: number;
}

/** Non-retriable (or exhausted) provider failure. Never contains the API key. */
export class TtsError extends Error {
  constructor(
    readonly provider: TtsProvider['id'],
    readonly status: number,
    readonly body: string,
  ) {
    super(`${provider} TTS failed with HTTP ${status}: ${body.slice(0, 300)}`);
    this.name = 'TtsError';
  }
}
