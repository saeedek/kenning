import { describe, expect, it } from 'vitest';
import { GuideRequestSchema } from '../src/types.js';

describe('GuideRequestSchema', () => {
  it("parses a minimal topic request with defaults (style 'examples', pace 'normal', hosts 1)", () => {
    const r = GuideRequestSchema.parse({ topic: 'Black holes', minutes: 10 });
    expect(r.topic).toBe('Black holes');
    expect(r.minutes).toBe(10);
    expect(r.style).toBe('examples');
    expect(r.pace).toBe('normal');
    expect(r.hosts).toBe(1);
    expect(r.level).toBe('beginner');
  });

  it('rejects minutes 45 and 4', () => {
    expect(() => GuideRequestSchema.parse({ topic: 'x', minutes: 45 })).toThrow();
    expect(() => GuideRequestSchema.parse({ topic: 'x', minutes: 4 })).toThrow();
    expect(() => GuideRequestSchema.parse({ topic: 'x', minutes: 7.5 })).toThrow();
    expect(GuideRequestSchema.parse({ topic: 'x', minutes: 5 }).minutes).toBe(5);
    expect(GuideRequestSchema.parse({ topic: 'x', minutes: 30 }).minutes).toBe(30);
  });

  it('rejects hosts 4', () => {
    expect(() => GuideRequestSchema.parse({ topic: 'x', minutes: 10, hosts: 4 })).toThrow();
    expect(GuideRequestSchema.parse({ topic: 'x', minutes: 10, hosts: 3 }).hosts).toBe(3);
  });

  it('requires path for pdf/docx and url for url sources', () => {
    const base = { topic: 'x', minutes: 10 };
    expect(() => GuideRequestSchema.parse({ ...base, source: { kind: 'pdf' } })).toThrow();
    expect(() => GuideRequestSchema.parse({ ...base, source: { kind: 'docx' } })).toThrow();
    expect(() => GuideRequestSchema.parse({ ...base, source: { kind: 'url' } })).toThrow();
    expect(() => GuideRequestSchema.parse({ ...base, source: { kind: 'url', path: '/a' } })).toThrow();
    expect(GuideRequestSchema.parse({ ...base, source: { kind: 'pdf', path: '/a.pdf' } }).source?.path).toBe('/a.pdf');
    expect(GuideRequestSchema.parse({ ...base, source: { kind: 'docx', path: '/a.docx' } }).source?.kind).toBe('docx');
    expect(GuideRequestSchema.parse({ ...base, source: { kind: 'url', url: 'https://e.com' } }).source?.url).toBe('https://e.com');
  });

  it('trims topic and rejects empty topic', () => {
    expect(GuideRequestSchema.parse({ topic: '  Rome  ', minutes: 10 }).topic).toBe('Rome');
    expect(() => GuideRequestSchema.parse({ topic: '   ', minutes: 10 })).toThrow();
    expect(() => GuideRequestSchema.parse({ topic: '', minutes: 10 })).toThrow();
  });
});
