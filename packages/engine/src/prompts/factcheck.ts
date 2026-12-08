import type { Script, Source } from '../types.js';
import { UNTRUSTED_RULE, wrapUntrusted } from './untrusted.js';

export function buildFactCheckPrompt(script: Script, sources: Source[]): { system: string; prompt: string } {
  const system = [
    'You are a careful fact-checker for AI audio learning guides.',
    'You flag claims that are wrong, unsupported by the sources, or stated with more certainty than the evidence allows.',
    'Output strict JSON only, with no commentary.',
    UNTRUSTED_RULE,
  ].join('\n');

  const text = script.segments.map((s, i) => `[${i}] ${s.speaker}: ${s.text}`).join('\n');
  const parts: string[] = [
    `Check the factual claims in chapter ${script.chapterIndex} of an audio guide.`,
    '',
    'Script (segment number in brackets):',
    wrapUntrusted('script', text),
  ];
  if (sources.length > 0) {
    parts.push('', 'Sources to check against:');
    for (const s of sources) parts.push(wrapUntrusted(`source: ${s.title}${s.url ? ` (${s.url})` : ''}`, s.text));
  } else {
    parts.push('', 'No sources were provided; use your own knowledge and flag only claims you are confident are wrong or doubtful.');
  }
  parts.push(
    '',
    'Output format: JSON only, exactly this shape:',
    '{"issues":[{"segment": 0, "claim": "...", "problem": "...", "fix": "..."}]}',
    'Return {"issues":[]} if every claim holds up.',
  );
  return { system, prompt: parts.join('\n') };
}
