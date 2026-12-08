import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { renderChapter } from '../audio.js';
import { CostLedger } from '../cost.js';
import { AnthropicLlm } from '../llm/anthropic.js';
import type { Llm } from '../llm/types.js';
import { makeGuide, revoiceGuide, type GuideResult } from '../pipeline.js';
import type { TtsProvider } from '../tts/types.js';
import { GuideRequestSchema, type ChapterResult, type GuideReport, type GuideRequest } from '../types.js';
import { assertKeys, loadDotEnv, makeProvider, VOICES } from './env.js';
import { describeZod } from './guide.js';
import { assertWithinCreditLimit, creditLimit, estimateCredits, estimateRequestCredits, writeGuideFolder } from './write-output.js';

const RowSchema = GuideRequestSchema.extend({
  // Placeholder rows keep an empty path or url until Saeed picks a source.
  source: z
    .object({ kind: z.enum(['pdf', 'docx', 'url']), path: z.string().optional(), url: z.string().optional() })
    .optional(),
});

export type Row = { n: number; req: GuideRequest | null };

/** Parse listen-test.yaml. Rows whose source is declared but empty come back with req null (skipped). */
export function parseRows(yamlText: string): Row[] {
  const doc = parse(yamlText) as { guides?: unknown[] } | null;
  if (!Array.isArray(doc?.guides)) throw new Error('listen-test.yaml needs a top-level "guides" list');
  return doc.guides.map((raw, i) => {
    const row = RowSchema.safeParse(raw);
    if (!row.success) throw new Error(`Row ${i + 1}: ${describeZod(row.error)}`);
    const src = row.data.source;
    if (src && !(src.path?.trim() || src.url?.trim())) return { n: i + 1, req: null };
    const parsed = GuideRequestSchema.safeParse(row.data);
    if (!parsed.success) throw new Error(`Row ${i + 1}: ${describeZod(parsed.error)}`);
    return { n: i + 1, req: parsed.data };
  });
}

export type ListenDeps = {
  llm: Llm;
  /** Voiced in this order; the first one generates each script. */
  providers: TtsProvider[];
  limit: number;
  outDir: string;
  fetch: typeof fetch;
  readFile: (p: string) => Promise<Buffer>;
  log?: (line: string) => void;
};

type Cell = {
  n: number;
  provider: string;
  seconds: number;
  targetSeconds: number;
  firstMs: number;
  usd: number;
  credits?: number;
};

const charCount = (chs: ChapterResult[]) =>
  chs.reduce((s, c) => s + c.script.segments.reduce((t, x) => t + x.text.length, 0), 0);

/** The base report with this provider's duration, first-chapter time and TTS cost swapped in. */
function reportFor(base: GuideReport, tts: TtsProvider, chs: ChapterResult[], firstChapterMs: number): GuideReport {
  const ledger = new CostLedger();
  const n = charCount(chs);
  ledger.addTts(tts.id, n, tts.cost(n));
  const seconds = chs.reduce((s, c) => s + c.seconds, 0);
  return {
    ...base,
    firstChapterMs,
    actualSeconds: seconds,
    deviationPct: ((seconds - base.targetSeconds) / base.targetSeconds) * 100,
    costs: [...base.costs.filter((l) => l.kind === 'llm'), ...ledger.lines()],
  };
}

function cell(n: number, provider: string, r: GuideReport): Cell {
  const tts = r.costs.filter((l) => l.kind === 'tts');
  return {
    n,
    provider,
    seconds: r.actualSeconds,
    targetSeconds: r.targetSeconds,
    firstMs: r.firstChapterMs,
    usd: r.costs.reduce((s, l) => s + l.usd, 0),
    credits: tts.some((l) => l.credits !== undefined) ? tts.reduce((s, l) => s + (l.credits ?? 0), 0) : undefined,
  };
}

export async function runListenTest(rows: Row[], deps: ListenDeps): Promise<string> {
  const log = deps.log ?? console.log;
  const active = rows.filter((r): r is { n: number; req: GuideRequest } => r.req !== null);
  const first = deps.providers[0]!;
  const usesEleven = deps.providers.some((p) => p.id === 'elevenlabs');

  // Guard 1: estimate the whole batch from the requests, before any LLM or TTS call.
  const perGuide = active.map((r) => estimateRequestCredits(r.req));
  if (usesEleven) assertWithinCreditLimit(perGuide.reduce((a, b) => a + b, 0), deps.limit);

  const cells: Cell[] = [];
  let spent = 0;
  for (const [idx, row] of active.entries()) {
    log(`Guide ${row.n}: ${row.req.topic}`);
    const remaining = perGuide.slice(idx + 1).reduce((a, b) => a + b, 0);
    const result: GuideResult = await makeGuide(
      row.req,
      { llm: deps.llm, tts: first, fetch: deps.fetch, readFile: deps.readFile },
      {
        // Guard 2: re-check with the real outline, still before this guide's audio.
        onOutline: (o) => {
          if (usesEleven) assertWithinCreditLimit(spent + estimateCredits(o, row.req.pace) + remaining, deps.limit);
        },
      },
    );
    spent += estimateCredits(result.outline, row.req.pace);
    const base = join(deps.outDir, String(row.n));
    await writeGuideFolder(join(base, first.id), result);
    cells.push(cell(row.n, first.id, result.report));
    for (const tts of deps.providers.slice(1)) {
      const t0 = Date.now();
      let firstMs = 0;
      const timed: typeof renderChapter = async (...a) => {
        const r = await renderChapter(...a);
        firstMs ||= Date.now() - t0;
        return r;
      };
      const chapters = await revoiceGuide(result.chapters, tts, undefined, timed);
      const report = reportFor(result.report, tts, chapters, firstMs);
      await writeGuideFolder(join(base, tts.id), { outline: result.outline, chapters, sources: result.sources, report });
      cells.push(cell(row.n, tts.id, report));
    }
  }
  const summary = summaryMarkdown(rows, cells);
  await mkdir(deps.outDir, { recursive: true });
  await writeFile(join(deps.outDir, 'summary.md'), summary);
  return summary;
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

export function summaryMarkdown(rows: Row[], cells: Cell[]): string {
  const out = [
    '# Listen test summary',
    '',
    'First chapter: for the provider that generated the script it covers writing plus voicing; for the others it is voicing that chapter only.',
    'Cost includes the one-off Claude cost of the script, shared across providers.',
    '',
  ];
  for (const row of rows) {
    out.push(`## Guide ${row.n}${row.req ? `: ${row.req.topic}` : ''}`, '');
    if (!row.req) {
      out.push('skipped: no source chosen yet', '');
      continue;
    }
    out.push(
      '| Provider | Duration | Target | Deviation | First chapter | Cost (USD) | ElevenLabs credits |',
      '|---|---|---|---|---|---|---|',
    );
    for (const c of cells.filter((x) => x.n === row.n)) {
      const dev = ((c.seconds - c.targetSeconds) / c.targetSeconds) * 100;
      out.push(
        `| ${c.provider} | ${mmss(c.seconds)} | ${mmss(c.targetSeconds)} | ${dev.toFixed(1)}% | ${(c.firstMs / 1000).toFixed(1)}s | $${c.usd.toFixed(2)} | ${c.credits === undefined ? '-' : Math.round(c.credits)} |`,
      );
    }
    out.push('');
  }
  return out.join('\n');
}

async function main(): Promise<void> {
  loadDotEnv();
  const rows = parseRows(await readFile('listen-test.yaml', 'utf8'));
  assertKeys([...VOICES], process.env);
  const summary = await runListenTest(rows, {
    llm: new AnthropicLlm(process.env.ANTHROPIC_API_KEY!),
    providers: VOICES.map((v) => makeProvider(v, process.env)),
    limit: creditLimit(process.env),
    outDir: 'out/listen-test',
    fetch,
    readFile,
  });
  console.log(summary);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
