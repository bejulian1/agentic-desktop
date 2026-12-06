import type { Attachment } from "../../../shared/protocol.ts";
import { createSignal } from "solid-js";

export interface ComposerDelivery {
  images: File[];
  attachments?: Attachment[];
  text: string;
  // Siter: excerpts from an answer, shown as removable quote cards above the field and sent as
  // quoted context in front of the message.
  citations?: string[];
  // Send at once when the field was empty and the thread is idle (Studio's «Hva gjør dette?»).
  // Otherwise the delivery only fills the field, so nothing is sent on top of a draft or a run.
  submit?: boolean;
}

// A thread's field takes deliveries immediately, or when its pane next mounts. Keep every
// delivery when a field is not mounted yet (for example while a new side chat opens).
export const [composerDeliveries, setComposerDeliveries] = createSignal<Record<string, ComposerDelivery>>({});
export function deliverToComposer(key: string, delivery: ComposerDelivery): void {
  const pending = composerDeliveries()[key];
  setComposerDeliveries({
    ...composerDeliveries(),
    [key]: pending ? {
      images: [...pending.images, ...delivery.images],
      attachments: [...(pending.attachments ?? []), ...(delivery.attachments ?? [])],
      text: [pending.text, delivery.text].filter(Boolean).join("\n\n"),
      citations: [...(pending.citations ?? []), ...(delivery.citations ?? [])],
      submit: false,
    } : delivery,
  });
}

// Kode Studio cites code as `path:12–24` and a fenced block. The fence is longer than any run of
// backticks in the code, so the block always closes where it should.
const LANGUAGES: Record<string, string> = { yml: "yaml", md: "markdown", sh: "bash", py: "python", rs: "rust", rb: "ruby", kt: "kotlin", htm: "html", mjs: "js", cjs: "js" };
export function formatCodeCitation(path: string, fromLine: number, toLine: number, code: string): string {
  const range = fromLine === toLine ? `${fromLine}` : `${fromLine}–${toLine}`;
  const longest = Math.max(0, ...[...code.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  const extension = /\.([a-z0-9+#-]{1,10})$/i.exec(path)?.[1].toLowerCase() ?? "";
  return `\`${path.replace(/[`\n]/g, "")}:${range}\`\n${fence}${LANGUAGES[extension] ?? extension}\n${code.replace(/\r\n/g, "\n").replace(/\n$/, "")}\n${fence}`;
}

export interface CodeCitation { label: string; language: string; code: string }
export function parseCodeCitation(citation: string): CodeCitation | null {
  const match = /^`([^`\n]+:\d+(?:–\d+)?)`\n(`{3,})([\w+#.-]*)\n([\s\S]*)\n\2$/.exec(citation);
  return match ? { label: match[1], language: match[3], code: match[4] } : null;
}

// Each citation is one quoted block under a short heading, then the message itself. A code
// citation is already a labelled, fenced block and goes as it is.
export function withCitations(citations: readonly string[], text: string, heading: string): string {
  const quoted = citations.filter((c) => c.trim()).map((c) => parseCodeCitation(c) ? c : c.split(/\r?\n/).map((line) => `> ${line}`).join("\n"));
  if (!quoted.length) return text;
  return `${heading}\n\n${quoted.join("\n\n")}${text ? `\n\n${text}` : ""}`;
}
