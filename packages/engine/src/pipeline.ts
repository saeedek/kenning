import { renderChapter } from './audio.js';
import { countWords, factCheckChapter, writeChapter } from './chapter.js';
import { CostLedger } from './cost.js';
import { hostRoles } from './hosts.js';
import { wpmFor } from './length.js';
import type { Llm, LlmUsage } from './llm/types.js';
import { planOutline } from './outline.js';
import { DISCLOSURE_LINE } from './prompts/chapter.js';
import { gatherSources } from './sources/index.js';
import type { TtsProvider } from './tts/types.js';
import type { ChapterResult, GuideReport, GuideRequest, Outline, Script, Source } from './types.js';

export type PipelineDeps = {
  llm: Llm;
  tts: TtsProvider;
  voices?: string[];
  sources?: Source[];
  fetch: typeof fetch;
  readFile: (p: string) => Promise<Buffer>;
  now?: () => number;
  render?: typeof renderChapter;
};

export type PipelineEvents = {
  onOutline?(o: Outline): void;
  onChapter?(c: ChapterResult): void;
};

export type GuideResult = { outline: Outline; chapters: ChapterResult[]; sources: Source[]; report: GuideReport };

/** Chapter 1 must open with the AI disclosure, spoken by the first host. Repairs the script if the model dropped it. */
export function ensureDisclosure(script: Script, firstRole: string): Script {
  const [head, ...rest] = script.segments;
  if (head?.speaker === firstRole && head.text.trimStart().startsWith(DISCLOSURE_LINE)) return script;
  if (head?.speaker === firstRole) {
    return { ...script, segments: [{ ...head, text: `${DISCLOSURE_LINE} ${head.text.trimStart()}` }, ...rest] };
  }
  return { ...script, segments: [{ speaker: firstRole, text: DISCLOSURE_LINE }, ...script.segments] };
}

const BODY_CONCURRENCY = 3;
const MIN_RECAP_WORDS = 150;

function voiceMap(roles: string[], tts: TtsProvider, voices?: string[]): Record<string, string> {
  const list = voices ?? tts.defaultVoices;
  return Object.fromEntries(roles.map((r, i) => [r, list[i] ?? list[0]!]));
}

/** Run tasks with at most `limit` in flight; stop starting new ones after the first failure. */
async function runLimited(tasks: (() => Promise<void>)[], limit: number): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | undefined;
  const worker = async () => {
    while (!failure && next < tasks.length) {
      const task = tasks[next++]!;
      try {
        await task();
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  if (failure) throw failure.error;
}

export async function makeGuide(
  req: GuideRequest,
  deps: PipelineDeps,
  events: PipelineEvents = {},
): Promise<GuideResult> {
  const now = deps.now ?? Date.now;
  const render = deps.render ?? renderChapter;
  const start = now();
  const ledger = new CostLedger();
  const addUsage = (usage: LlmUsage[]) => usage.forEach((u) => ledger.addLlm(u));

  let sources = deps.sources;
  if (!sources) {
    const gathered = await gatherSources(req, { llm: deps.llm, fetch: deps.fetch, readFile: deps.readFile });
    sources = gathered.sources;
    addUsage(gathered.usage);
  }

  const planned = await planOutline(req, sources, deps.llm);
  addUsage(planned.usage);
  const outline = planned.outline;
  events.onOutline?.(outline);

  const roles = hostRoles(req.hosts);
  const voices = voiceMap(roles, deps.tts, deps.voices);
  const results = new Map<number, ChapterResult>();
  const warnings = new Map<number, string[]>();
  const factCheckIssues = new Map<number, string[]>();
  const tag = (index: number, items: string[]) =>
    items.map((w) => (w.startsWith(`Chapter ${index} `) || w.startsWith(`Chapter ${index}:`) ? w : `Chapter ${index}: ${w}`));
  const body = outline.chapters.filter((c) => !c.isRecap);
  const recap = outline.chapters.find((c) => c.isRecap);
  const firstIndex = body[0]?.index ?? 1;
  let firstChapterMs = 0;

  const produce = async (index: number, outlineForWrite: Outline): Promise<void> => {
    const chapter = outline.chapters.find((c) => c.index === index)!;
    try {
      const previousSummary = index > 1 ? outline.chapters[index - 2]!.summary : undefined;
      const written = await writeChapter(req, outlineForWrite, index, sources, deps.llm, previousSummary);
      addUsage(written.usage);
      warnings.set(index, tag(index, written.warnings));
      const checked = await factCheckChapter(written.script, sources, deps.llm);
      addUsage(checked.usage);
      factCheckIssues.set(index, tag(index, checked.issues));
      const script = index === firstIndex ? ensureDisclosure(checked.script, roles[0]!) : checked.script;
      const rendered = await render(script, deps.tts, voices);
      ledger.addTts(deps.tts.id, rendered.chars, deps.tts.cost(rendered.chars));
      const result: ChapterResult = {
        index,
        title: chapter.title,
        audio: rendered.audio,
        seconds: rendered.seconds,
        words: countWords(script),
        script,
      };
      results.set(index, result);
      if (index === 1) firstChapterMs = now() - start;
      events.onChapter?.(result);
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`Chapter ${index} failed: ${msg}`, { cause });
    }
  };

  // Chapter 1 alone, so the listener can start early.
  await produce(firstIndex, outline);
  await runLimited(
    body.slice(1).map((c) => () => produce(c.index, outline)),
    BODY_CONCURRENCY,
  );

  if (recap) {
    const targetSeconds = req.minutes * 60;
    const done = [...results.values()];
    const secondsSoFar = done.reduce((s, c) => s + c.seconds, 0);
    const wordsSoFar = done.reduce((s, c) => s + c.words, 0);
    const measuredWpm = secondsSoFar > 0 ? wordsSoFar / (secondsSoFar / 60) : wpmFor(req.pace);
    const wanted = Math.round(((targetSeconds - secondsSoFar) / 60) * measuredWpm);
    // Never more than twice the planned recap, nor more than ten minutes of speech.
    const ceiling = Math.min(2 * recap.words, Math.round(10 * measuredWpm));
    const recapWords = Math.max(MIN_RECAP_WORDS, Math.min(wanted, ceiling));
    const recapMinutes = Math.round((recapWords / measuredWpm) * 10) / 10;
    const adjusted: Outline = {
      ...outline,
      chapters: outline.chapters.map((c) =>
        c.index === recap.index ? { ...c, words: recapWords, minutes: recapMinutes } : c,
      ),
    };
    await produce(recap.index, adjusted);
  }

  const chapters = [...results.values()].sort((a, b) => a.index - b.index);
  const targetSeconds = req.minutes * 60;
  const actualSeconds = chapters.reduce((s, c) => s + c.seconds, 0);
  const report: GuideReport = {
    request: req,
    outline,
    firstChapterMs,
    totalMs: now() - start,
    targetSeconds,
    actualSeconds,
    deviationPct: ((actualSeconds - targetSeconds) / targetSeconds) * 100,
    costs: ledger.lines(),
    warnings: chapters.flatMap((c) => warnings.get(c.index) ?? []),
    factCheckIssues: chapters.flatMap((c) => factCheckIssues.get(c.index) ?? []),
  };
  return { outline, chapters, sources, report };
}

/**
 * Re-render existing scripts with other voices. Speakers are taken from the scripts themselves:
 * Narrator means a one-host guide, otherwise the Teacher/Learner/Expert roles, mapped to voices in that order.
 */
export async function revoiceGuide(
  chapters: ChapterResult[],
  tts: TtsProvider,
  voices?: string[],
  render: typeof renderChapter = renderChapter,
): Promise<ChapterResult[]> {
  const speakers = new Set(chapters.flatMap((c) => c.script.segments.map((s) => s.speaker)));
  const map = voiceMap(speakers.has('Narrator') ? hostRoles(1) : hostRoles(3), tts, voices);
  const out: ChapterResult[] = [];
  for (const c of chapters) {
    const r = await render(c.script satisfies Script, tts, map);
    out.push({ ...c, audio: r.audio, seconds: r.seconds });
  }
  return out;
}
