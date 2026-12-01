// Read-only CodeMirror. Languages load on demand too.
import { Compartment, EditorState, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, highlightSpecialChars, lineNumbers, type DecorationSet } from "@codemirror/view";
import { syntaxHighlighting } from "@codemirror/language";
import { classHighlighter } from "@lezer/highlight";

export async function languageFor(path: string): Promise<Extension> {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  switch (ext) {
    case "js": case "mjs": case "cjs": case "jsx":
      return (await import("@codemirror/lang-javascript")).javascript({ jsx: true });
    case "ts": case "mts": case "cts":
      return (await import("@codemirror/lang-javascript")).javascript({ typescript: true });
    case "tsx":
      return (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: true });
    case "html": case "htm": case "svg": case "xml":
      return (await import("@codemirror/lang-html")).html();
    case "css": case "scss":
      return (await import("@codemirror/lang-css")).css();
    case "json": case "jsonc":
      return (await import("@codemirror/lang-json")).json();
    case "md": case "markdown":
      return (await import("@codemirror/lang-markdown")).markdown();
    case "py":
      return (await import("@codemirror/lang-python")).python();
    case "rs":
      return (await import("@codemirror/lang-rust")).rust();
    default:
      return [];
  }
}

export interface ReadonlyEditor {
  // line: scrolled to the middle of the view and marked, for a jump from `src/app.ts:42`.
  show(path: string, text: string, line?: number): Promise<void>;
  destroy(): void;
}

// The line a jump landed on. It stays marked until another file or line is shown, so the eye
// finds it also after looking away.
const markLine = StateEffect.define<number | null>();
const jumpMark = Decoration.line({ class: "cm-jump-line" });
const jumpLine = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    let next = tr.docChanged ? Decoration.none : marks;
    for (const effect of tr.effects) if (effect.is(markLine)) next = effect.value === null ? Decoration.none : Decoration.set([jumpMark.range(effect.value)]);
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "var(--code-font-size, 12.5px)", backgroundColor: "var(--code-bg, transparent)", color: "var(--code-fg, var(--text))" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.55", overflow: "auto" },
  ".cm-gutters": { backgroundColor: "transparent", color: "var(--text-3)", border: "none" },
  "&.cm-focused": { outline: "none" },
  ".cm-selectionBackground, ::selection": { backgroundColor: "var(--selection)" },
  // A surface the code colours are checked on (scripts/kontrast.ts), with the accent as a bar at
  // the edge: a tint of the accent behind the text would cost contrast in the palest themes.
  ".cm-jump-line": { backgroundColor: "var(--surface-2)", boxShadow: "inset 3px 0 0 var(--accent)" },
});

export function createReadonlyEditor(parent: HTMLElement): ReadonlyEditor {
  const language = new Compartment();
  const view = new EditorView({
    parent,
    state: EditorState.create({
      extensions: [
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        lineNumbers(),
        highlightSpecialChars(),
        syntaxHighlighting(classHighlighter),
        language.of([]),
        jumpLine,
        theme,
      ],
    }),
  });
  let shownPath = "";
  let destroyed = false;
  return {
    async show(path, text, line) {
      if (destroyed) return;
      const sameFile = path === shownPath;
      shownPath = path;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      // A line past the end of the file lands on its last line, which is the closest there is.
      if (line) {
        const at = view.state.doc.line(Math.min(Math.max(1, line), view.state.doc.lines)).from;
        view.dispatch({ effects: [markLine.of(at), EditorView.scrollIntoView(at, { y: "center" })] });
      }
      if (!sameFile) {
        const extension = await languageFor(path);
        if (!destroyed && shownPath === path) view.dispatch({ effects: language.reconfigure(extension) });
      }
    },
    destroy: () => { destroyed = true; shownPath = ""; view.destroy(); },
  };
}
