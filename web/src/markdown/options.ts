// Switches the markdown renderer reads. state/look.ts sets them from Innstillinger, so the renderer
// never has to know about the app's state (and the worker never imports it).
import { createSignal, untrack } from "solid-js";

const [math, setMath] = createSignal(true);

// Innstillinger → Utseende → Vis matematikk (LaTeX). Off: a formula stays as the text it was
// written as. The switch is a signal, so finished answers that hold math draw themselves again.
export function setMathRendering(on: boolean): void {
  setMath(on);
}

// Read while rendering, without subscribing whatever effect the rendering happens in.
export function mathRendering(): boolean {
  return untrack(math);
}

// For the one place that should follow the switch: a finished answer (ui/rows.tsx).
export const mathSwitch = math;

// Text that might hold a formula, so only those answers are drawn again when the switch changes.
export function mayHoldMath(text: string): boolean {
  return /\$|\\\(|\\\[/.test(text);
}
