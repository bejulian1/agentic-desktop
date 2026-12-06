// Kode Studio's project-wide text search (Ctrl+Shift+F). A literal, case-insensitive search across
// the project folder, with the same exclusions as the agent's search tool: never .env*, .git,
// node_modules, keys and logins, binary files, or anything a symlink would reach outside the
// project. ripgrep does the work when it is installed; a bounded walk in Node takes over otherwise.
import { spawn } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import ignore, { type Ignore } from "ignore";
import type { ProjectSearchMatch, ProjectSearchResult } from "../../shared/protocol.ts";
import { helperEnv } from "./env.ts";
import { HttpError } from "./errors.ts";
import { looksBinary } from "./files.ts";
import { guardPath, isProtectedPath, SENSITIVE_HOME_PATHS } from "./paths.ts";

export const SEARCH_MIN_QUERY = 2;
export const SEARCH_MAX_QUERY = 200;
export const SEARCH_MAX_MATCHES = 200;
export const SEARCH_MAX_FILES = 60;
export const SEARCH_MAX_PER_FILE = 50;
export const SEARCH_MAX_FILE_BYTES = 1024 * 1024;
export const SEARCH_TIMEOUT_MS = 5000;
const PREVIEW_CHARS = 200;
const FALLBACK_MAX_FILES = 20_000;
const SKIPPED_DIRS = new Set([".git", "node_modules", ".cache"]);
const RG_GLOBS = [
  "--glob", "!.git", "--glob", "!node_modules", "--glob", "!.env*", "--glob", "!.cache", "--glob", "!.local/share/Trash",
  ...SENSITIVE_HOME_PATHS.flatMap((entry) => ["--glob", `!${entry}`]),
];

export interface ProjectSearchOptions {
  dataDir: string;
  env?: Record<string, string>;
  // The ripgrep binary. Tests name one that does not exist to exercise the Node fallback.
  ripgrep?: string;
  timeoutMs?: number;
}

// A query is literal text: 2 to 200 characters on one line.
export function checkSearchQuery(raw: unknown): string {
  if (typeof raw !== "string" || raw.includes("\0") || /[\r\n]/.test(raw)) throw new HttpError(400, "Skriv søket på én linje.");
  // The messages are fixed text, so the web can translate them; they match the limits above.
  if (raw.trim().length < SEARCH_MIN_QUERY) throw new HttpError(400, "Skriv minst 2 tegn for å søke.");
  if (raw.length > SEARCH_MAX_QUERY) throw new HttpError(400, "Søket kan ha høyst 200 tegn.");
  return raw;
}

// Paths the search never shows, whatever ripgrep or .gitignore say.
export function excludedFromSearch(rel: string): boolean {
  const parts = rel.split(/[\\/]/);
  return parts.some((part) => SKIPPED_DIRS.has(part) || part.startsWith(".env")) || isProtectedPath(rel.split("/").join(path.sep));
}

function clipPreview(line: string, index: number): string {
  const text = line.replace(/\r?\n$/, "");
  if (text.length <= PREVIEW_CHARS) return text.trim();
  const start = Math.max(0, Math.min(index - 60, text.length - PREVIEW_CHARS));
  const end = start + PREVIEW_CHARS;
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

class Collector {
  readonly matches: ProjectSearchMatch[] = [];
  truncated = false;
  done = false;
  private readonly verdicts = new Map<string, boolean>();
  private readonly perFile = new Map<string, number>();

  private readonly root: string;
  private readonly dataDir: string;

  constructor(root: string, dataDir: string) {
    this.root = root;
    this.dataDir = dataDir;
  }

  // Each file is checked once: inside the project (after symlinks), not excluded, a plain file.
  private allowed(rel: string): boolean {
    let verdict = this.verdicts.get(rel);
    if (verdict === undefined) {
      verdict = false;
      if (rel && !path.isAbsolute(rel) && !excludedFromSearch(rel)) {
        try {
          const { abs } = guardPath(this.root, rel, this.dataDir);
          verdict = path.relative(this.root, abs).split(path.sep).join("/") === rel && statSync(abs).isFile();
        } catch {
          verdict = false;
        }
      }
      this.verdicts.set(rel, verdict);
    }
    return verdict;
  }

  // false once the result is full; the caller stops searching then.
  add(rel: string, line: number, lineText: string, index: number): boolean {
    if (this.done) return false;
    if (!this.allowed(rel)) return true;
    const seen = this.perFile.get(rel);
    if (seen === undefined && this.perFile.size >= SEARCH_MAX_FILES) return this.stop();
    if ((seen ?? 0) >= SEARCH_MAX_PER_FILE) { this.truncated = true; return true; }
    if (this.matches.length >= SEARCH_MAX_MATCHES) return this.stop();
    this.perFile.set(rel, (seen ?? 0) + 1);
    this.matches.push({ path: rel, line, column: index + 1, preview: clipPreview(lineText, index) });
    return true;
  }

  stop(): false {
    this.truncated = true;
    this.done = true;
    return false;
  }
}

function searchWithRipgrep(root: string, query: string, collector: Collector, binary: string, env: Record<string, string>, timeoutMs: number): Promise<"done" | "missing"> {
  return new Promise((resolve) => {
    const args = [
      "--no-config", "--json", "--fixed-strings", "--ignore-case", "--hidden", "--no-require-git", "--sort", "path",
      "--max-filesize", "1M", "--max-count", String(SEARCH_MAX_PER_FILE + 1), ...RG_GLOBS,
      // -e takes the next argument as the pattern even when it starts with -, and -- ends the options.
      "-e", query, "--", ".",
    ];
    let settled = false;
    const finish = (result: "done" | "missing") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const child = spawn(binary, args, { cwd: root, env: helperEnv(env), stdio: ["ignore", "pipe", "ignore"] });
    const timer = setTimeout(() => { collector.stop(); child.kill("SIGKILL"); }, timeoutMs);
    let pending = "";
    const consume = (line: string) => {
      if (!line || collector.done) return;
      let message: { type?: string; data?: { path?: { text?: string }; lines?: { text?: string }; line_number?: number; submatches?: Array<{ start: number }> } };
      try { message = JSON.parse(line); } catch { return; }
      if (message.type !== "match") return;
      const data = message.data;
      const file = data?.path?.text;
      const text = data?.lines?.text;
      const number = data?.line_number;
      if (!file || typeof text !== "string" || typeof number !== "number") return;
      const start = data?.submatches?.[0]?.start ?? 0;
      const index = Buffer.from(text, "utf8").subarray(0, start).toString("utf8").length;
      if (!collector.add(file.replace(/^\.\//, ""), number, text, index)) child.kill("SIGKILL");
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      pending += chunk;
      let at = pending.indexOf("\n");
      while (at !== -1) {
        consume(pending.slice(0, at));
        pending = pending.slice(at + 1);
        at = pending.indexOf("\n");
      }
      if (pending.length > 8 * 1024 * 1024) { collector.stop(); child.kill("SIGKILL"); }
    });
    child.once("error", (error) => finish((error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "done"));
    child.once("close", () => { consume(pending); pending = ""; finish("done"); });
  });
}

// Without ripgrep: a walk in path order that skips symlinks and honours each folder's .gitignore.
function searchWithNode(root: string, query: string, collector: Collector, deadline: number): void {
  const needle = query.toLowerCase();
  type Rules = Array<{ base: string; rules: Ignore }>;
  const stack: Array<{ rel: string; rules: Rules }> = [{ rel: "", rules: [] }];
  let visited = 0;
  while (stack.length && !collector.done) {
    const { rel: dir, rules: inherited } = stack.pop()!;
    const abs = path.join(root, dir);
    let rules = inherited;
    try { rules = [...inherited, { base: dir, rules: ignore().add(readFileSync(path.join(abs, ".gitignore"), "utf8")) }]; } catch { /* No .gitignore here. */ }
    let entries;
    try { entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); } catch { continue; }
    const dirs: string[] = [];
    for (const entry of entries) {
      if (collector.done) return;
      if (entry.isSymbolicLink()) continue;
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      const isDir = entry.isDirectory();
      if (!isDir && !entry.isFile()) continue;
      if (excludedFromSearch(rel)) continue;
      if (rules.some(({ base, rules: r }) => r.ignores(`${path.posix.relative(base, rel)}${isDir ? "/" : ""}`))) continue;
      if (isDir) { dirs.push(rel); continue; }
      if (++visited > FALLBACK_MAX_FILES || Date.now() > deadline) { collector.stop(); return; }
      let data: Buffer;
      try {
        if (statSync(path.join(root, rel)).size > SEARCH_MAX_FILE_BYTES) continue;
        data = readFileSync(path.join(root, rel));
      } catch { continue; }
      if (looksBinary(data)) continue;
      const lines = data.toString("utf8").split("\n");
      for (let i = 0; i < lines.length; i++) {
        const index = lines[i].toLowerCase().indexOf(needle);
        if (index === -1) continue;
        if (!collector.add(rel, i + 1, lines[i], index)) return;
      }
    }
    // Reversed onto the stack, so folders are visited in name order.
    for (const next of dirs.reverse()) stack.push({ rel: next, rules });
  }
}

export async function searchProject(root: string, rawQuery: unknown, options: ProjectSearchOptions): Promise<ProjectSearchResult> {
  const query = checkSearchQuery(rawQuery);
  let rootReal: string;
  try { rootReal = realpathSync(root); } catch { throw new HttpError(409, "Prosjektmappen mangler. Velg mappen på nytt."); }
  const timeoutMs = options.timeoutMs ?? SEARCH_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const collector = new Collector(rootReal, options.dataDir);
  const used = await searchWithRipgrep(rootReal, query, collector, options.ripgrep ?? "rg", options.env ?? helperEnv(), timeoutMs);
  if (used === "missing") searchWithNode(rootReal, query, collector, deadline);
  return { matches: collector.matches, truncated: collector.truncated };
}
