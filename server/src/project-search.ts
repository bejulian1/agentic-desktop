// Kode Studio's project-wide text search (Ctrl+Shift+F). A literal, case-insensitive search across
// the project folder, with the same exclusions as the agent's search tool: never .env*, .git,
// node_modules, keys and logins, binary files, or anything a symlink would reach outside the
// project. ripgrep does the work when it is installed; a bounded async walk in Node takes over otherwise.
import { spawn } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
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
const MAX_IGNORE_BYTES = 256 * 1024;
const YIELD_EVERY = 32;
const SKIPPED_DIRS = new Set([".git", "node_modules", ".cache"]);
const EXTRA_EXCLUDED_PATHS = [".local/share/Trash", ...SENSITIVE_HOME_PATHS];
const RG_GLOBS = [
  "--glob", "!.git", "--glob", "!node_modules", "--glob", "!.env*", "--glob", "!.cache",
  ...EXTRA_EXCLUDED_PATHS.flatMap((entry) =>
    entry.includes("/") ? ["--glob", `!${entry}`, "--glob", `!**/${entry}`] : ["--glob", `!${entry}`],
  ),
];

export interface ProjectSearchOptions {
  dataDir: string;
  env?: Record<string, string>;
  // The ripgrep binary. Tests name one that does not exist to exercise the Node fallback.
  ripgrep?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

// A query is literal text: 2 to 200 characters on one line.
export function checkSearchQuery(raw: unknown): string {
  if (typeof raw !== "string" || raw.includes("\0") || /[\r\n]/.test(raw)) throw new HttpError(400, "Skriv søket på én linje.");
  // The messages are fixed text, so the web can translate them; they match the limits above.
  if (raw.trim().length < SEARCH_MIN_QUERY) throw new HttpError(400, "Skriv minst 2 tegn for å søke.");
  if (raw.length > SEARCH_MAX_QUERY) throw new HttpError(400, "Søket kan ha høyst 200 tegn.");
  return raw;
}

// Paths the search never shows, whatever ripgrep or .gitignore say — matched at any depth.
export function excludedFromSearch(rel: string): boolean {
  const normal = rel.replace(/\\/g, "/");
  const parts = normal.split("/");
  if (parts.some((part) => SKIPPED_DIRS.has(part) || part.startsWith(".env"))) return true;
  if (isProtectedPath(parts.join(path.sep))) return true;
  return EXTRA_EXCLUDED_PATHS.some((entry) =>
    normal === entry || normal.startsWith(`${entry}/`) || normal.includes(`/${entry}/`) || normal.endsWith(`/${entry}`),
  );
}

function clipPreview(line: string, index: number): string {
  const text = line.replace(/\r?\n$/, "");
  if (text.length <= PREVIEW_CHARS) return text.trim();
  const start = Math.max(0, Math.min(index - 60, text.length - PREVIEW_CHARS));
  const end = start + PREVIEW_CHARS;
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

// Case-insensitive literal search returning the 0-based UTF-16 offset in the original line, even
// when lowercasing changes string length (for example Turkish dotted İ → i\u0307).
function findCaseInsensitiveIndex(line: string, needleLower: string): number {
  const lower = line.toLowerCase();
  const found = lower.indexOf(needleLower);
  if (found === -1) return -1;
  if (lower.length === line.length) return found;
  let lowerPos = 0;
  for (let origPos = 0; origPos < line.length; origPos++) {
    if (lowerPos >= found) return origPos;
    lowerPos += line[origPos].toLowerCase().length;
  }
  return Math.min(found, line.length);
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

function killProcessTree(child: ReturnType<typeof spawn>): void {
  try { child.stdout?.destroy(); } catch { /* ignore */ }
  try { child.stderr?.destroy(); } catch { /* ignore */ }
  if (child.pid && process.platform !== "win32") {
    try { process.kill(-child.pid, "SIGKILL"); return; } catch { /* fall through */ }
  }
  try { child.kill("SIGKILL"); } catch { /* ignore */ }
}

function searchWithRipgrep(
  root: string,
  query: string,
  collector: Collector,
  binary: string,
  env: Record<string, string>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<"done" | "fallback" | "aborted"> {
  if (signal?.aborted) return Promise.resolve("aborted");
  return new Promise((resolve) => {
    const args = [
      "--no-config", "--json", "--fixed-strings", "--ignore-case", "--hidden", "--no-require-git", "--sort", "path",
      "--max-filesize", "1M", "--max-count", String(SEARCH_MAX_PER_FILE + 1), ...RG_GLOBS,
      // -e takes the next argument as the pattern even when it starts with -, and -- ends the options.
      "-e", query, "--", ".",
    ];
    let settled = false;
    let sawOutput = false;
    let stoppedEarly = false;
    let child: ReturnType<typeof spawn>;
    const finish = (result: "done" | "fallback" | "aborted") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => {
      stoppedEarly = true;
      if (child) killProcessTree(child);
      finish("aborted");
    };
    try {
      child = spawn(binary, args, {
        cwd: root,
        env: helperEnv(env),
        stdio: ["ignore", "pipe", "ignore"],
        detached: process.platform !== "win32",
      });
    } catch {
      resolve("fallback");
      return;
    }
    const timer = setTimeout(() => {
      stoppedEarly = true;
      collector.stop();
      killProcessTree(child);
      finish("done");
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    let pending = "";
    const consume = (line: string) => {
      if (!line || collector.done || settled) return;
      let message: { type?: string; data?: { path?: { text?: string }; lines?: { text?: string }; line_number?: number; submatches?: Array<{ start: number }> } };
      try { message = JSON.parse(line); } catch { return; }
      sawOutput = true;
      if (message.type !== "match") return;
      const data = message.data;
      const file = data?.path?.text;
      const text = data?.lines?.text;
      const number = data?.line_number;
      if (!file || typeof text !== "string" || typeof number !== "number") return;
      const start = data?.submatches?.[0]?.start ?? 0;
      const rawBuf = Buffer.from(text, "utf8");
      // Match ripgrep's UTF-8 byte offsets while ignoring a leading UTF-8 BOM on line 1.
      const hasBom = number === 1 && rawBuf.length >= 3 && rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf;
      const cleanText = hasBom ? text.slice(1) : text;
      const adjustedStart = hasBom ? Math.max(0, start - 3) : start;
      const index = Buffer.from(cleanText, "utf8").subarray(0, adjustedStart).toString("utf8").length;
      if (!collector.add(file.replace(/^\.\//, ""), number, cleanText, index)) {
        stoppedEarly = true;
        killProcessTree(child);
        finish("done");
      }
    };
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (settled) return;
      pending += chunk;
      let at = pending.indexOf("\n");
      while (at !== -1) {
        consume(pending.slice(0, at));
        pending = pending.slice(at + 1);
        at = pending.indexOf("\n");
      }
      if (pending.length > 8 * 1024 * 1024) {
        stoppedEarly = true;
        collector.stop();
        killProcessTree(child);
        finish("done");
      }
    });
    child.once("error", () => finish(signal?.aborted ? "aborted" : "fallback"));
    child.once("close", (code) => {
      consume(pending);
      pending = "";
      if (signal?.aborted) { finish("aborted"); return; }
      // Exit code 0 = matches found, 1 = no matches, >=2 = ripgrep error (bad flag, broken binary, etc.).
      if (!stoppedEarly && !sawOutput && code !== null && code >= 2) {
        finish("fallback");
        return;
      }
      finish("done");
    });
  });
}

async function readIgnoreRules(dirAbs: string): Promise<Ignore | null> {
  let combined = "";
  for (const name of [".gitignore", ".ignore"]) {
    const fileAbs = path.join(dirAbs, name);
    try {
      const info = await lstat(fileAbs);
      if (!info.isFile() || info.size > MAX_IGNORE_BYTES) continue;
      combined += (await readFile(fileAbs, "utf8")) + "\n";
    } catch { /* No ignore file here. */ }
  }
  return combined ? ignore().add(combined) : null;
}

const yieldLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

// Without ripgrep: an async walk in path order that yields regularly, skips symlinks and honours
// each folder's .gitignore / .ignore.
async function searchWithNode(root: string, query: string, collector: Collector, deadline: number, signal?: AbortSignal): Promise<void> {
  const needle = query.toLowerCase();
  type Rules = Array<{ base: string; rules: Ignore }>;
  type Frame = { dir: string; entries: Array<{ name: string; isDir: boolean; isFile: boolean }>; index: number; rules: Rules };

  const openDirFrame = async (dir: string, inherited: Rules): Promise<Frame | null> => {
    if (signal?.aborted) return null;
    if (Date.now() > deadline) { collector.stop(); return null; }
    const abs = path.join(root, dir);
    const localRules = await readIgnoreRules(abs);
    const rules = localRules ? [...inherited, { base: dir, rules: localRules }] : inherited;
    let raw;
    try {
      raw = await readdir(abs, { withFileTypes: true });
    } catch {
      return null;
    }
    const entries = raw
      .filter((entry) => !entry.isSymbolicLink() && (entry.isDirectory() || entry.isFile()))
      .map((entry) => ({ name: entry.name, isDir: entry.isDirectory(), isFile: entry.isFile() }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { dir, entries, index: 0, rules };
  };

  const first = await openDirFrame("", []);
  if (!first) return;
  const stack: Frame[] = [first];
  let visited = 0;
  let steps = 0;

  while (stack.length && !collector.done) {
    if (signal?.aborted) return;
    if (Date.now() > deadline) { collector.stop(); return; }
    const frame = stack[stack.length - 1];
    if (frame.index >= frame.entries.length) {
      stack.pop();
      continue;
    }
    const entry = frame.entries[frame.index++];
    if (++steps % YIELD_EVERY === 0) {
      await yieldLoop();
      if (signal?.aborted) return;
      if (Date.now() > deadline) { collector.stop(); return; }
    }
    const rel = frame.dir ? `${frame.dir}/${entry.name}` : entry.name;
    if (excludedFromSearch(rel)) continue;
    if (frame.rules.some(({ base, rules }) => rules.ignores(`${path.posix.relative(base, rel)}${entry.isDir ? "/" : ""}`))) continue;

    if (entry.isDir) {
      const child = await openDirFrame(rel, frame.rules);
      if (child) stack.push(child);
      continue;
    }

    if (++visited > FALLBACK_MAX_FILES || Date.now() > deadline) { collector.stop(); return; }
    const fileAbs = path.join(root, rel);
    let data: Buffer;
    try {
      const info = await lstat(fileAbs);
      if (!info.isFile() || info.size > SEARCH_MAX_FILE_BYTES) continue;
      data = await readFile(fileAbs);
    } catch {
      continue;
    }
    if (signal?.aborted) return;
    if (data.includes(0) || looksBinary(data)) continue;
    let decoded = data.toString("utf8");
    if (decoded.startsWith("\uFEFF")) decoded = decoded.slice(1);
    const lines = decoded.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const index = findCaseInsensitiveIndex(lines[i], needle);
      if (index === -1) continue;
      if (!collector.add(rel, i + 1, lines[i], index)) return;
    }
  }
}

export async function searchProject(root: string, rawQuery: unknown, options: ProjectSearchOptions): Promise<ProjectSearchResult> {
  const query = checkSearchQuery(rawQuery);
  let rootReal: string;
  try {
    rootReal = realpathSync(root);
    if (!statSync(rootReal).isDirectory()) throw new Error("not-dir");
  } catch {
    throw new HttpError(409, "Prosjektmappen mangler. Velg mappen på nytt.");
  }
  const timeoutMs = options.timeoutMs ?? SEARCH_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const collector = new Collector(rootReal, options.dataDir);
  const used = await searchWithRipgrep(rootReal, query, collector, options.ripgrep ?? "rg", options.env ?? helperEnv(), timeoutMs, options.signal);
  if (used === "fallback") await searchWithNode(rootReal, query, collector, deadline, options.signal);
  return { matches: collector.matches, truncated: collector.truncated };
}
