/** Split on sentence ends, packing sentences up to maxChars; long sentences split on word boundaries. */
export function chunkText(text: string, maxChars: number): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const sentences = clean.match(/[^.!?]+(?:[.!?]+["')\]]*|$)\s*/g) ?? [clean];
  const pieces: string[] = [];
  for (const s of sentences.map((x) => x.trim()).filter(Boolean)) {
    if (s.length <= maxChars) { pieces.push(s); continue; }
    let cur = '';
    for (const w of s.split(/\s+/)) {
      if (cur && cur.length + 1 + w.length > maxChars) { pieces.push(cur); cur = w; }
      else cur = cur ? `${cur} ${w}` : w;
    }
    if (cur) pieces.push(cur);
  }
  const chunks: string[] = [];
  let cur = '';
  for (const p of pieces) {
    if (cur && cur.length + 1 + p.length > maxChars) { chunks.push(cur); cur = p; }
    else cur = cur ? `${cur} ${p}` : p;
  }
  if (cur) chunks.push(cur);
  return chunks;
}
