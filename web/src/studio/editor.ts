import { t } from "../lib/i18n";
import { Annotation, Compartment, EditorSelection, EditorState, Prec, StateEffect, StateField, type ChangeSet, type Transaction } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, type DecorationSet } from "@codemirror/view";
import { bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { classHighlighter } from "@lezer/highlight";
import { languageFor } from "../panels/editor";

const external = Annotation.define<boolean>();
const MAX_MATCHES = 5000;
const MAX_MARKED_LINES = 5000;
// Code selections hand at most this much text to Siter; the toolbar says so when there is more.
export const MAX_CODE_SELECTION = 64_000;

// The lines the agent just wrote. They stay marked until the file changes again (the user types, or
// the buffer is replaced), or the marks are cleared.
const setAgentLines = StateEffect.define<number[]>();
const agentLineMark = Decoration.line({ class: "cm-agent-changed" });
const agentLines = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    for (const effect of tr.effects) {
      if (!effect.is(setAgentLines)) continue;
      const lines = [...new Set(effect.value)].filter((n) => Number.isInteger(n) && n >= 1 && n <= tr.state.doc.lines).sort((a, b) => a - b).slice(0, MAX_MARKED_LINES);
      return Decoration.set(lines.map((n) => agentLineMark.range(tr.state.doc.line(n).from)));
    }
    return tr.docChanged ? Decoration.none : marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "var(--code-font-size, 13px)", color: "var(--code-fg, var(--text))", backgroundColor: "var(--code-bg, transparent)" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", overflow: "auto", lineHeight: "1.65" },
  ".cm-content": { padding: "12px 0 48px", caretColor: "var(--text)" },
  ".cm-gutters": { backgroundColor: "transparent", color: "var(--text-4)", border: "none", paddingRight: "10px" },
  ".cm-activeLine": { backgroundColor: "var(--hover)" },
  ".cm-activeLineGutter": { color: "var(--text)", backgroundColor: "transparent" },
  "&.cm-focused": { outline: "none" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "var(--selection)" },
  ".cm-cursor": { borderLeftColor: "var(--text)" },
  ".cm-matchingBracket": { backgroundColor: "var(--accent-soft)" },
  ".cm-agent-changed": { backgroundColor: "color-mix(in srgb, var(--ok) 11%, transparent)", boxShadow: "inset 2px 0 0 var(--ok)" },
});

type Step = { changes: ChangeSet; selection: EditorSelection };
export interface StudioEditorSession { state: EditorState; undo: Step[]; redo: Step[]; lastAt: number }
export interface StudioFindResult { count: number; index: number }
// A selection in the editor, for Siter / Hva gjør dette?. Lines are 1-based and inclusive; a
// selection that ends at the very start of a line does not count that line. coords is null when the
// selection is scrolled out of view.
export interface StudioCodeSelection {
  fromLine: number;
  toLine: number;
  text: string;
  length: number;
  coords: { left: number; top: number; bottom: number } | null;
}
export interface StudioEditor {
  session: StudioEditorSession;
  replace(text: string): void;
  find(text: string, backwards?: boolean): StudioFindResult;
  // The live selection, or the cursor's line when nothing is selected.
  selection(): StudioCodeSelection;
  // Forget the shown selection until it changes, so scrolling does not bring the toolbar back.
  dismissSelection(): void;
  goToLine(line: number, column?: number, focus?: boolean): void;
  highlightAgentLines(lines: number[]): void;
  focus(): void;
  destroy(): void;
}

function describeSelection(view: EditorView, lineWhenEmpty: boolean): StudioCodeSelection | null {
  const { doc } = view.state;
  const main = view.state.selection.main;
  let from = main.from;
  let to = main.to;
  if (from === to) {
    if (!lineWhenEmpty) return null;
    const line = doc.lineAt(from);
    from = line.from;
    to = line.to;
  }
  let fromLine = doc.lineAt(from).number;
  let toLine = doc.lineAt(to).number;
  if (to > from && toLine > fromLine && doc.lineAt(from).to === from && from + 1 <= to) {
    from += 1;
    fromLine = doc.lineAt(from).number;
  }
  if (to > from && toLine > fromLine && doc.lineAt(to).from === to) toLine--;
  const length = to - from;
  const text = view.state.sliceDoc(from, Math.min(to, from + MAX_CODE_SELECTION));
  const box = view.scrollDOM.getBoundingClientRect();
  const start = view.coordsAtPos(from, 1);
  const end = view.coordsAtPos(to, -1);
  let coords: StudioCodeSelection["coords"] = null;
  if (start || end) {
    const top = Math.max(box.top, start ? start.top : box.top);
    const bottom = Math.min(box.bottom, end ? end.bottom : box.bottom);
    if (bottom >= box.top && top <= box.bottom && top <= bottom) coords = { left: (start ?? end)!.left, top, bottom };
  }
  return { fromLine, toLine, text, length, coords };
}

export function createStudioEditor(parent: HTMLElement, options: {
  path: string;
  text: string;
  readOnly: boolean;
  tabSize: number;
  wrapCode?: boolean;
  session?: StudioEditorSession;
  onChange: (text: string) => void;
  onCursor: (line: number, column: number) => void;
  onSave: () => void;
  onSearch: () => void;
  onSelection?: (selection: StudioCodeSelection | null) => void;
  // Ctrl+L / Cmd+L: cite the selection, or the cursor's line.
  onCite?: (selection: StudioCodeSelection) => void;
  onAgentLinesCleared?: () => void;
}): StudioEditor {
  const language = new Compartment();
  let alive = true;
  let replaying = false;
  let session: StudioEditorSession;
  let shown = false;
  let dismissed = false;
  const selectionKey = {};
  // Selection geometry is read in CodeMirror's measure phase, never in the middle of an update.
  const reportSelection = (view: EditorView, focusedOnly: boolean) => {
    if (!options.onSelection) return;
    // Focus is read now: by the measure, Alt+Enter may already have moved it into the toolbar.
    const show = !focusedOnly || view.hasFocus;
    view.requestMeasure({
      key: selectionKey,
      read: (v) => (show ? describeSelection(v, false) : null),
      write: (selection) => {
        if (!alive) return;
        shown = !!selection;
        options.onSelection?.(selection);
      },
    });
  };

  const record = (tr: Transaction) => {
    if (!tr.docChanged || tr.annotation(external) || replaying) return;
    const inverse = tr.changes.invert(tr.startState.doc);
    const last = session.undo.at(-1);
    const now = Date.now();
    if (last && now - session.lastAt < 600 && tr.isUserEvent("input.type")) last.changes = inverse.compose(last.changes);
    else session.undo.push({ changes: inverse, selection: tr.startState.selection });
    if (session.undo.length > 200) session.undo.shift();
    session.redo = [];
    session.lastAt = now;
  };

  const replay = (back: boolean, view: EditorView) => {
    if (view.state.readOnly) return true;
    const from = back ? session.undo : session.redo;
    const to = back ? session.redo : session.undo;
    const step = from.pop();
    if (!step) return true;
    to.push({ changes: step.changes.invert(view.state.doc), selection: view.state.selection });
    replaying = true;
    try {
      view.dispatch({ changes: step.changes, selection: step.selection, scrollIntoView: true });
    } finally {
      replaying = false;
      session.lastAt = 0;
    }
    return true;
  };

  const unit = " ".repeat(options.tabSize);
  // Each mount installs fresh callbacks. Only the document/selection/history survive in its session.
  const previous = options.session;
  session = {
    state: EditorState.create({
      doc: previous?.state.doc.toString() ?? options.text,
      selection: previous?.state.selection,
      extensions: [
        EditorState.readOnly.of(options.readOnly),
        EditorView.editable.of(!options.readOnly),
        EditorState.tabSize.of(options.tabSize),
        indentUnit.of(unit),
        ...(options.wrapCode ? [EditorView.lineWrapping] : []),
        lineNumbers(),
        highlightSpecialChars(),
        drawSelection(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        bracketMatching(),
        indentOnInput(),
        syntaxHighlighting(classHighlighter),
        language.of([]),
        agentLines,
        theme,
        EditorView.contentAttributes.of({
          "aria-label": t("Rediger {path}", { path: options.path }),
          spellcheck: "false",
          autocorrect: "off",
          autocapitalize: "off",
        }),
        // Shift+Z can arrive with either case (keyboard layout or synthetic events). Handle the
        // history shortcut before CodeMirror's character keymap can match plain Mod-z.
        Prec.highest(EditorView.domEventHandlers({
          keydown: (event, view) => {
            const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? event.metaKey : event.ctrlKey;
            if (!mod || event.altKey) return false;
            const logical = event.key.toLowerCase();
            const key = !logical || logical === "unidentified" ? event.code === "KeyZ" ? "z" : event.code === "KeyY" ? "y" : logical : logical;
            if (key === "z") {
              event.preventDefault();
              return replay(!event.shiftKey, view);
            }
            if (key === "y") {
              event.preventDefault();
              return replay(false, view);
            }
            return false;
          },
        })),
        keymap.of([
          { key: "Mod-s", run: () => (options.onSave(), true), preventDefault: true },
          { key: "Mod-f", run: () => (options.onSearch(), true), preventDefault: true },
          { key: "Mod-z", run: (v) => replay(true, v), preventDefault: true },
          { key: "Mod-y", run: (v) => replay(false, v), preventDefault: true },
          { key: "Mod-Shift-z", run: (v) => replay(false, v), preventDefault: true },
          { key: "Mod-a", run: (v) => (v.dispatch({ selection: { anchor: 0, head: v.state.doc.length } }), true) },
          { key: "Mod-l", run: (v) => { const selection = describeSelection(v, true); if (selection) options.onCite?.(selection); return true; }, preventDefault: true },
          {
            key: "Tab",
            run: (v) => {
              if (v.state.readOnly) return false;
              v.dispatch(v.state.replaceSelection(unit), { scrollIntoView: true, userEvent: "input" });
              return true;
            },
          },
          {
            key: "Shift-Tab",
            run: (v) => {
              if (v.state.readOnly) return false;
              const line = v.state.doc.lineAt(v.state.selection.main.head);
              const cut = line.text.startsWith(unit) ? unit.length : /^[ \t]+/.exec(line.text)?.[0] ? 1 : 0;
              if (cut) v.dispatch({ changes: { from: line.from, to: line.from + cut }, userEvent: "delete" });
              return true;
            },
          },
          {
            key: "Enter",
            run: (v) => {
              if (v.state.readOnly) return false;
              const head = v.state.selection.main.head;
              const line = v.state.doc.lineAt(head);
              const prefix = /^\s*/.exec(line.text)?.[0] ?? "";
              v.dispatch(v.state.replaceSelection("\n" + prefix), { scrollIntoView: true, userEvent: "input" });
              return true;
            },
          },
        ]),
        EditorView.updateListener.of((update) => {
          for (const tr of update.transactions) record(tr);
          session.state = update.state;
          if (update.docChanged) options.onChange(update.state.doc.toString());
          if (update.docChanged || update.selectionSet) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            options.onCursor(line.number, head - line.from + 1);
          }
          if (update.startState.field(agentLines).size && !update.state.field(agentLines).size) options.onAgentLinesCleared?.();
          if (update.selectionSet || update.docChanged) dismissed = false;
          // A blur alone keeps the toolbar: focus may have moved into it (Alt+Enter).
          if (!dismissed && (update.view.hasFocus ? update.selectionSet || update.docChanged || update.focusChanged || update.geometryChanged : update.selectionSet || update.docChanged)) {
            reportSelection(update.view, true);
          }
        }),
      ],
    }),
    undo: previous?.undo ?? [],
    redo: previous?.redo ?? [],
    lastAt: 0,
  };

  const view = new EditorView({ parent, state: session.state });
  const scrolled = () => { if (shown && !dismissed) reportSelection(view, false); };
  view.scrollDOM.addEventListener("scroll", scrolled, { passive: true });
  void languageFor(options.path).then((extension) => {
    if (alive) view.dispatch({ effects: language.reconfigure(extension) });
  }).catch(() => undefined);

  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  options.onCursor(line.number, head - line.from + 1);

  return {
    session,
    replace(text) {
      session.undo = [];
      session.redo = [];
      session.lastAt = 0;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        selection: { anchor: Math.min(view.state.selection.main.head, text.length) },
        annotations: external.of(true),
      });
    },
    find(text, backwards = false) {
      if (!text) return { count: 0, index: 0 };
      const source = view.state.doc.toString().toLocaleLowerCase();
      const query = text.toLocaleLowerCase();
      const matches: number[] = [];
      for (let at = source.indexOf(query); at !== -1 && matches.length < MAX_MATCHES; at = source.indexOf(query, at + Math.max(1, query.length))) {
        matches.push(at);
      }
      if (!matches.length) return { count: 0, index: 0 };
      const selection = view.state.selection.main;
      let matchIdx = -1;
      if (backwards) {
        for (let i = matches.length - 1; i >= 0; i--) {
          if (matches[i] < selection.from) { matchIdx = i; break; }
        }
        if (matchIdx < 0) matchIdx = matches.length - 1;
      } else {
        matchIdx = matches.findIndex((pos) => pos >= selection.to);
        if (matchIdx < 0) matchIdx = 0;
      }
      const start = matches[matchIdx];
      // Select and scroll without stealing focus from the search bar so repeated Enter cycles hits.
      view.dispatch({
        selection: { anchor: start, head: start + text.length },
        effects: EditorView.scrollIntoView(start, { y: "center" }),
      });
      return { count: matches.length, index: matchIdx + 1 };
    },
    selection: () => describeSelection(view, true)!,
    dismissSelection() { dismissed = true; shown = false; },
    goToLine(line, column = 1, focus = false) {
      const { doc } = view.state;
      const target = doc.line(Math.max(1, Math.min(doc.lines, Math.trunc(line) || 1)));
      const at = target.from + Math.max(0, Math.min(target.length, Math.trunc(column) - 1 || 0));
      view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
      if (focus) view.focus();
    },
    highlightAgentLines(lines) {
      view.dispatch({ effects: setAgentLines.of(lines) });
    },
    focus: () => view.focus(),
    destroy() {
      alive = false;
      view.scrollDOM.removeEventListener("scroll", scrolled);
      session.state = EditorState.create({ doc: view.state.doc, selection: view.state.selection });
      view.destroy();
    },
  };
}
