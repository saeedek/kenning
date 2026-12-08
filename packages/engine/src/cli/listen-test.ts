import { existsSync } from 'node:fs';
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
import { assertEnoughVoices, assertKeys, loadDotEnv, makeProvider, VOICES } from './env.js';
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
  /** Injectable for tests. */
  makeGuide?: typeof makeGuide;
  render?: typeof renderChapter;
};

/** Everything needed to revoice a guide later without rewriting it; saved as <n>/guide.json. */
type SavedGuide = {
  outline: GuideResult['outline'];
  sources: GuideResult['sources'];
  report: GuideReport;
  chapters: Omit<ChapterResult, 'audio' | 'mp3Path'>[];
};

type Cell = {
  n: number;
  provider: string;
  seconds: number;
  targetSeconds: number;
  firstMs: number;
  usd: number;
  credits?: number;
  warnings: number;
  factCheckIssues: number;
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
    warnings: r.warnings?.length ?? 0,
    factCheckIssues: r.factCheckIssues?.length ?? 0,
  };
}

const readJson = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, 'utf8')) as T;

/**
 * Runs the listen test, resumably. A guide/provider whose <n>/<provider>/report.json exists is skipped and its
 * report reused for the summary. Each generated script is saved as <n>/guide.json, so a missing provider is
 * revoiced from it; a guide without guide.json is regenerated and voiced by every provider, so all its folders
 * share one script. summary.md is rewritten after each guide.
 */
export async function runListenTest(rows: Row[], deps: ListenDeps): Promise<string> {
  const log = deps.log ?? console.log;
  const generate = deps.makeGuide ?? makeGuide;
  const render = deps.render ?? renderChapter;
  const active = rows.filter((r): r is { n: number; req: GuideRequest } => r.req !== null);
  const first = deps.providers[0]!;

  const plans = active.map((row) => {
    const dir = join(deps.outDir, String(row.n));
    const pending = deps.providers.filter((p) => !existsSync(join(dir, p.id, 'report.json')));
    const saved = existsSync(join(dir, 'guide.json'));
    const todo = pending.length === 0 ? [] : saved ? pending : deps.providers;
    return { row, dir, saved, todo, eleven: todo.some((p) => p.id === 'elevenlabs') };
  });

  // Guard 1: estimate the ElevenLabs work still to do from the requests, before any LLM or TTS call.
  const perGuide = plans.map((p) => (p.eleven ? estimateRequestCredits(p.row.req) : 0));
  assertWithinCreditLimit(perGuide.reduce((a, b) => a + b, 0), deps.limit);

  const cells: Cell[] = [];
  const writeSummary = async () => {
    await mkdir(deps.outDir, { recursive: true });
    const summary = summaryMarkdown(rows, cells);
    await writeFile(join(deps.outDir, 'summary.md'), summary);
    return summary;
  };

  let spent = 0;
  for (const [idx, plan] of plans.entries()) {
    const { row, dir } = plan;
    const fresh = new Map<string, Cell>();
    if (plan.todo.length === 0) {
      log(`Guide ${row.n}: already done, skipping`);
    } else {
      log(`Guide ${row.n}: ${row.req.topic}`);
      const remaining = perGuide.slice(idx + 1).reduce((a, b) => a + b, 0);
      // Guard 2: re-check with the real outline, still before this guide's ElevenLabs audio.
      const guard = (o: GuideResult['outline']) => {
        if (plan.eleven) assertWithinCreditLimit(spent + estimateCredits(o, row.req.pace) + remaining, deps.limit);
      };
      let saved: SavedGuide;
      if (plan.saved) {
        saved = await readJson<SavedGuide>(join(dir, 'guide.json'));
        guard(saved.outline);
      } else {
        const result: GuideResult = await generate(
          row.req,
          { llm: deps.llm, tts: first, fetch: deps.fetch, readFile: deps.readFile, render },
          { onOutline: guard },
        );
        saved = {
          outline: result.outline,
          sources: result.sources,
          report: result.report,
          chapters: result.chapters.map(({ audio: _a, mp3Path: _p, ...c }) => c),
        };
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, 'guide.json'), JSON.stringify(saved, null, 2));
        await writeGuideFolder(join(dir, first.id), result);
        fresh.set(first.id, cell(row.n, first.id, result.report));
      }
      for (const tts of plan.todo) {
        if (fresh.has(tts.id)) continue;
        const t0 = Date.now();
        let firstMs = 0;
        const timed: typeof renderChapter = async (...a) => {
          const r = await render(...a);
          firstMs ||= Date.now() - t0;
          return r;
        };
        const chapters = await revoiceGuide(
          saved.chapters.map((c) => ({ ...c, audio: Buffer.alloc(0) })),
          tts,
          undefined,
          timed,
        );
        const report = reportFor(saved.report, tts, chapters, firstMs);
        await writeGuideFolder(join(dir, tts.id), { outline: saved.outline, chapters, sources: saved.sources, report });
        fresh.set(tts.id, cell(row.n, tts.id, report));
      }
      if (plan.eleven) spent += estimateCredits(saved.outline, row.req.pace);
    }
    for (const p of deps.providers) {
      cells.push(fresh.get(p.id) ?? cell(row.n, p.id, await readJson<GuideReport>(join(dir, p.id, 'report.json'))));
    }
    await writeSummary();
  }
  return writeSummary();
}

export const mmss = (seconds: number) => {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export function summaryMarkdown(rows: Row[], cells: Cell[]): string {
  const out = [
    '# Listen test summary',
    '',
    'First chapter: for the provider that generated the script it covers writing plus voicing; for the others it is voicing that chapter only.',
    'Cost includes the one-off Claude cost of the script, shared across providers.',
    'Warnings and fact-check issues belong to the shared script; see each report.json for the text.',
    '',
  ];
  for (const row of rows) {
    out.push(`## Guide ${row.n}${row.req ? `: ${row.req.topic}` : ''}`, '');
    if (!row.req) {
      out.push('skipped: no source chosen yet', '');
      continue;
    }
    const rowCells = cells.filter((x) => x.n === row.n);
    if (rowCells.length === 0) {
      out.push('not run yet', '');
      continue;
    }
    out.push(
      '| Provider | Duration | Target | Deviation | First chapter | Cost (USD) | ElevenLabs credits | Warnings | Fact-check issues |',
      '|---|---|---|---|---|---|---|---|---|',
    );
    for (const c of rowCells) {
      const dev = ((c.seconds - c.targetSeconds) / c.targetSeconds) * 100;
      out.push(
        `| ${c.provider} | ${mmss(c.seconds)} | ${mmss(c.targetSeconds)} | ${dev.toFixed(1)}% | ${(c.firstMs / 1000).toFixed(1)}s | $${c.usd.toFixed(2)} | ${c.credits === undefined ? '-' : Math.round(c.credits)} | ${c.warnings} | ${c.factCheckIssues} |`,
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
  const providers = VOICES.map((v) => makeProvider(v, process.env));
  const maxHosts = Math.max(1, ...rows.map((r) => r.req?.hosts ?? 1));
  providers.forEach((p, i) => assertEnoughVoices(p, maxHosts, VOICES[i]!));
  const summary = await runListenTest(rows, {
    llm: new AnthropicLlm(process.env.ANTHROPIC_API_KEY!),
    providers,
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
