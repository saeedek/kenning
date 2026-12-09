import { describe, it, expect } from 'vitest';
import { chunkText } from '../src/tts/chunk.js';
import { ensureOk, withRetry } from '../src/tts/retry.js';
import { TtsError } from '../src/tts/types.js';
import { elevenLabs } from '../src/tts/elevenlabs.js';
import { openAiTts } from '../src/tts/openai.js';
import { geminiTts } from '../src/tts/gemini.js';

type Call = { url: string; init: RequestInit };
function fakeFetch(responses: Array<() => Response>) {
  const calls: Call[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error('no responses left');
    return next();
  }) as typeof fetch;
  return { f, calls };
}
const audio = (s: string) => () => new Response(Buffer.from(s), { status: 200 });
const status = (n: number, body = 'err') => () => new Response(body, { status: n });

describe('chunkText', () => {
  it('splits on sentence ends under the limit, never mid-word', () => {
    const text = 'Alpha beta gamma. Delta epsilon zeta. Eta theta iota.';
    const chunks = chunkText(text, 25);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(25);
    expect(chunks.join(' ')).toBe(text);
  });
  it('splits an over-long sentence on word boundaries', () => {
    const chunks = chunkText('one two three four five six seven', 10);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(10);
    expect(chunks.join(' ')).toBe('one two three four five six seven');
  });
  it('returns one chunk for short text', () => {
    expect(chunkText('Hi there.', 2500)).toEqual(['Hi there.']);
  });
  it('keeps decimals and abbreviations-with-digits intact', () => {
    expect(chunkText('Version 3.5 is out. v2.0 too.', 2500)).toEqual(['Version 3.5 is out. v2.0 too.']);
    const chunks = chunkText('It costs 3.5 dollars today. We use .NET daily. Ok.', 30);
    expect(chunks.some((c) => c.includes('3.5 dollars'))).toBe(true);
    expect(chunks.some((c) => c.includes('.NET'))).toBe(true);
    for (const c of chunks) expect(c).not.toMatch(/(^|\s)3\.?$/);
  });
  it('never drops characters', () => {
    const inputs = [
      'A. B. C. D.',
      'Pi is 3.14159. Really?! Yes... "Quoted." (Paren.) Done',
      '  leading   and\n\ntrailing   whitespace.  ',
      'No terminator at all just words going on and on',
      'Wow!!! v2.0.1 shipped. See e.g. the .NET docs.',
      'supercalifragilisticexpialidocious is long. Short.',
    ];
    for (const input of inputs) {
      for (const max of [5, 12, 25, 80, 2500]) {
        const joined = chunkText(input, max).join(' ');
        expect(joined).toBe(input.trim().replace(/\s+/g, ' '));
      }
    }
  });
});

describe('withRetry', () => {
  it('429, 429, 200 succeeds after 2 retries', async () => {
    const { f, calls } = fakeFetch([status(429), status(429), audio('ok')]);
    const tts = elevenLabs('k', f, { baseMs: 0 });
    const out = await tts.synthesize('Hello.', 'v');
    expect(out.toString()).toBe('ok');
    expect(calls).toHaveLength(3);
  });
  it('400 fails at once with TtsError', async () => {
    const { f, calls } = fakeFetch([status(400, 'bad voice')]);
    const tts = elevenLabs('secret-key', f, { baseMs: 0 });
    const err = await tts.synthesize('Hello.', 'v').catch((e) => e);
    expect(err).toBeInstanceOf(TtsError);
    expect(err.status).toBe(400);
    expect(err.provider).toBe('elevenlabs');
    expect(err.message).toContain('bad voice');
    expect(err.message).not.toContain('secret-key');
    expect(calls).toHaveLength(1);
  });
  it('503 x3 throws after 3 attempts', async () => {
    const { f, calls } = fakeFetch([status(503), status(503), status(503), audio('x')]);
    const tts = openAiTts('k', f, { baseMs: 0 });
    await expect(tts.synthesize('Hello.', 'alloy')).rejects.toBeInstanceOf(TtsError);
    expect(calls).toHaveLength(3);
  });
  it('retries network errors and truncates body to 300 chars', async () => {
    let n = 0;
    await expect(
      withRetry(async () => { n++; if (n < 2) throw new TypeError('fetch failed'); return 'ok'; }, { baseMs: 0 }),
    ).resolves.toBe('ok');
    const { f } = fakeFetch([status(400, 'x'.repeat(1000))]);
    const err = await elevenLabs('k', f, { baseMs: 0 }).synthesize('Hi.', 'v').catch((e) => e);
    expect(err.message.length).toBeLessThan(450);
  });
});

describe('withRetry backoff', () => {
  const recorder = () => {
    const waits: number[] = [];
    return { waits, sleep: async (ms: number) => { waits.push(ms); } };
  };
  const failWith = (statuses: number[], headers: Array<Record<string, string>> = []) => {
    let i = 0;
    return async () => {
      const n = i++;
      if (n < statuses.length) {
        const res = new Response('busy', { status: statuses[n]!, headers: headers[n] ?? {} });
        await ensureOk('openai', res);
      }
      return 'ok';
    };
  };

  it('honours Retry-After in seconds on 429 and 503', async () => {
    const { waits, sleep } = recorder();
    await expect(
      withRetry(failWith([429, 503], [{ 'Retry-After': '7' }, { 'Retry-After': '3' }]), { sleep }),
    ).resolves.toBe('ok');
    expect(waits).toEqual([7000, 3000]);
  });

  it('honours Retry-After as an HTTP date', async () => {
    const { waits, sleep } = recorder();
    const at = new Date(Date.now() + 12_000).toUTCString();
    await withRetry(failWith([503], [{ 'Retry-After': at }]), { sleep });
    expect(waits[0]).toBeGreaterThan(9_000);
    expect(waits[0]).toBeLessThanOrEqual(12_000);
  });

  it('caps Retry-After at 30 seconds', async () => {
    const { waits, sleep } = recorder();
    await withRetry(failWith([429], [{ 'Retry-After': '600' }]), { sleep });
    expect(waits).toEqual([30_000]);
  });

  it('backs off 2 s then 4 s on 429 without Retry-After, and 0.5 s then 1 s on other errors', async () => {
    const a = recorder();
    await withRetry(failWith([429, 429]), { sleep: a.sleep });
    expect(a.waits).toEqual([2000, 4000]);
    const b = recorder();
    await withRetry(failWith([500, 502]), { sleep: b.sleep });
    expect(b.waits).toEqual([500, 1000]);
  });

  it('ignores Retry-After on statuses other than 429 and 503', async () => {
    const { waits, sleep } = recorder();
    await withRetry(failWith([500], [{ 'Retry-After': '20' }]), { sleep });
    expect(waits).toEqual([500]);
  });
});

describe('elevenLabs', () => {
  it('posts to the voice endpoint with the v4 model, mp3 and api key header', async () => {
    const { f, calls } = fakeFetch([audio('mp3')]);
    const tts = elevenLabs('KEY', f);
    await tts.synthesize('Hello world.', 'voiceA');
    expect(calls[0]!.url).toContain('/v1/text-to-speech/voiceA');
    expect(calls[0]!.url).toContain('output_format=mp3_44100_128');
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers['xi-api-key']).toBe('KEY');
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.model_id).toBe('eleven_v4');
    expect(body.text).toBe('Hello world.');
  });
  it('chunks long text and joins audio', async () => {
    const text = Array.from({ length: 400 }, (_, i) => `Sentence number ${i}.`).join(' ');
    expect(text.length).toBeGreaterThan(5000);
    const { f, calls } = fakeFetch([audio('A'), audio('B'), audio('C'), audio('D')]);
    const out = await elevenLabs('k', f).synthesize(text, 'v');
    expect(calls.length).toBeGreaterThanOrEqual(3);
    expect(out.toString()).toBe('ABCD'.slice(0, calls.length));
  });
  it('cost(1000) gives 1000 credits and $0.08', () => {
    const c = elevenLabs('k', fakeFetch([]).f).cost(1000);
    expect(c.credits).toBe(1000);
    expect(c.usd).toBeCloseTo(0.08);
  });
  it('voices a conversation through Text to Dialogue with the v4 model', async () => {
    const { f, calls } = fakeFetch([audio('dlg')]);
    const out = await elevenLabs('KEY', f).synthesizeDialogue!([
      { text: 'Hi there.', voice: 'vA' },
      { text: 'Hello!', voice: 'vB' },
    ]);
    expect(out.toString()).toBe('dlg');
    expect(calls[0]!.url).toContain('/v1/text-to-dialogue');
    expect(calls[0]!.url).toContain('output_format=mp3_44100_128');
    expect((calls[0]!.init.headers as Record<string, string>)['xi-api-key']).toBe('KEY');
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toEqual({ inputs: [{ text: 'Hi there.', voice_id: 'vA' }, { text: 'Hello!', voice_id: 'vB' }], model_id: 'eleven_v4' });
  });
  it('refuses a dialogue request over 2,000 characters before calling the API', async () => {
    const { f, calls } = fakeFetch([]);
    await expect(elevenLabs('k', f).synthesizeDialogue!([{ text: 'x'.repeat(2001), voice: 'v' }])).rejects.toThrow(/2001 characters/);
    expect(calls).toHaveLength(0);
  });
  it('has 3 distinct default voices', () => {
    const v = elevenLabs('k', fakeFetch([]).f).defaultVoices;
    expect(new Set(v).size).toBe(3);
  });
});

describe('openAiTts', () => {
  it('posts gpt-4o-mini-tts with mp3 and bearer auth', async () => {
    const { f, calls } = fakeFetch([audio('mp3')]);
    const tts = openAiTts('KEY', f);
    await tts.synthesize('Hello.', 'marin');
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/audio/speech');
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer KEY');
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toMatchObject({ model: 'gpt-4o-mini-tts', voice: 'marin', response_format: 'mp3', input: 'Hello.' });
    expect(tts.cost(1000).credits).toBeUndefined();
    expect(new Set(tts.defaultVoices).size).toBe(3);
  });
});

describe('geminiTts', () => {
  it('requests AUDIO and converts PCM to mp3 via injected ffmpeg', async () => {
    const pcm = Buffer.from([1, 2, 3, 4]);
    const reply = () =>
      new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcm.toString('base64') } }] } }] }),
        { status: 200 },
      );
    const { f, calls } = fakeFetch([reply]);
    const seen: Array<{ pcm: Buffer; opts: { sampleRate: number; channels: number } }> = [];
    const ffmpeg = async (p: Buffer, opts: { sampleRate: number; channels: number }) => {
      seen.push({ pcm: p, opts });
      return Buffer.from('MP3');
    };
    const tts = geminiTts('KEY', f, ffmpeg);
    const out = await tts.synthesize('Hello.', 'Kore');
    expect(out.toString()).toBe('MP3');
    expect(seen[0]!.pcm.equals(pcm)).toBe(true);
    expect(seen[0]!.opts).toEqual({ sampleRate: 24000, channels: 1 });
    expect(calls[0]!.url).toContain('gemini-2.5-flash-preview-tts:generateContent');
    expect((calls[0]!.init.headers as Record<string, string>)['x-goog-api-key']).toBe('KEY');
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.generationConfig.responseModalities).toEqual(['AUDIO']);
    expect(body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Kore');
    expect(tts.cost(1000).credits).toBeUndefined();
  });
  it('voices two speakers in one multi-speaker request', async () => {
    const reply = () =>
      new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;rate=24000', data: Buffer.from([9]).toString('base64') } }] } }] }),
        { status: 200 },
      );
    const { f, calls } = fakeFetch([reply]);
    const tts = geminiTts('KEY', f, async () => Buffer.from('MP3'));
    const out = await tts.synthesizeDialogue!([
      { text: 'Hi there.', voice: 'Kore' },
      { text: 'Hello!', voice: 'Puck' },
      { text: 'Shall we start?', voice: 'Kore' },
    ]);
    expect(out.toString()).toBe('MP3');
    expect(calls).toHaveLength(1);
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.contents[0].parts[0].text).toBe(
      'TTS the following conversation between Kore and Puck:\nKore: Hi there.\nPuck: Hello!\nKore: Shall we start?',
    );
    expect(body.generationConfig.speechConfig).toEqual({
      multiSpeakerVoiceConfig: {
        speakerVoiceConfigs: [
          { speaker: 'Kore', voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } },
          { speaker: 'Puck', voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } },
        ],
      },
    });
    expect(tts.dialogueMaxVoices).toBe(2);
  });
  it('refuses more than two voices in one dialogue request, before calling the API', async () => {
    const { f, calls } = fakeFetch([]);
    const tts = geminiTts('KEY', f, async () => Buffer.from('MP3'));
    await expect(
      tts.synthesizeDialogue!([{ text: 'a', voice: 'A' }, { text: 'b', voice: 'B' }, { text: 'c', voice: 'C' }]),
    ).rejects.toThrow(/at most 2 voices/);
    expect(calls).toHaveLength(0);
  });
});
