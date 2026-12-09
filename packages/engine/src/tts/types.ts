export type DialogueLine = { text: string; voice: string };

export interface TtsProvider {
  id: 'elevenlabs' | 'openai' | 'gemini';
  /** Three distinct voices; index = host order. */
  defaultVoices: string[];
  /** Returns mp3 audio. */
  synthesize(text: string, voice: string): Promise<Buffer>;
  /**
   * Optional: voices several lines as one natural conversation (returns mp3). Providers that have it are given
   * consecutive lines whose text totals at most `dialogueMaxChars`.
   */
  synthesizeDialogue?(lines: DialogueLine[]): Promise<Buffer>;
  dialogueMaxChars?: number;
  /** Most distinct voices one dialogue request may hold; a script with more speakers is voiced line by line. */
  dialogueMaxVoices?: number;
  cost(chars: number): { usd: number; credits?: number };
}

export interface RetryOptions {
  attempts?: number;
  /** First backoff for 5xx and network errors (default 500 ms); 429 waits four times this (default 2 s). */
  baseMs?: number;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** Non-retriable (or exhausted) provider failure. Never contains the API key. */
export class TtsError extends Error {
  constructor(
    readonly provider: TtsProvider['id'],
    readonly status: number,
    readonly body: string,
    /** Raw Retry-After header, when the provider sent one. */
    readonly retryAfter?: string,
  ) {
    super(`${provider} TTS failed with HTTP ${status}: ${body.slice(0, 300)}`);
    this.name = 'TtsError';
  }
}
