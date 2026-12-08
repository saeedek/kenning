export const MAX_PDF_PAGES = 100;
export const MAX_WORDS = 60_000;
export const MIN_WORDS = 50;

export class SourceTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceTooLargeError';
  }
}

export class SourceUnreadableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceUnreadableError';
  }
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** Throws if text is too long or too short to learn from. */
export function checkWordCount(text: string, what: string): void {
  const words = countWords(text);
  if (words > MAX_WORDS) {
    throw new SourceTooLargeError(`This ${what} is too long (over 60,000 words). Try a shorter one or a section of it.`);
  }
  if (words < MIN_WORDS) {
    throw new SourceUnreadableError(
      `We could not find enough readable text in this ${what}. It may be scanned images, empty, or behind a login.`,
    );
  }
}
