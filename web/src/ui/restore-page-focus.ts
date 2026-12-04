// Where the focus goes when Bruk or Oppsett closes: back to the control that opened the page. In a
// narrow window the sidebar closes after the pick and takes that control with it, so the focus goes
// to the message field of the thread the page covered instead of being dropped on the document.
export function restorePageFocus(opener: HTMLElement | null): void {
  // A page that loads after the sidebar has closed finds the focus on the document itself.
  if (opener && opener !== document.body && opener.isConnected && opener.checkVisibility()) {
    opener.focus({ preventScroll: true });
    return;
  }
  document.querySelector<HTMLElement>(".main-panes :is(.pane-inner.focused, .solo .pane-inner) textarea")?.focus({ preventScroll: true });
}
