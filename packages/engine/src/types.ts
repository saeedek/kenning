import { z } from 'zod';

export const LEVELS = ['beginner', 'intermediate', 'advanced'] as const;
export const STYLES = ['stories', 'step-by-step', 'examples', 'questions', 'dense'] as const;
export const PACES = ['relaxed', 'normal', 'fast'] as const;

export const LevelSchema = z.enum(LEVELS);
export const StyleSchema = z.enum(STYLES);
export type Level = z.infer<typeof LevelSchema>;
export type Style = z.infer<typeof StyleSchema>;
export type Pace = (typeof PACES)[number];

const SourceRefSchema = z
  .object({
    kind: z.enum(['pdf', 'docx', 'url']),
    path: z.string().min(1).optional(),
    url: z.string().min(1).optional(),
  })
  .superRefine((s, ctx) => {
    if (s.kind === 'url') {
      if (!s.url) ctx.addIssue({ code: 'custom', path: ['url'], message: 'url is required for url sources' });
    } else if (!s.path) {
      ctx.addIssue({ code: 'custom', path: ['path'], message: `path is required for ${s.kind} sources` });
    }
  });

export const GuideRequestSchema = z.object({
  topic: z.string().trim().min(1),
  source: SourceRefSchema.optional(),
  minutes: z.number().int().min(5).max(30),
  level: LevelSchema.default('beginner'),
  style: StyleSchema.default('examples'),
  pace: z.enum(PACES).default('normal'),
  background: z.string().optional(),
  note: z.string().optional(),
  hosts: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
});

export type GuideRequest = z.infer<typeof GuideRequestSchema>;

export type Source = { title: string; url?: string; text: string };

export type OutlineChapter = {
  index: number;
  title: string;
  summary: string;
  minutes: number;
  words: number;
  isRecap: boolean;
};
export type Outline = { title: string; chapters: OutlineChapter[] };

export type Segment = { speaker: string; text: string };
export type Script = { chapterIndex: number; segments: Segment[] };

export type ChapterResult = {
  index: number;
  title: string;
  mp3Path?: string;
  audio: Buffer;
  seconds: number;
  words: number;
  script: Script;
};

export type CostLine = {
  kind: 'llm' | 'tts';
  provider: string;
  model?: string;
  units: number;
  unit: 'tokens' | 'chars';
  usd: number;
  credits?: number;
};

export type GuideReport = {
  request: GuideRequest;
  outline: Outline;
  firstChapterMs: number;
  totalMs: number;
  targetSeconds: number;
  actualSeconds: number;
  deviationPct: number;
  costs: CostLine[];
  /** writeChapter warnings (e.g. word budget misses), each prefixed "Chapter N: ". */
  warnings?: string[];
  /** Fact-check corrections and rejections, each prefixed "Chapter N: ". */
  factCheckIssues?: string[];
};
