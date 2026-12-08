import { basename, extname } from 'node:path';
import { extractText, getDocumentProxy, getMeta } from 'unpdf';
import type { Source } from '../types.js';
import { checkWordCount, MAX_PDF_PAGES, SourceTooLargeError, SourceUnreadableError } from './errors.js';

export async function readPdf(path: string, readFile: (p: string) => Promise<Buffer>): Promise<Source> {
  const buf = await readFile(path);
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buf));
  } catch {
    throw new SourceUnreadableError('We could not open this PDF. It may be damaged or password protected.');
  }
  {
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new SourceTooLargeError(`This PDF has ${pdf.numPages} pages. The limit is 100 pages.`);
    }
    const { text } = await extractText(pdf, { mergePages: true });
    checkWordCount(text, 'PDF');
    let title = basename(path, extname(path));
    try {
      const info = (await getMeta(pdf)).info as { Title?: unknown } | undefined;
      if (typeof info?.Title === 'string' && info.Title.trim()) title = info.Title.trim();
    } catch {
      // metadata is optional
    }
    return { title, text: text.trim() };
  }
}
