// Thinking that shows itself while it happens and steps aside when the answer starts. While the
// model thinks, the block opens on its own as a short preview of the newest lines; when the
// thinking ends it fades and folds again. A click belongs to the user: from then on the block
// stays the way they left it, open or closed, whatever the run does.
import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import { motionOff } from "./Motion";

// Thinking shorter than this never opens, so a quick thought does not flash by.
const OPEN_AFTER_MS = 350;
const FADE_MS = 180;

export interface ThinkingFoldState {
  open: () => boolean;
  preview: () => boolean; // open on its own: the short view that follows the newest lines
  leaving: () => boolean; // folding on its own: still there for a moment, fading
  toggle: () => void;
}

// live: the thinking is still going. pinnedOpen: the view asks for thinking to stay open
// (Innstillinger → Kode → visning), which counts as the user's own choice.
export function thinkingFold(live: () => boolean, pinnedOpen: boolean): ThinkingFoldState {
  const [pinned, setPinned] = createSignal<boolean | null>(pinnedOpen ? true : null);
  const [auto, setAuto] = createSignal(false);
  const [leaving, setLeaving] = createSignal(false);
  createEffect(on(live, (isLive) => {
    if (isLive) {
      const timer = setTimeout(() => setAuto(true), OPEN_AFTER_MS);
      onCleanup(() => clearTimeout(timer));
      return;
    }
    if (!auto()) return;
    setAuto(false);
    if (pinned() !== null || motionOff()) return;
    setLeaving(true);
    const timer = setTimeout(() => setLeaving(false), FADE_MS);
    onCleanup(() => {
      clearTimeout(timer);
      setLeaving(false);
    });
  }));
  const open = () => pinned() ?? auto();
  return {
    open,
    preview: () => pinned() === null && auto(),
    leaving: () => pinned() === null && leaving(),
    toggle: () => {
      setPinned(!open());
      setLeaving(false);
    },
  };
}

// The text under the fold. As a preview it is a few lines high and holds on to its last line, so
// the newest thought is the one in view; pinned open, it is the whole text.
export function ThinkingBody(props: { fold: ThinkingFoldState; text: () => string; class?: string }) {
  return (
    <Show when={props.fold.open() || props.fold.leaving()}>
      <div
        class={`thinking-text ${props.class ?? ""}`}
        classList={{ "thinking-live": props.fold.preview() || props.fold.leaving(), "thinking-leaving": props.fold.leaving() }}
        data-testid="thinking-text"
      >
        <div class="thinking-live-text">{props.text()}</div>
      </div>
    </Show>
  );
}
