const MASK = "[skjult]";

function consume(text: string, limit: number, patterns: string[], mask: string): { output: string; length: number } {
  const positions = patterns.map((value) => text.indexOf(value));
  let cursor = 0;
  let output = "";
  for (;;) {
    let first = limit;
    let match = -1;
    for (let i = 0; i < patterns.length; i++) {
      if (positions[i] >= 0 && positions[i] < cursor) positions[i] = text.indexOf(patterns[i], cursor);
      // The patterns are sorted by length. Keep the longest match at the same position.
      if (positions[i] >= 0 && positions[i] < first) {
        first = positions[i];
        match = i;
      }
    }
    if (match < 0) break;
    output += text.slice(cursor, first) + mask;
    cursor = first + patterns[match].length;
  }
  const length = Math.max(cursor, limit);
  return { output: output + text.slice(cursor, length), length };
}

// How much of the end of the text could be the start of a secret that is still arriving: the
// longest end that is the beginning of a pattern. Only that much has to wait for the next chunk.
function pending(text: string, patterns: string[]): number {
  let hold = 0;
  for (const pattern of patterns) {
    let start = Math.max(0, text.length - pattern.length + 1);
    while ((start = text.indexOf(pattern[0], start)) >= 0 && text.length - start > hold) {
      if (pattern.startsWith(text.slice(start))) {
        hold = text.length - start;
        break;
      }
      start++;
    }
  }
  return hold;
}

// Each run keeps its own patterns. Match longer overlapping secrets first, in one pass
// so the replacement text itself is never scanned for secrets.
export class RunRedaction {
  private values = new Set<string>();
  private patterns: string[] = [];
  private mask = MASK;

  add(value: string): void {
    if (value.length < 4) return;
    for (const form of [
      value,
      encodeURIComponent(value.toWellFormed()),
      JSON.stringify(value).slice(1, -1),
      Buffer.from(value).toString("base64"),
      Buffer.from(value).toString("base64url"),
    ]) this.values.add(form);
    // Use literal search: long, encoded values can exceed the engine's regex size limit.
    this.patterns = [...this.values].sort((a, b) => b.length - a.length);
    this.mask = this.patterns.some((literal) => MASK.includes(literal)) ? "…" : MASK;
  }

  text(value: string): string {
    return this.patterns.length ? consume(value, value.length, this.patterns, this.mask).output : value;
  }

  // Retain the end of the unprocessed text only while it may be the start of a secret, so a match
  // spanning two chunks is recognized and everything else is passed on at once.
  stream(dynamic = false): (text: string, end?: boolean) => string {
    const initial = { patterns: this.patterns, mask: this.mask };
    let tail = "";
    return (text, end = false) => {
      const patterns = dynamic ? this.patterns : initial.patterns;
      const mask = dynamic ? this.mask : initial.mask;
      if (!patterns.length) return text;
      tail += text;
      const limit = end ? tail.length : tail.length - pending(tail, patterns);
      if (limit <= 0) return "";
      const { output, length } = consume(tail, limit, patterns, mask);
      tail = tail.slice(length);
      return output;
    };
  }
}
