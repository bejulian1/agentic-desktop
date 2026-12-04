// v1.6: a file's icon by its kind (TypeScript, JSON, Markdown, Dockerfile …), drawn from the glyphs
// in file-types.ts. Decorative: the file's name stands next to it.
import { For, Show } from "solid-js";
import { FILE_GLYPHS, fileKindOf, type FileKind } from "./file-types";

export function FileTypeIcon(props: { name?: string; kind?: FileKind; size?: number }) {
  const kind = () => props.kind ?? fileKindOf(props.name ?? "");
  const glyph = () => FILE_GLYPHS[kind()];
  const size = () => props.size ?? 14;
  return (
    <svg
      class="icon file-type-icon"
      data-file-kind={kind()}
      width={size()}
      height={size()}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      style={{ "--ft-light": glyph().light, "--ft-dark": glyph().dark }}
    >
      <For each={glyph().parts}>
        {(part) => (
          <Show when={part.tag === "text"} fallback={<Part tag={part.tag} attrs={part.attrs} />}>
            <text {...part.attrs}>{part.text}</text>
          </Show>
        )}
      </For>
    </svg>
  );
}

function Part(props: { tag: string; attrs: Record<string, string> }) {
  switch (props.tag) {
    case "rect": return <rect {...props.attrs} />;
    case "circle": return <circle {...props.attrs} />;
    case "ellipse": return <ellipse {...props.attrs} />;
    default: return <path {...props.attrs} />;
  }
}
