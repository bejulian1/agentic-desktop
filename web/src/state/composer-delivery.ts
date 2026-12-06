import type { Attachment } from "../../../shared/protocol";
import { createSignal } from "solid-js";

export interface ComposerDelivery {
  images: File[];
  attachments?: Attachment[];
  text: string;
  // Siter: excerpts from an answer, shown as removable quote cards above the field and sent as
  // quoted context in front of the message.
  citations?: string[];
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
    } : delivery,
  });
}

// Each citation is one quoted block under a short heading, then the message itself.
export function withCitations(citations: readonly string[], text: string, heading: string): string {
  const quoted = citations.filter((c) => c.trim()).map((c) => c.split(/\r?\n/).map((line) => `> ${line}`).join("\n"));
  if (!quoted.length) return text;
  return `${heading}\n\n${quoted.join("\n\n")}${text ? `\n\n${text}` : ""}`;
}
