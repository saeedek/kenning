import type { Llm, LlmUsage } from '../llm/types.js';
import type { GuideRequest, Source } from '../types.js';
import { readDocx } from './docx.js';
import { readPdf } from './pdf.js';
import { searchTopic } from './topic.js';
import { readUrl } from './url.js';

export { SourceTooLargeError, SourceUnreadableError } from './errors.js';

export type SourceDeps = {
  llm: Llm;
  fetch: typeof fetch;
  readFile: (p: string) => Promise<Buffer>;
};

/** Gather material: only the given source when one is set, otherwise a topic web search. */
export async function gatherSources(
  req: GuideRequest,
  deps: SourceDeps,
): Promise<{ sources: Source[]; usage: LlmUsage[] }> {
  const s = req.source;
  if (!s) return searchTopic(deps.llm, req.topic);
  const source =
    s.kind === 'pdf'
      ? await readPdf(s.path!, deps.readFile)
      : s.kind === 'docx'
        ? await readDocx(s.path!, deps.readFile)
        : await readUrl(s.url!, deps.fetch);
  return { sources: [source], usage: [] };
}
