import type { Script, Source } from '../types.js';
import { UNTRUSTED_RULE, wrapUntrusted } from './untrusted.js';

export function buildFactCheckPrompt(script: Script, sources: Source[]): { system: string; prompt: string } {
  const system = [
    'You are a careful fact-checker for AI audio learning guides.',
    'You correct claims that are wrong, unsupported by the sources, or stated with more certainty than the evidence allows, and return the corrected script.',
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
    '{"segments":[{"speaker","text"}],"changes":[{"segment": 0, "claim": "...", "problem": "...", "fix": "..."}]}',
    '"segments" is the full corrected script: every segment, in order, with the same speakers as the original and the same shape and spoken-word style. Only change what the fact-check requires.',
    '"changes" lists each claim you changed (segment number, the claim, the problem, the fix). Use an empty array if every claim holds up, and then return the script unchanged.',
  );
  return { system, prompt: parts.join('\n') };
}
