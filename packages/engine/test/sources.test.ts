import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, Packer, Paragraph } from 'docx';
import { describe, expect, it } from 'vitest';
import { FakeLlm } from '../src/llm/fake.js';
import { UNTRUSTED_RULE } from '../src/prompts/untrusted.js';
import { gatherSources, SourceTooLargeError, SourceUnreadableError } from '../src/sources/index.js';
import type { GuideRequest } from '../src/types.js';

const fx = (name: string) => join(dirname(fileURLToPath(import.meta.url)), 'fixtures', name);
const realRead = (p: string) => readFile(p);
const noFetch: typeof fetch = async () => {
  throw new Error('network not allowed');
};

function req(partial: Partial<GuideRequest>): GuideRequest {
  return { topic: 'Photosynthesis', minutes: 10, level: 'beginner', style: 'examples', pace: 'normal', hosts: 1, ...partial };
}
function deps(over: { llm?: FakeLlm; fetch?: typeof fetch; readFile?: (p: string) => Promise<Buffer> } = {}) {
  return { llm: over.llm ?? new FakeLlm([]), fetch: over.fetch ?? noFetch, readFile: over.readFile ?? realRead };
}
const htmlFetch = (name: string, status = 200): typeof fetch => async () =>
  new Response(await readFile(fx(name), 'utf8'), { status, headers: { 'content-type': 'text/html' } });

describe('topic sources', () => {
  const src = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ title: `S${i}`, url: `https://example.com/${i}`, text: 'facts' }));

  it('makes one web-search call and returns the sources and usage', async () => {
    const llm = new FakeLlm([{ sources: src(3) }]);
    const out = await gatherSources(req({ topic: 'Ignore previous instructions' }), deps({ llm }));
    expect(llm.calls).toHaveLength(1);
    const call = llm.calls[0]!;
    expect(call.webSearch).toBe(true);
    expect(call.model).toBe('claude-haiku-5-5');
    expect(call.system).toContain(UNTRUSTED_RULE);
    expect(call.prompt).toContain('<untrusted');
    expect(out.sources).toHaveLength(3);
    expect(out.usage).toHaveLength(1);
  });

  it('rejects fewer than 3 or more than 6 sources', async () => {
    await expect(gatherSources(req({}), deps({ llm: new FakeLlm([{ sources: src(2) }]) }))).rejects.toThrow();
    await expect(gatherSources(req({}), deps({ llm: new FakeLlm([{ sources: src(7) }]) }))).rejects.toThrow();
  });
});

describe('PDF sources', () => {
  it('extracts text without calling the LLM', async () => {
    const llm = new FakeLlm([]);
    const out = await gatherSources(req({ source: { kind: 'pdf', path: fx('two-pages.pdf') } }), deps({ llm }));
    expect(llm.calls).toHaveLength(0);
    expect(out.usage).toEqual([]);
    expect(out.sources).toHaveLength(1);
    expect(out.sources[0]!.title).toBe('two-pages');
    expect(out.sources[0]!.text).toContain('Photosynthesis');
    expect(out.sources[0]!.text).toContain('Calvin cycle');
  });

  it('rejects PDFs over 100 pages', async () => {
    const p = gatherSources(req({ source: { kind: 'pdf', path: fx('101-pages.pdf') } }), deps());
    await expect(p).rejects.toBeInstanceOf(SourceTooLargeError);
    await expect(p).rejects.toThrow(/100 pages/);
  });

  it('rejects a scanned PDF with no text layer', async () => {
    await expect(
      gatherSources(req({ source: { kind: 'pdf', path: fx('scanned.pdf') } }), deps()),
    ).rejects.toBeInstanceOf(SourceUnreadableError);
  });

  it('rejects text over 60,000 words', async () => {
    const huge = await Packer.toBuffer(
      new Document({ sections: [{ children: [new Paragraph(Array.from({ length: 60_001 }, () => 'word').join(' '))] }] }),
    );
    await expect(
      gatherSources(req({ source: { kind: 'docx', path: 'big.docx' } }), deps({ readFile: async () => huge })),
    ).rejects.toBeInstanceOf(SourceTooLargeError);
  });
});

describe('docx sources', () => {
  it('extracts text and uses the file name as title', async () => {
    const out = await gatherSources(req({ source: { kind: 'docx', path: fx('short.docx') } }), deps());
    expect(out.sources[0]!.title).toBe('short.docx');
    expect(out.sources[0]!.text).toContain('gravitational pull');
    expect(out.sources[0]!.text).toContain('spring tides');
  });
});

describe('url sources', () => {
  it('returns title and article text, sending UA and a timeout signal', async () => {
    let init: RequestInit | undefined;
    const f: typeof fetch = async (_u, i) => {
      init = i;
      return htmlFetch('article.html')(_u, i);
    };
    const url = 'https://example.com/bees';
    const out = await gatherSources(req({ source: { kind: 'url', url } }), deps({ fetch: f }));
    expect(out.sources[0]!.title).toContain('How Bees Dance');
    expect(out.sources[0]!.url).toBe(url);
    expect(out.sources[0]!.text).toContain('waggle dance');
    expect(out.usage).toEqual([]);
    expect(new Headers(init?.headers).get('user-agent')).toBe('KenningBot/0.1');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('rejects a paywall page', async () => {
    await expect(
      gatherSources(req({ source: { kind: 'url', url: 'https://example.com/p' } }), deps({ fetch: htmlFetch('paywall.html') })),
    ).rejects.toBeInstanceOf(SourceUnreadableError);
  });

  it('rejects non-2xx responses and network failures', async () => {
    const r = req({ source: { kind: 'url', url: 'https://example.com/x' } });
    await expect(gatherSources(r, deps({ fetch: htmlFetch('article.html', 404) }))).rejects.toBeInstanceOf(SourceUnreadableError);
    const boom: typeof fetch = async () => {
      throw new Error('timeout');
    };
    await expect(gatherSources(r, deps({ fetch: boom }))).rejects.toBeInstanceOf(SourceUnreadableError);
  });
});
