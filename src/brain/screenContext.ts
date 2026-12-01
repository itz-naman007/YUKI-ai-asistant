// Turns raw OCR text into a small, relevant context block before anything reaches an LLM.

export type ScreenKind = "error" | "code" | "math" | "prose" | "ui" | "empty";

const CODE_HINTS =
  /[{};]\s*$|^\s*(def|class|function|const|let|var|import|from|return|if|else|elif|for|while|public|private|static|void|int|#include|fn|let mut|package|using|try|catch|except)\b|=>|\(\)|==|!=|\+\+|::/;
const ERROR_HINTS =
  /\b(error|exception|traceback|failed|failure|undefined|is not defined|cannot|can't|unexpected|segmentation fault|stack trace|warning|panicked|nullpointer|typeerror|syntaxerror|valueerror|keyerror|indexerror|nameerror|attributeerror)\b|line \d+|:\d+:\d+/i;
const MATH_HINTS = /[=∑∫√π±≤≥≠∞^]|\b(sin|cos|tan|log|lim|dx|dy|matrix|theorem|equation|solve|derivative|integral)\b/i;

export function cleanLines(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+$/, ""));
  const out: string[] = [];
  for (const l of lines) {
    const t = l.trim();
    if (t.length < 2) continue;
    if (out.length && out[out.length - 1].trim() === t) continue;
    out.push(l);
  }
  return out;
}

export function classify(text: string): ScreenKind {
  const lines = cleanLines(text);
  if (!lines.length) return "empty";
  let code = 0,
    err = 0,
    math = 0,
    words = 0,
    short = 0;
  for (const l of lines) {
    if (CODE_HINTS.test(l)) code++;
    if (ERROR_HINTS.test(l)) err++;
    if (MATH_HINTS.test(l)) math++;
    const w = l.trim().split(/\s+/).length;
    words += w;
    if (w <= 2) short++;
  }
  const n = lines.length;
  if (err >= 1 && (code / n > 0.1 || code >= 3)) return "error";
  if (code / n > 0.25) return "code";
  if (math / n > 0.25) return "math";
  if (short / n > 0.6 && words / n < 3) return "ui";
  return "prose";
}

const STOP = new Set(
  "the a an and or but is are was were be to of in on at for with this that these those it its my me i you your what why how when where which who can could should would do does did please explain tell show help screen here there about".split(
    " ",
  ),
);

function keywords(q: string): string[] {
  return q
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((w) => w.length > 2 && !STOP.has(w));
}

/** Keeps the lines that matter for the question, within maxChars, in original order. */
export function extractRelevant(text: string, question: string, maxChars = 3600): { text: string; kind: ScreenKind } {
  const kind = classify(text);
  const lines = cleanLines(text);
  const whole = lines.join("\n");
  if (whole.length <= maxChars) return { text: whole, kind };

  const keep = new Set<number>();
  const addWindow = (i: number, before: number, after: number) => {
    for (let k = Math.max(0, i - before); k <= Math.min(lines.length - 1, i + after); k++) keep.add(k);
  };
  const size = () => [...keep].reduce((a, i) => a + lines[i].length + 1, 0);

  // 1. errors and their surrounding code
  lines.forEach((l, i) => {
    if (ERROR_HINTS.test(l)) addWindow(i, 6, 3);
  });
  // 2. lines that share words with the question
  const kw = keywords(question);
  if (kw.length) {
    const scored = lines
      .map((l, i) => ({ i, s: kw.reduce((a, w) => a + (l.toLowerCase().includes(w) ? 1 : 0), 0) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s);
    for (const { i } of scored) {
      if (size() > maxChars * 0.8) break;
      addWindow(i, 2, 2);
    }
  }
  // 3. fill with the top of the content (titles, first paragraphs)
  for (let i = 0; i < lines.length && size() < maxChars * 0.9; i++) keep.add(i);

  const ordered = [...keep].sort((a, b) => a - b);
  const out: string[] = [];
  let used = 0;
  let prev = -2;
  for (const i of ordered) {
    if (used + lines[i].length > maxChars) break;
    if (prev >= 0 && i !== prev + 1) out.push("…");
    out.push(lines[i]);
    used += lines[i].length + 1;
    prev = i;
  }
  return { text: out.join("\n"), kind };
}

/** Lecture capture: keeps only lines not seen before, bounded in size. */
export class LectureBuffer {
  private seen = new Set<string>();
  private parts: string[] = [];
  private total = 0;
  constructor(private maxChars = 24000) {}
  add(text: string): number {
    const fresh: string[] = [];
    for (const l of cleanLines(text)) {
      const key = l.toLowerCase().replace(/[^a-z0-9]+/g, "");
      if (key.length < 4 || this.seen.has(key)) continue;
      this.seen.add(key);
      fresh.push(l.trim());
    }
    if (fresh.length) {
      const block = fresh.join("\n");
      this.parts.push(block);
      this.total += block.length;
      while (this.total > this.maxChars && this.parts.length > 1) this.total -= this.parts.shift()!.length;
    }
    return fresh.length;
  }
  text() {
    return this.parts.join("\n");
  }
  get size() {
    return this.total;
  }
  clear() {
    this.seen.clear();
    this.parts = [];
    this.total = 0;
  }
}
