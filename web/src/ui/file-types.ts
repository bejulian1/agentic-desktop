// v1.6: file-type icons, drawn here and bundled with the app (no icon font, nothing fetched). A
// small glyph per kind of file in a Catppuccin/Material spirit, in one 16 × 16 grid with the app's
// 1.5 px stroke. Used by FileTypeIcon.tsx (the file tree and Diff) and by code blocks in answers
// (markdown/render.ts), so the data is plain: no JSX and no DOM, and the unit test can read it.
//
// The colour is a pair, for light and dark themes, and the stylesheet mixes it with the theme's own
// text colour (styles/markdown-extras.css), so the glyph keeps 3:1 against every theme's surfaces
// (WCAG 1.4.11). web/test/file-type-icons-enhet.test.ts checks every pair on all 34 themes.

export type FileKind =
  | "ts" | "js" | "react" | "json" | "md" | "css" | "html" | "svg" | "py" | "rs" | "go" | "sh" | "sql" | "yml" | "docker" | "file";

export interface GlyphPart {
  tag: "path" | "rect" | "circle" | "ellipse" | "text";
  attrs: Record<string, string>;
  text?: string;
}

export interface FileGlyph {
  label: string; // what the kind is called, for a tooltip
  light: string; // the colour on light themes
  dark: string; // the colour on dark themes
  parts: GlyphPart[];
}

const rect = (x: number, y: number, w: number, h: number, rx = 2.5): GlyphPart => ({ tag: "rect", attrs: { x: String(x), y: String(y), width: String(w), height: String(h), rx: String(rx) } });
const path = (d: string, extra: Record<string, string> = {}): GlyphPart => ({ tag: "path", attrs: { d, ...extra } });
// Two or three letters in a rounded square, the way the language's own mark looks.
const letters = (text: string): GlyphPart[] => [
  rect(1.75, 1.75, 12.5, 12.5, 3),
  { tag: "text", attrs: { x: "8", y: "11.1", "text-anchor": "middle", "font-size": text.length > 2 ? "5.6" : "6.6", "font-weight": "700", fill: "currentColor", stroke: "none", "font-family": "ui-sans-serif, system-ui, sans-serif", "letter-spacing": "-0.2" }, text },
];

export const FILE_GLYPHS: Record<FileKind, FileGlyph> = {
  ts: { label: "TypeScript", light: "#2563eb", dark: "#89b4fa", parts: letters("TS") },
  js: { label: "JavaScript", light: "#a16207", dark: "#f9e2af", parts: letters("JS") },
  react: {
    label: "React", light: "#0e7490", dark: "#89dceb",
    parts: [
      { tag: "ellipse", attrs: { cx: "8", cy: "8", rx: "6.25", ry: "2.5" } },
      { tag: "ellipse", attrs: { cx: "8", cy: "8", rx: "6.25", ry: "2.5", transform: "rotate(60 8 8)" } },
      { tag: "ellipse", attrs: { cx: "8", cy: "8", rx: "6.25", ry: "2.5", transform: "rotate(120 8 8)" } },
      { tag: "circle", attrs: { cx: "8", cy: "8", r: "1.1", fill: "currentColor", stroke: "none" } },
    ],
  },
  json: { label: "JSON", light: "#b45309", dark: "#fab387", parts: [path("M5.5 2.5c-1.5 0-2 .7-2 2v1.6c0 .9-.4 1.4-1.25 1.9.85.5 1.25 1 1.25 1.9v1.6c0 1.3.5 2 2 2M10.5 2.5c1.5 0 2 .7 2 2v1.6c0 .9.4 1.4 1.25 1.9-.85.5-1.25 1-1.25 1.9v1.6c0 1.3-.5 2-2 2"), { tag: "circle", attrs: { cx: "8", cy: "8", r: ".9", fill: "currentColor", stroke: "none" } }] },
  md: { label: "Markdown", light: "#4f46e5", dark: "#b4befe", parts: [rect(1.25, 3.25, 13.5, 9.5, 2), path("M3.75 10.25v-4.5l2 2.25 2-2.25v4.5M11 5.75v4.25M9.25 8.5 11 10.25l1.75-1.75")] },
  css: { label: "CSS", light: "#7e22ce", dark: "#cba6f7", parts: [path("M6.25 2.5 4.75 13.5M11.25 2.5l-1.5 11M2.75 6h11M2.25 10h11")] },
  html: { label: "HTML", light: "#c2410c", dark: "#fab387", parts: [path("M5 4.5 1.75 8 5 11.5M11 4.5 14.25 8 11 11.5M9.25 3.25l-2.5 9.5")] },
  svg: { label: "SVG", light: "#b45309", dark: "#f9e2af", parts: [path("M2.75 12.5c1.5-6 4.5-9 10.5-9.75"), rect(1.5, 11, 3, 3, .75), rect(11.5, 1.5, 3, 3, .75), path("M6 4.25h4.5", { "stroke-dasharray": "1 1.6" })] },
  py: { label: "Python", light: "#1d4ed8", dark: "#89b4fa", parts: [path("M8 2.25H6.25c-1.5 0-2 .75-2 2v1.5h3.9M4.25 5.75h-.5c-1.5 0-2 1-2 2.5s.5 2.5 2 2.5h1v-1.75c0-1 .75-1.75 1.75-1.75h3c1 0 1.75-.75 1.75-1.75V4.25c0-1.25-.75-2-2-2H8"), path("M8 13.75h1.75c1.5 0 2-.75 2-2v-1.5H7.85M11.75 10.25h.5c1.5 0 2-1 2-2.5s-.5-2.5-2-2.5h-1"), { tag: "circle", attrs: { cx: "6.4", cy: "3.9", r: ".7", fill: "currentColor", stroke: "none" } }, { tag: "circle", attrs: { cx: "9.6", cy: "12.1", r: ".7", fill: "currentColor", stroke: "none" } }] },
  rs: { label: "Rust", light: "#9a3412", dark: "#fab387", parts: [{ tag: "circle", attrs: { cx: "8", cy: "8", r: "4.75" } }, path("M8 1.5v1.75M8 12.75v1.75M1.5 8h1.75M12.75 8h1.75M3.4 3.4l1.25 1.25M11.35 11.35l1.25 1.25M3.4 12.6l1.25-1.25M11.35 4.65l1.25-1.25"), path("M6.25 10.25v-4.5h2.25a1.25 1.25 0 0 1 0 2.5H6.25M8.5 8.25l1.5 2")] },
  go: { label: "Go", light: "#0e7490", dark: "#89dceb", parts: letters("GO") },
  sh: { label: "Shell", light: "#15803d", dark: "#a6e3a1", parts: [rect(1.75, 2.75, 12.5, 10.5, 2), path("m4.5 6.25 2 1.75-2 1.75M8.25 10.25h3.25")] },
  sql: { label: "SQL", light: "#0f766e", dark: "#94e2d5", parts: [{ tag: "ellipse", attrs: { cx: "8", cy: "4", rx: "5", ry: "1.75" } }, path("M3 4v8c0 1 2.25 1.75 5 1.75s5-.75 5-1.75V4M3 8c0 1 2.25 1.75 5 1.75S13 9 13 8")] },
  yml: { label: "YAML", light: "#be123c", dark: "#f38ba8", parts: [path("M2.5 3.5h5M4.5 6.5h7M4.5 9.5h5M2.5 12.5h8"), { tag: "circle", attrs: { cx: "2.6", cy: "6.5", r: ".75", fill: "currentColor", stroke: "none" } }, { tag: "circle", attrs: { cx: "2.6", cy: "9.5", r: ".75", fill: "currentColor", stroke: "none" } }] },
  docker: { label: "Dockerfile", light: "#1d4ed8", dark: "#74c7ec", parts: [path("M1.75 8.5h11.5c.6-1.2 1.4-1.6 1.75-1.6M1.75 8.5c0 3 2.3 5 5.75 5 3.4 0 5.4-2 5.75-5"), rect(3, 5.75, 2.25, 2.25, .4), rect(5.75, 5.75, 2.25, 2.25, .4), rect(8.5, 5.75, 2.25, 2.25, .4), rect(5.75, 3, 2.25, 2.25, .4)] },
  file: { label: "", light: "#52525b", dark: "#a1a1aa", parts: [path("M4 2.5h5l3 3v8H4z"), path("M9 2.5v3h3")] },
};

const BY_EXT: Record<string, FileKind> = {
  ts: "ts", mts: "ts", cts: "ts",
  js: "js", mjs: "js", cjs: "js",
  tsx: "react", jsx: "react",
  json: "json", jsonc: "json", json5: "json",
  md: "md", mdx: "md", markdown: "md",
  css: "css", scss: "css", sass: "css", less: "css",
  html: "html", htm: "html", xml: "html", vue: "html", svelte: "html",
  svg: "svg",
  py: "py", pyi: "py",
  rs: "rs",
  go: "go",
  sh: "sh", bash: "sh", zsh: "sh", fish: "sh",
  sql: "sql",
  yml: "yml", yaml: "yml",
  dockerfile: "docker",
};

// The language names a code fence uses, beside the extensions.
const BY_LANG: Record<string, FileKind> = {
  typescript: "ts", javascript: "js", python: "py", rust: "rs", golang: "go", shell: "sh", console: "sh",
  shellsession: "sh", terminal: "sh", docker: "docker", markup: "html",
};

// The kind of a file by its name: Dockerfile and friends by name, the rest by extension.
export function fileKindOf(name: string): FileKind {
  const base = name.slice(name.replace(/[/\\]+$/, "").search(/[^/\\]*$/)).toLowerCase();
  if (base === "dockerfile" || base.startsWith("dockerfile.") || base.endsWith(".dockerfile") || base === "containerfile") return "docker";
  const dot = base.lastIndexOf(".");
  return dot > 0 || (dot === 0 && base.length > 1) ? BY_EXT[base.slice(dot + 1)] ?? "file" : "file";
}

// The kind of a fenced code block by its language, or null for a language without an icon.
export function langKind(lang: string): FileKind | null {
  const key = lang.trim().toLowerCase();
  if (!key) return null;
  return BY_EXT[key] ?? BY_LANG[key] ?? null;
}

// The share of the type colour in the glyph's colour; the rest is the theme's --text.
export const FILE_ICON_SHARE = 0.72;

// For code blocks (built as DOM in markdown/render.ts): the same glyph as an SVG element.
const SVG_NS = "http://www.w3.org/2000/svg";
export function fileTypeSvg(kind: FileKind, size = 14): SVGSVGElement {
  const glyph = FILE_GLYPHS[kind];
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [name, value] of Object.entries({ class: "icon file-type-icon", viewBox: "0 0 16 16", width: String(size), height: String(size), fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", focusable: "false", "data-file-kind": kind })) svg.setAttribute(name, value);
  svg.style.setProperty("--ft-light", glyph.light);
  svg.style.setProperty("--ft-dark", glyph.dark);
  for (const part of glyph.parts) {
    const node = document.createElementNS(SVG_NS, part.tag);
    for (const [name, value] of Object.entries(part.attrs)) node.setAttribute(name, value);
    if (part.text) node.textContent = part.text;
    svg.appendChild(node);
  }
  return svg;
}
