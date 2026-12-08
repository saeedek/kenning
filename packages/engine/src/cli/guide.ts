import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { ZodError } from 'zod';
import { AnthropicLlm } from '../llm/anthropic.js';
import { makeGuide } from '../pipeline.js';
import { GuideRequestSchema, type GuideRequest } from '../types.js';
import { assertEnoughVoices, assertKeys, loadDotEnv, makeProvider, VOICES, type VoiceId } from './env.js';
import { assertWithinCreditLimit, creditLimit, estimateCredits, estimateRequestCredits, writeGuideFolder } from './write-output.js';

export type GuideArgs = { req: GuideRequest; voice: VoiceId; out: string };

export function parseGuideArgs(argv: string[]): GuideArgs {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    options: {
      topic: { type: 'string' },
      pdf: { type: 'string' },
      docx: { type: 'string' },
      url: { type: 'string' },
      minutes: { type: 'string' },
      level: { type: 'string' },
      style: { type: 'string' },
      pace: { type: 'string' },
      hosts: { type: 'string' },
      background: { type: 'string' },
      note: { type: 'string' },
      voice: { type: 'string' },
      out: { type: 'string' },
    },
  });
  const sources = [
    values.pdf && ({ kind: 'pdf', path: values.pdf } as const),
    values.docx && ({ kind: 'docx', path: values.docx } as const),
    values.url && ({ kind: 'url', url: values.url } as const),
  ].filter(Boolean);
  if (sources.length > 1) throw new Error('Use at most one of --pdf, --docx, --url');
  const voice = values.voice;
  if (!VOICES.includes(voice as VoiceId)) throw new Error(`--voice must be one of ${VOICES.join(', ')}`);

  const raw = {
    topic: values.topic,
    source: sources[0] || undefined,
    minutes: values.minutes === undefined ? undefined : Number(values.minutes),
    level: values.level,
    style: values.style,
    pace: values.pace,
    hosts: values.hosts === undefined ? undefined : Number(values.hosts),
    background: values.background,
    note: values.note,
  };
  const parsed = GuideRequestSchema.safeParse(raw);
  if (!parsed.success) throw new Error(describeZod(parsed.error));
  return { req: parsed.data, voice: voice as VoiceId, out: values.out ?? 'out/guide' };
}

export function describeZod(e: ZodError): string {
  return 'Invalid options: ' + e.issues.map((i) => `${i.path.join('.') || 'request'}: ${i.message}`).join('; ');
}

async function main(): Promise<void> {
  loadDotEnv();
  const { req, voice, out } = parseGuideArgs(process.argv.slice(2));
  assertKeys([voice], process.env);
  const limit = creditLimit(process.env);
  if (voice === 'elevenlabs') assertWithinCreditLimit(estimateRequestCredits(req), limit);
  const tts = makeProvider(voice, process.env);
  assertEnoughVoices(tts, req.hosts, voice);
  const result = await makeGuide(
    req,
    { llm: new AnthropicLlm(process.env.ANTHROPIC_API_KEY!), tts, fetch, readFile },
    {
      onOutline: (o) => {
        if (voice === 'elevenlabs') assertWithinCreditLimit(estimateCredits(o, req.pace), limit);
        console.log(`Outline: ${o.title} (${o.chapters.length} chapters)`);
      },
      onChapter: (c) => console.log(`Chapter ${c.index} done: ${c.title} (${Math.round(c.seconds)}s)`),
    },
  );
  await writeGuideFolder(out, result);
  console.log(`Wrote ${out} (${result.report.deviationPct.toFixed(1)}% vs target length)`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
