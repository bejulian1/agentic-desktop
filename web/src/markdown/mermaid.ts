// v1.6: ```mermaid blocks as diagrams. The block is first an ordinary code block (with Kopier and
// Åpne), so a block that is still streaming, a diagram with a syntax error and a browser where
// Mermaid fails all show the code. Once the block is finished, Mermaid (a large library) loads on
// demand, draws it with the theme's own colours, and a «Diagram | Kode» switch in the block's head
// goes between the two.
//
// Agent output is untrusted: Mermaid runs with securityLevel "strict" and without HTML labels, and
// the SVG it returns is parsed as SVG (never as HTML) and cleaned once more before it is shown.
import { t } from "../lib/i18n";

type Mermaid = typeof import("mermaid").default;

const MAX_SOURCE = 50_000;
const SVG_NS = "http://www.w3.org/2000/svg";
let loading: Promise<Mermaid> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let configured = "";
let counter = 0;
let watching = false;

function load(): Promise<Mermaid> {
  loading ??= import("mermaid").then((module) => module.default);
  return loading;
}

// A theme token as an opaque #rrggbb colour, whatever form the stylesheet gave it in (hex, rgb(),
// color-mix()): the browser resolves it on a probe, and a one-pixel canvas reads it back.
function tokenColors(tokens: readonly string[]): Record<string, string> {
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.appendChild(probe);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const out: Record<string, string> = {};
  for (const token of tokens) {
    probe.style.color = `var(${token})`;
    const resolved = getComputedStyle(probe).color;
    if (!context) {
      out[token] = resolved;
      continue;
    }
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = out["--bg"] ?? "#ffffff";
    context.fillRect(0, 0, 1, 1);
    context.fillStyle = resolved;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    out[token] = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  }
  probe.remove();
  return out;
}

// Mermaid's "base" theme, filled in from the app's tokens: text on the same surfaces the rest of
// the app uses, so the contrast checks for the themes hold for the diagrams too.
function themeConfig() {
  const c = tokenColors(["--bg", "--bg-panel", "--surface", "--surface-2", "--surface-3", "--text", "--text-2", "--text-3", "--border", "--border-strong", "--accent", "--accent-soft"]);
  const dark = document.documentElement.dataset.theme === "dark";
  const font = getComputedStyle(document.body).fontFamily || "sans-serif";
  const themeVariables = {
    darkMode: dark,
    fontFamily: font,
    fontSize: "13px",
    background: c["--bg"],
    primaryColor: c["--surface-2"],
    primaryTextColor: c["--text"],
    primaryBorderColor: c["--border-strong"],
    secondaryColor: c["--surface-3"],
    secondaryTextColor: c["--text"],
    secondaryBorderColor: c["--border-strong"],
    tertiaryColor: c["--surface"],
    tertiaryTextColor: c["--text"],
    tertiaryBorderColor: c["--border"],
    mainBkg: c["--surface-2"],
    nodeBorder: c["--border-strong"],
    nodeTextColor: c["--text"],
    textColor: c["--text"],
    titleColor: c["--text"],
    lineColor: c["--text-3"],
    clusterBkg: c["--surface"],
    clusterBorder: c["--border-strong"],
    edgeLabelBackground: c["--surface"],
    labelBackground: c["--surface"],
    noteBkgColor: c["--surface-3"],
    noteTextColor: c["--text"],
    noteBorderColor: c["--border-strong"],
    actorBkg: c["--surface-2"],
    actorBorder: c["--border-strong"],
    actorTextColor: c["--text"],
    actorLineColor: c["--text-3"],
    signalColor: c["--text-2"],
    signalTextColor: c["--text"],
    labelBoxBkgColor: c["--surface-2"],
    labelBoxBorderColor: c["--border-strong"],
    labelTextColor: c["--text"],
    loopTextColor: c["--text"],
    activationBkgColor: c["--surface-3"],
    activationBorderColor: c["--border-strong"],
    sequenceNumberColor: c["--surface"],
    pie1: c["--accent"],
    pieTitleTextColor: c["--text"],
    pieSectionTextColor: c["--text"],
    pieLegendTextColor: c["--text"],
    pieStrokeColor: c["--surface"],
    classText: c["--text"],
    stateLabelColor: c["--text"],
    altBackground: c["--surface"],
    gridColor: c["--border"],
    todayLineColor: c["--accent"],
    taskTextColor: c["--text"],
    taskTextOutsideColor: c["--text"],
    sectionBkgColor: c["--surface"],
    altSectionBkgColor: c["--surface-2"],
    taskBkgColor: c["--surface-3"],
    taskBorderColor: c["--border-strong"],
    doneTaskBkgColor: c["--surface-2"],
    activeTaskBkgColor: c["--accent-soft"],
    activeTaskBorderColor: c["--accent"],
  };
  return { key: JSON.stringify(themeVariables), themeVariables };
}

// What Mermaid returns, parsed as SVG and cleaned: no scripts, no HTML islands, no event
// handlers, no links out, no styles that load anything. null when it is not a clean SVG.
export function cleanSvg(markup: string): SVGSVGElement | null {
  const parsed = new DOMParser().parseFromString(markup, "image/svg+xml");
  const svg = parsed.documentElement;
  if (svg.namespaceURI !== SVG_NS || svg.localName !== "svg" || parsed.getElementsByTagName("parsererror").length) return null;
  for (const node of [...svg.querySelectorAll("script, foreignObject, iframe, object, embed, image, use, a, animate, set, animateMotion, animateTransform")]) {
    node.remove();
  }
  for (const node of [svg, ...svg.querySelectorAll("*")]) {
    for (const attr of [...node.attributes]) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim().toLowerCase();
      if (name.startsWith("on") || ((name === "href" || name.endsWith(":href")) && !value.startsWith("#"))) node.removeAttribute(attr.name);
      else if (/url\(\s*['"]?(?!#)/.test(value) || value.includes("javascript:")) node.removeAttribute(attr.name);
    }
  }
  for (const style of svg.querySelectorAll("style")) {
    if (/@import|url\(\s*['"]?(?!#)/i.test(style.textContent ?? "")) style.remove();
  }
  return document.importNode(svg, true) as unknown as SVGSVGElement;
}

// One diagram at a time: Mermaid's renderer keeps global state.
function serial<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

async function draw(root: HTMLElement, source: string): Promise<void> {
  const target = root.querySelector<HTMLElement>(".md-mermaid-diagram");
  if (!target) return;
  if (source.length > MAX_SOURCE) throw new Error("too long");
  const mermaid = await load();
  await serial(async () => {
    const theme = themeConfig();
    if (theme.key !== configured) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: "base",
        themeVariables: theme.themeVariables,
        fontFamily: theme.themeVariables.fontFamily,
        htmlLabels: false,
        flowchart: { htmlLabels: false, useMaxWidth: true },
        maxTextSize: MAX_SOURCE,
        suppressErrorRendering: true,
      });
      configured = theme.key;
    }
    if (!(await mermaid.parse(source, { suppressErrors: true }))) throw new Error("syntax");
    const { svg } = await mermaid.render(`md-mermaid-${++counter}`, source);
    const clean = cleanSvg(svg);
    if (!clean) throw new Error("svg");
    clean.setAttribute("focusable", "false");
    clean.setAttribute("aria-hidden", "true");
    target.replaceChildren(clean);
  });
}

function setView(root: HTMLElement, view: "diagram" | "code"): void {
  root.dataset.view = view;
  for (const button of root.querySelectorAll<HTMLButtonElement>(".md-mermaid-switch button")) {
    button.setAttribute("aria-pressed", String(button.dataset.view === view));
  }
}

async function renderInto(root: HTMLElement): Promise<void> {
  const source = root.querySelector("pre code")?.textContent ?? "";
  root.dataset.state = "loading";
  try {
    await draw(root, source);
    root.dataset.state = "ready";
  } catch {
    root.dataset.state = "error";
    root.querySelector<HTMLElement>(".md-mermaid-diagram")?.replaceChildren();
    setView(root, "code");
  }
  watchTheme();
}

// A new theme, palette or accent draws the diagrams on the page again with its colours.
function watchTheme(): void {
  if (watching) return;
  watching = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      for (const root of document.querySelectorAll<HTMLElement>('.md-mermaid[data-state="ready"]')) void renderInto(root);
    }, 120);
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-palette", "data-accent", "data-ui-contrast"] });
}

// Turns a finished code block (createCodeBlock) for a mermaid fence into a diagram with a
// «Diagram | Kode» switch. The code stays in the block, for Kode, Kopier and Åpne.
export function enhanceMermaid(root: HTMLElement): void {
  if (root.classList.contains("md-mermaid")) return;
  root.classList.add("md-mermaid");
  const diagram = document.createElement("div");
  diagram.className = "md-mermaid-diagram";
  diagram.setAttribute("role", "img");
  diagram.setAttribute("aria-label", t("Mermaid-diagram"));
  const status = document.createElement("span");
  status.className = "md-mermaid-status";
  status.setAttribute("role", "status");
  const loadingText = document.createElement("span");
  loadingText.className = "md-mermaid-loading";
  loadingText.textContent = t("Tegner diagram …");
  const failed = document.createElement("span");
  failed.className = "md-mermaid-failed";
  failed.textContent = t("Diagrammet kunne ikke tegnes. Koden vises i stedet.");
  status.append(loadingText, failed);
  const group = document.createElement("span");
  group.className = "md-mermaid-switch";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", t("Vis som"));
  for (const [view, label] of [["diagram", t("Diagram")], ["code", t("Kode")]] as const) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.view = view;
    button.textContent = label;
    button.addEventListener("click", () => {
      if (root.dataset.state === "error" && view === "diagram") return;
      setView(root, view);
    });
    group.appendChild(button);
  }
  const head = root.querySelector(".md-code-head");
  head?.querySelector(".md-lang")?.after(status);
  head?.querySelector(".md-code-actions")?.prepend(group);
  root.querySelector("pre")?.before(diagram);
  setView(root, "diagram");
  void renderInto(root);
}
