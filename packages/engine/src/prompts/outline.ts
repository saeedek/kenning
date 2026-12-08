import type { GuideRequest, Source } from '../types.js';
import { hostRoles } from '../hosts.js';
import { UNTRUSTED_RULE, wrapUntrusted } from './untrusted.js';

export function buildOutlinePrompt(
  req: GuideRequest,
  sources: Source[],
  plan: number[],
): { system: string; prompt: string } {
  const n = plan.length;
  const system = [
    'You plan audio learning guides: spoken, listen-only lessons that people hear while walking, driving or doing chores.',
    'You write outlines only, as strict JSON with no commentary.',
    UNTRUSTED_RULE,
  ].join('\n');

  const parts: string[] = [
    'Plan an audio guide about this topic:',
    wrapUntrusted('topic', req.topic),,
    `Level: ${req.level}. Style: ${req.style}. Total length: ${req.minutes} minutes. Hosts: ${hostRoles(req.hosts).join(', ')}.`,
    '',
    `Use exactly ${n} chapters with these lengths, in order:`,
    ...plan.map((m, i) => `${i + 1}. ${m} minutes`),
    '',
    'Rules:',
    '- Each chapter builds on the one before and can be understood by ear alone.',
    '- Give each chapter a short spoken-friendly title and a one or two sentence summary of what it covers.',
    `- The last chapter is a recap with 3 quiz questions, followed by what to learn next.`,
  ];

  if (req.background?.trim()) {
    parts.push('', 'What the listener already knows:', wrapUntrusted('background', req.background));
  }
  if (req.note?.trim()) {
    parts.push('', 'A note from the listener:', wrapUntrusted('note', req.note));
  }
  if (sources.length > 0) {
    parts.push('', 'Source material to base the guide on:');
    for (const s of sources) {
      parts.push(wrapUntrusted(`source: ${s.title}${s.url ? ` (${s.url})` : ''}`, s.text));
    }
  }

  parts.push(
    '',
    'Output format: JSON only, exactly this shape:',
    `{"title": "guide title", "chapters": [{"title": "...", "summary": "..."}]}`,
    `The "chapters" array must contain exactly ${n} chapters.`,
  );

  return { system, prompt: parts.join('\n') };
}
