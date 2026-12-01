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

  // Retain enough of the unprocessed tail to recognize a match spanning two pipe chunks.
  stream(dynamic = false): (text: string, end?: boolean) => string {
    const initial = { patterns: this.patterns, mask: this.mask };
    let tail = "";
    return (text, end = false) => {
      const patterns = dynamic ? this.patterns : initial.patterns;
      const mask = dynamic ? this.mask : initial.mask;
      if (!patterns.length) return text;
      const overlap = patterns[0].length - 1;
      tail += text;
      const limit = end ? tail.length : tail.length - overlap;
      if (limit <= 0) return "";
      const { output, length } = consume(tail, limit, patterns, mask);
      tail = tail.slice(length);
      return output;
    };
  }
}
