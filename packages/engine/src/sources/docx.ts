import { basename } from 'node:path';
import mammoth from 'mammoth';
import type { Source } from '../types.js';
import { checkWordCount, SourceUnreadableError } from './errors.js';

export async function readDocx(path: string, readFile: (p: string) => Promise<Buffer>): Promise<Source> {
  const buffer = await readFile(path);
  let value: string;
  try {
    ({ value } = await mammoth.extractRawText({ buffer }));
  } catch {
    throw new SourceUnreadableError('We could not open this Word file. It may be damaged or not a .docx file.');
  }
  checkWordCount(value, 'Word document');
  return { title: basename(path), text: value.trim() };
}
