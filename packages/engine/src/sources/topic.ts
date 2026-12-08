import { z } from 'zod';
import type { Llm, LlmUsage } from '../llm/types.js';
import { UNTRUSTED_RULE, wrapUntrusted } from '../prompts/untrusted.js';
import type { Source } from '../types.js';

export const TOPIC_MODEL = 'claude-haiku-5-5';

export const TopicSourcesSchema = z.object({
  sources: z
    .array(z.object({ title: z.string().min(1), url: z.string().min(1), text: z.string().min(1) }))
    .min(3)
    .max(6),
});

export const TOPIC_SYSTEM =
  'You research topics for an audio learning app. Use web search to find reliable sources. ' +
  UNTRUSTED_RULE;

export function topicPrompt(topic: string): string {
  return [
    'Find 3 to 6 reliable, varied sources on the topic below.',
    'For each, give its title, its url, and "text": the key facts from that source in the source\'s own terms, at most about 400 words.',
    'Reply with only JSON: {"sources":[{"title":"...","url":"...","text":"..."}]}',
    '',
    wrapUntrusted('topic', topic),
  ].join('\n');
}

export async function searchTopic(llm: Llm, topic: string): Promise<{ sources: Source[]; usage: LlmUsage[] }> {
  const { data, usage } = await llm.json({
    model: TOPIC_MODEL,
    system: TOPIC_SYSTEM,
    prompt: topicPrompt(topic),
    schema: TopicSourcesSchema,
    webSearch: true,
  });
  return { sources: data.sources, usage: [usage] };
}
