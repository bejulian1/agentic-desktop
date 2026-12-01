// Capture the index and the working tree separately. An alternate index lets Git encode
// non-ignored new files, including binary files and symlinks, without staging the user's work.
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";

type RunGit = (cwd: string, args: string[], indexFile?: string) => Promise<Buffer>;

export async function withProjectChanges<T>(
  source: string, root: string, base: string, dataDir: string, git: RunGit,
  create: (apply: (tree: string) => Promise<void>) => Promise<T>,
): Promise<T> {
  const temp = await mkdtemp(path.join(dataDir, "handoff-"));
  try {
    const index = path.join(temp, "source-index");
    const realIndex = await git(source, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
    await copyFile(realIndex.toString().replace(/\n$/, ""), index);
    const diff = ["diff", "--no-ext-diff", "--no-textconv", "--no-relative", "--no-renames", "--binary", "--full-index", "--src-prefix=a/", "--dst-prefix=b/"];
    const staged = await git(source, [...diff, "--cached", "HEAD", "--", "."], index);
    const others = await git(source, ["ls-files", "--others", "--exclude-standard", "-z", "--", "."]);
    if (others.length) {
      const paths = path.join(temp, "paths");
      await writeFile(paths, others);
      await git(source, ["--literal-pathspecs", "add", "--intent-to-add", "--pathspec-file-nul", `--pathspec-from-file=${paths}`], index);
    }
    const working = await git(source, [...diff, "--", "."], index);
    const check = path.join(temp, "check-index");
    await git(root, ["read-tree", base], check);
    const patches: { file: string; staged: boolean }[] = [];
    for (const [name, bytes] of [["staged", staged], ["working", working]] as const) {
      if (!bytes.length) continue;
      const file = path.join(temp, name);
      await writeFile(file, bytes);
      // Check both layers against the requested base before writing either to the checkout.
      await git(root, ["apply", "--cached", "--whitespace=nowarn", "--", file], check);
      patches.push({ file, staged: name === "staged" });
    }
    return await create(async tree => {
      for (const patch of patches) {
        await git(tree, ["apply", ...(patch.staged ? ["--index"] : []), "--whitespace=nowarn", "--", patch.file]);
      }
    });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
