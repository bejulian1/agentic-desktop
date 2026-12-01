// Clicks on the file and thread chips in an answer (markdown/render.ts builds them). One delegated
// listener per conversation, like the copy and run buttons. In Kode, a file in the project opens
// in Filer beside the conversation, on its line (`src/app.ts:42`), so the answer stays in view;
// Ctrl+click opens it in the mini editor instead, to change it. In a chat in a project it opens
// in the mini editor, on Denne datamaskinen read-only in Filer; a thread chip opens the thread.
import { t } from "../lib/i18n";
import { app, currentProject, toast } from "../state/app";
import { requestFile, requestLocalFile } from "../state/nav";
import { showPanel } from "../state/panel";
import { projectRelative } from "../markdown/link-targets";
import { openMiniEditor, preloadMiniEditor } from "./MiniEditorHooks";

const FILE_CHIP = ".md-file-chip[data-file-path]";
const THREAD_CHIP = ".md-thread-chip[data-thread-id]";

export interface LinkContext {
  threadId: () => string;
  openThread: (id: string) => void;
}

// Filer shows the project that is open, so a Kode thread of that project jumps there. A pane of
// another project (the grid) has no Filer of its own and keeps the mini editor.
function opensInFiles(context: LinkContext): boolean {
  const thread = app.threads[context.threadId()];
  return thread?.mode === "code" && !!thread.projectId && currentProject()?.id === thread.projectId;
}

function openFileChip(chip: HTMLElement, context: LinkContext, editor = false): void {
  const path = chip.dataset.filePath ?? "";
  const line = Number(chip.dataset.fileLine) || undefined;
  const thread = app.threads[context.threadId()];
  const project = thread?.projectId ? app.projects[thread.projectId] : undefined;
  if (project) {
    const relative = projectRelative(path, project.path);
    if (relative === null) {
      toast(t("{path} ligger utenfor prosjektmappen, så den åpnes ikke her.", { path }), "info");
      return;
    }
    if (!editor && opensInFiles(context)) {
      showPanel("files");
      requestFile(project.id, relative, line);
      return;
    }
    openMiniEditor({ kind: "file", projectId: project.id, path: relative, line, threadId: thread!.id, source: chip.closest(".row") ?? chip });
    return;
  }
  if (thread?.mode === "code" && path.startsWith("/")) {
    requestLocalFile(path);
    showPanel("files");
    return;
  }
  toast(thread?.mode === "code"
    ? t("Uten prosjekt kan bare filer med full sti åpnes.")
    : t("Filer åpnes fra Kode eller en chat i et prosjekt."), "info");
}

function openThreadChip(chip: HTMLElement, context: LinkContext): void {
  const id = chip.dataset.threadId ?? "";
  if (!app.threads[id]) {
    toast(t("Fant ikke tråden. Den kan være slettet."), "info");
    return;
  }
  context.openThread(id);
}

// True when the event was on a chip and is handled. editor: Ctrl was held, for the mini editor.
function activate(target: EventTarget | null, context: LinkContext, editor = false): boolean {
  const element = target instanceof Element ? target : null;
  const thread = element?.closest<HTMLElement>(THREAD_CHIP);
  if (thread) {
    openThreadChip(thread, context);
    return true;
  }
  const file = element?.closest<HTMLElement>(FILE_CHIP);
  if (file) {
    openFileChip(file, context, editor);
    return true;
  }
  return false;
}

export function attachRichLinks(scroller: HTMLElement, context: LinkContext): () => void {
  const onClick = (event: MouseEvent) => {
    // Shift+click selects messages (Conversation.tsx), so only a plain or a Ctrl click opens.
    if (event.button !== 0 || event.defaultPrevented || event.shiftKey || event.altKey) return;
    const editor = event.ctrlKey || event.metaKey;
    if (editor && !(event.target as Element | null)?.closest?.(FILE_CHIP)) return;
    // Selecting the name with the mouse is not a click on it.
    const selection = getSelection();
    if (selection && !selection.isCollapsed && (event.target as Element | null)?.closest?.("code.md-file-chip")) return;
    if (activate(event.target, context, editor)) event.preventDefault();
  };
  // `code` chips are not buttons, so Enter and Space are handled here; the link chips are buttons.
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target as HTMLElement;
    if (!target.matches?.(`code${FILE_CHIP}`)) return;
    event.preventDefault();
    activate(target, context, event.ctrlKey || event.metaKey);
  };
  // The tooltip says where the click leads here, which the renderer cannot know.
  const hint = (chip: HTMLElement) => {
    if (!chip.matches("code") || !opensInFiles(context)) return;
    const where = chip.dataset.fileLine ? `${chip.dataset.filePath}:${chip.dataset.fileLine}` : (chip.dataset.filePath ?? "");
    chip.title = t("Åpne {path} i Filer. Ctrl+klikk åpner mini-editoren.", { path: where });
  };
  const onHover = (event: PointerEvent) => {
    const chip = (event.target as Element | null)?.closest?.<HTMLElement>(FILE_CHIP);
    if (!chip) return;
    hint(chip);
    preloadMiniEditor();
  };
  scroller.addEventListener("click", onClick);
  scroller.addEventListener("keydown", onKey);
  scroller.addEventListener("pointerover", onHover, { passive: true });
  return () => {
    scroller.removeEventListener("click", onClick);
    scroller.removeEventListener("keydown", onKey);
    scroller.removeEventListener("pointerover", onHover);
  };
}
