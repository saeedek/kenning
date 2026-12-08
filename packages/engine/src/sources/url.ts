import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';
import type { Source } from '../types.js';
import { checkWordCount, SourceUnreadableError } from './errors.js';

export async function readUrl(url: string, fetchFn: typeof fetch): Promise<Source> {
  let html: string;
  try {
    const res = await fetchFn(url, {
      headers: { 'User-Agent': 'KenningBot/0.1' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new SourceUnreadableError(`We could not open that link (the site answered ${res.status}).`);
    html = await res.text();
  } catch (e) {
    if (e instanceof SourceUnreadableError) throw e;
    throw new SourceUnreadableError('We could not reach that link. Check the address and try again.');
  }
  const article = new Readability(new JSDOM(html, { url }).window.document).parse();
  if (!article) throw new SourceUnreadableError('We could not find an article to read on that page.');
  const text = (article.textContent ?? '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
  checkWordCount(text, 'web page');
  return { title: article.title?.trim() || url, url, text };
}
