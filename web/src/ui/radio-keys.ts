// A radio group of buttons, as the ARIA pattern has it: one Tab stop (the checked radio, or the
// first when none is), and the arrow keys move the choice and the focus together. Home and End go
// to the ends. Put radioKeys on the group's onKeyDown; it reads the radio from the event target,
// so it never touches an event's currentTarget after the handler has returned.
const NEXT = new Set(["ArrowRight", "ArrowDown"]);
const PREVIOUS = new Set(["ArrowLeft", "ArrowUp"]);

export function radiosOf(group: Element): HTMLElement[] {
  return [...group.querySelectorAll<HTMLElement>('[role="radio"]')]
    .filter((radio) => radio.closest('[role="radiogroup"]') === group && !radio.matches(":disabled, [aria-disabled='true']"));
}

export function radioKeys(event: KeyboardEvent, options: { select?: boolean; wrap?: boolean } = {}): void {
  if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
  if (!NEXT.has(event.key) && !PREVIOUS.has(event.key) && event.key !== "Home" && event.key !== "End") return;
  const radio = (event.target as HTMLElement | null)?.closest<HTMLElement>('[role="radio"]');
  const group = radio?.closest('[role="radiogroup"]');
  if (!radio || !group) return;
  const radios = radiosOf(group);
  const index = radios.indexOf(radio);
  if (index < 0 || !radios.length) return;
  const last = radios.length - 1;
  const wrap = options.wrap ?? true;
  const next = event.key === "Home" ? 0 : event.key === "End" ? last
    : NEXT.has(event.key) ? (index === last ? (wrap ? 0 : last) : index + 1)
      : (index === 0 ? (wrap ? last : 0) : index - 1);
  event.preventDefault();
  event.stopPropagation();
  const target = radios[next];
  target.focus();
  if (options.select !== false && target !== radio) target.click();
}

// The tabindex of one radio: 0 for the checked one, or for the first when none is checked.
export function radioTabIndex(checked: boolean, first: boolean, anyChecked: boolean): 0 | -1 {
  return checked || (first && !anyChecked) ? 0 : -1;
}
