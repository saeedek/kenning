import type { GuideRequest, Outline, Source, Style } from '../types.js';
import { hostRoles } from '../hosts.js';
import { MAX_WORDS } from '../sources/errors.js';
import { UNTRUSTED_RULE, wrapUntrusted } from './untrusted.js';

export const DISCLOSURE_LINE = 'This guide was written and voiced by AI.';

/** Keywords that mark a topic as medical, legal or financial. */
export const SENSITIVE_TOPIC_KEYWORDS: readonly string[] = [
  // medical
  'medical', 'medicine', 'medication', 'drug', 'dose', 'dosage', 'diagnosis', 'symptom', 'disease',
  'diabetes', 'cancer', 'surgery', 'therapy', 'treatment', 'health', 'pregnan', 'mental health', 'depression',
  // legal
  'legal', 'law', 'lawsuit', 'attorney', 'lawyer', 'contract', 'immigration', 'visa', 'custody', 'divorce',
  'liability', 'copyright', 'trademark', 'court',
  // financial
  'financ', 'invest', 'stock', 'tax', 'loan', 'mortgage', 'retirement', 'pension', 'crypto', 'insurance',
  'debt', 'bankruptcy', 'trading',
];

/**
 * Cap on the total words of source text placed in one chapter prompt. Equal to the upload maximum, so every
 * chapter sees the whole document; the cut only applies when several sources together exceed it.
 */
export const MAX_SOURCE_WORDS = MAX_WORDS;
export const TRUNCATION_MARKER = '[source truncated here]';

/** Truncate sources proportionally so their total stays within MAX_SOURCE_WORDS, marking each cut. */
function capSources(sources: Source[]): Source[] {
  const counts = sources.map((s) => s.text.split(/\s+/).filter(Boolean).length);
  const total = counts.reduce((a, b) => a + b, 0);
  if (total <= MAX_SOURCE_WORDS) return sources;
  return sources.map((s, i) => {
    const keep = Math.floor((counts[i]! * MAX_SOURCE_WORDS) / total);
    if (keep >= counts[i]!) return s;
    return { ...s, text: `${s.text.split(/\s+/).filter(Boolean).slice(0, keep).join(' ')} ${TRUNCATION_MARKER}` };
  });
}

export function isSensitiveTopic(topic: string): boolean {
  const t = topic.toLowerCase();
  return SENSITIVE_TOPIC_KEYWORDS.some((k) => t.includes(k));
}

const STYLE_INSTRUCTIONS: Record<Style, string> = {
  stories: 'Teach through stories and narrative: real or vivid scenarios, people, and turning points, with the lesson emerging from the story.',
  'step-by-step': 'Teach step by step: number the steps aloud, go in a clear order, and recap each step before moving on.',
  examples: 'Teach through concrete examples: introduce each idea, then immediately ground it with a specific, familiar example.',
  questions: 'Teach through questions: pose a question, let the listener think, then answer it and raise the next one.',
  dense: 'Teach densely and efficiently: minimal filler, high information per sentence, precise terminology with brief definitions.',
};

export function buildChapterPrompt(
  req: GuideRequest,
  outline: Outline,
  chapterIndex: number,
  sources: Source[],
  previousSummary?: string,
): { system: string; prompt: string } {
  const chapter = outline.chapters.find((c) => c.index === chapterIndex);
  if (!chapter) {
    throw new RangeError(`chapterIndex ${chapterIndex} is not in the outline (1 to ${outline.chapters.length})`);
  }
  const roles = hostRoles(req.hosts);
  const multi = roles.length > 1;
  const roleList = roles.join(', ');

  const system = [
    'You write scripts for AI audio learning guides. The script is read aloud by text-to-speech and heard without any visuals.',
    'Write for the ear: short sentences, plain words, no lists, headings, markdown, URLs or stage directions. Spell out numbers and symbols the way they are spoken.',
    'Output strict JSON only, with no commentary.',
    UNTRUSTED_RULE,
  ].join('\n');

  const parts: string[] = [
    'Guide topic:',
    wrapUntrusted('topic', req.topic),
    `Write chapter ${chapter.index} of ${outline.chapters.length}. Its title and summary:`,
    wrapUntrusted('chapter', `${chapter.title}: ${chapter.summary}`),
    `Length: about ${chapter.words} words (about ${chapter.minutes} minutes at ${req.pace} pace). Stay within 10% of that.`,
    `Level: ${req.level}.`,
    `Style: ${STYLE_INSTRUCTIONS[req.style]}`,
    '',
    'Outline of the whole guide:',
    wrapUntrusted(
      'outline',
      [`Title: ${outline.title}`, ...outline.chapters.map((c) => `${c.index}. ${c.title}: ${c.summary}`)].join('\n'),
    ),
  ];

  if (sources.length > 0) {
    parts.push('', 'Sources for this guide:');
    for (const s of capSources(sources)) {
      parts.push(wrapUntrusted(`source: ${s.title}${s.url ? ` (${s.url})` : ''}`, s.text));
    }
  }
  if (previousSummary?.trim()) {
    parts.push('', 'What the previous chapter covered:', wrapUntrusted('previous-chapter-summary', previousSummary));
  }
  if (req.background?.trim()) {
    parts.push('', 'What the listener already knows (pitch the chapter accordingly):', wrapUntrusted('background', req.background));
  }
  if (req.note?.trim()) {
    parts.push('', 'A note from the listener:', wrapUntrusted('note', req.note));
  }

  parts.push('', 'Requirements:');
  if (sources.length > 0) {
    parts.push(
      '- Ground every factual claim in the sources above. Do not invent facts, figures, quotes or names beyond what the sources support; if the sources do not cover something, leave it out or say plainly that it is not covered.',
    );
    if (req.source) {
      parts.push(
        '- The sources are material the listener supplied. Explain the material in your own words and teach from it; do not read it out word for word.',
      );
    }
  }
  if (multi) {
    parts.push(
      `- Write a conversation between these hosts: ${roleList}. Every role must speak, and the roles should react to each other rather than trade monologues.`,
      `- The Teacher explains, the Learner asks the questions a newcomer would ask${roles.includes('Expert') ? ', and the Expert adds depth, nuance and real-world detail' : ''}.`,
    );
  } else {
    parts.push('- One host, the Narrator, speaks directly to the listener.');
  }
  if (chapter.index === 1) {
    parts.push(
      `- The first segment must start with this exact sentence, spoken by ${roles[0]}: ${DISCLOSURE_LINE}`,
      '- After that, welcome the listener and say briefly what the guide will cover.',
    );
  } else {
    parts.push('- Continue naturally from the previous chapter. Do not re-introduce the guide or greet the listener again.');
  }
  if (chapter.isRecap) {
    parts.push(
      '- This is the final chapter. First recap the key ideas of the whole guide.',
      '- Then ask exactly 3 quiz questions, one at a time. After each question, say "take a moment" to think, leave a clear pause, then give the answer.',
      '- Finish with what to learn next: two or three concrete directions for going deeper.',
    );
  } else {
    parts.push('- End with a one-sentence bridge to the next chapter.');
  }
  if (isSensitiveTopic(req.topic)) {
    parts.push(
      '- This topic touches medical, legal or financial matters. Frame the content as general education, not personal advice, and suggest consulting a qualified professional for decisions that affect the listener.',
    );
  }

  parts.push(
    '',
    'Output format: JSON only, exactly this shape:',
    '{"segments":[{"speaker","text"}]}',
    `Each segment is one turn of speech. "speaker" must be one of: ${roles.map((r) => `"${r}"`).join(', ')}.`,
  );

  return { system, prompt: parts.join('\n') };
}
