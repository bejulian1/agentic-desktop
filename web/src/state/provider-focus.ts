import { setSettingsOpen } from "./app";

// Opens Innstillinger at «Modeller og leverandører» and, when a provider is named, moves the focus
// to its card so the key or address can be fixed at once. The page mounts lazily, so the card is
// looked for over a few frames.
export function openProviderSettings(providerId?: string | null): void {
  setSettingsOpen("providers");
  if (!providerId) return;
  const deadline = performance.now() + 3000;
  const look = () => {
    const card = document.getElementById(`provider-card-${providerId}`);
    if (card?.checkVisibility()) {
      // After the page has put the focus where it wants on open.
      setTimeout(() => {
        card.scrollIntoView({ block: "center" });
        card.focus({ preventScroll: true });
      }, 60);
      return;
    }
    if (performance.now() < deadline) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
