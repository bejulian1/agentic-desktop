import path from "node:path";
import { git, repository } from "../agent/checkpoints.ts";
import { isInside } from "../paths.ts";

const MAX_FILES = 500;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const FILE_MODES = new Set(["000000", "100644", "100755"]);

export interface CheckpointFileDelta {
  path: string;
  status: "A" | "M" | "D";
}

export async function changedBetween(
  root: string, before: string, after: string, { regularFilesOnly = false } = {},
): Promise<CheckpointFileDelta[]> {
  const workspace = await repository(root);
  if (!workspace) return [];
  const scope = workspace.scope ? `:(top,literal)${workspace.scope}` : ":(top)";
  // Raw -z output retains the entry modes along with the status and unquoted path.
  const output = await git(workspace.root, [
    "diff-tree", "--raw", "-r", "-z", "--no-renames", "--no-commit-id",
    "--end-of-options", before, after, "--", scope,
  ]);
  const fields = utf8.decode(output).split("\0");
  const prefix = workspace.scope ? `${workspace.scope}/` : "";
  const files: CheckpointFileDelta[] = [];
  for (let i = 0; i + 1 < fields.length && files.length < MAX_FILES; i += 2) {
    const [beforeMode, afterMode, , , code] = fields[i].slice(1).split(" ");
    const status = code === "T" ? "M" : code;
    const repoPath = fields[i + 1];
    if ((status !== "A" && status !== "M" && status !== "D") || !repoPath.startsWith(prefix)) continue;
    if (regularFilesOnly && (!FILE_MODES.has(beforeMode) || !FILE_MODES.has(afterMode))) continue;
    const relative = repoPath.slice(prefix.length);
    const absolute = path.resolve(workspace.folder, relative);
    if (!relative || !isInside(workspace.folder, absolute) ||
      path.relative(workspace.folder, absolute) !== relative.split("/").join(path.sep)) continue;
    files.push({ path: relative, status });
  }
  return files;
}

export async function blobAt(root: string, ref: string, repoRelPath: string, maxBytes: number): Promise<Uint8Array | null | "too-large"> {
  const object = `${ref}:${repoRelPath}`;
  let size: Buffer;
  try {
    size = await git(root, ["cat-file", "-s", "--", object]);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === 128) return null;
    throw error;
  }
  if (Number(size.toString().trim()) > maxBytes) return "too-large";
  const bytes = await git(root, ["cat-file", "blob", "--", object]);
  return bytes.length > maxBytes ? "too-large" : bytes;
}
