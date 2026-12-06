// The edge between two columns as a keyboard control (role="separator"), like the terminal field's
// edge and the pane dividers: the arrows move it 16 px (Shift: 64 px), Home and End go to the
// smallest and largest width, and Enter gives the standard width back. `grow` is the arrow that
// makes the column wider: ArrowRight for the sidebar on the left, ArrowLeft for a panel on the right.
export interface ResizeKeyOptions {
  value: number;
  min: number;
  max: number;
  reset: number;
  grow: "ArrowLeft" | "ArrowRight";
  set: (width: number) => void;
}

export function resizeKeys(event: KeyboardEvent, options: ResizeKeyOptions): void {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const step = event.shiftKey ? 64 : 16;
  const shrink = options.grow === "ArrowRight" ? "ArrowLeft" : "ArrowRight";
  let next: number;
  if (event.key === options.grow) next = options.value + step;
  else if (event.key === shrink) next = options.value - step;
  else if (event.key === "Home") next = options.min;
  else if (event.key === "End") next = options.max;
  else if (event.key === "Enter") next = options.reset;
  else return;
  event.preventDefault();
  options.set(Math.round(Math.min(Math.max(next, options.min), Math.max(options.min, options.max))));
}
