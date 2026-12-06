// Incremental splitter: turns a token stream into speakable sentences as soon as they complete,
// skipping code blocks and markdown syntax so TTS can start on the first sentence.

export function stripMarkdown(s: string): string {
  return s
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|\s)\*([^*\n]+)\*/g, "$1$2")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\|/g, ", ")
    .replace(/[*_~#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export class SpeechChunker {
  private buf = "";
  private inCode = false;
  private codeAnnounced = false;
  private emitted = 0;

  /** Feed streamed text; returns sentences ready to speak. */
  push(text: string): string[] {
    this.buf += text;
    return this.drain(false);
  }

  /** Flush whatever is left at the end of the stream. */
  end(): string[] {
    return this.drain(true);
  }

  private drain(final: boolean): string[] {
    const out: string[] = [];
    for (;;) {
      if (this.inCode) {
        const close = this.buf.indexOf("```");
        if (close < 0) {
          if (final) this.buf = "";
          else this.buf = this.buf.slice(Math.max(0, this.buf.length - 2)); // keep a partial fence
          break;
        }
        this.buf = this.buf.slice(close + 3).replace(/^[^\n]*\n?/, "");
        this.inCode = false;
        continue;
      }
      const fence = this.buf.indexOf("```");
      const searchIn = fence >= 0 ? this.buf.slice(0, fence) : this.buf;
      const cut = this.findBoundary(searchIn, final || fence >= 0);
      if (cut > 0) {
        this.emit(this.buf.slice(0, cut), out);
        this.buf = this.buf.slice(cut);
        continue;
      }
      if (fence >= 0) {
        this.emit(this.buf.slice(0, fence), out);
        if (!this.codeAnnounced) {
          out.push("I've put the code on screen.");
          this.codeAnnounced = true;
        }
        this.buf = this.buf.slice(fence + 3);
        this.inCode = true;
        continue;
      }
      if (final) {
        this.emit(this.buf, out);
        this.buf = "";
      }
      break;
    }
    return out;
  }

  private findBoundary(s: string, final: boolean): number {
    // First sentence can be short so speech starts quickly; later ones are batched a bit.
    const min = this.emitted === 0 ? 12 : 30;
    const re = /([.!?;:।])(\s+|$)|\n\s*\n|\n(?=\s*([-*+]|\d+\.)\s)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      const end = m.index + m[0].length;
      if (m.index + 1 === s.length && !final) break; // punctuation at buffer end: wait for more (could be "3.14")
      if (end >= min) return end;
    }
    if (s.length > 240) {
      const sp = s.lastIndexOf(", ", 220);
      return sp > 60 ? sp + 2 : s.lastIndexOf(" ", 220) + 1;
    }
    return final && s.trim() ? s.length : 0;
  }

  private emit(raw: string, out: string[]) {
    const t = stripMarkdown(raw);
    if (t.length > 1 && /[\p{L}\p{N}]/u.test(t)) {
      out.push(t);
      this.emitted++;
    }
  }
}

/** Extracts the fenced code blocks from a markdown answer. */
export function extractCode(md: string): string | null {
  const blocks = [...md.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1].replace(/\n$/, ""));
  return blocks.length ? blocks.join("\n\n") : null;
}

/** Markdown → plain text suitable for typing into a document. */
export function toPlainNotes(md: string): string {
  return md
    .replace(/```[^\n]*\n([\s\S]*?)```/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .trim();
}
