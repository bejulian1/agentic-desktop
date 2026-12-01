import type { Settings } from "../../../shared/protocol";

type Level = NonNullable<Settings["soundChime"]>;
let audio: AudioContext | undefined;

export function prepareSound(): void {
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume().catch(() => {});
  } catch { /* Audio may be unavailable in a browser or a headless window. */ }
}

export function playChime(kind: "done" | "waiting", level: Level): void {
  if (level === "off") return;
  try {
    const context = audio ??= new AudioContext();
    const play = () => {
      const waiting = kind === "waiting";
      const duration = waiting ? 0.095 : 0.21;
      for (const [i, frequency] of (waiting ? [587, 587] : [523, 659]).entries()) {
        const at = context.currentTime + 0.012 + i * (waiting ? 0.14 : 0.11);
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(level === "clear" ? 0.085 : 0.032, at + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
        oscillator.connect(gain).connect(context.destination);
        oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
        oscillator.start(at);
        oscillator.stop(at + duration);
      }
    };
    if (context.state === "running") play();
    else {
      const requested = performance.now();
      void context.resume().then(() => { if (performance.now() - requested < 500) play(); }).catch(() => {});
    }
  } catch { /* A blocked device must never interrupt a run or the settings page. */ }
}
