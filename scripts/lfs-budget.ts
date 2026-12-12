// The LFS size budget, part of `pnpm check`: the Git LFS files a default clone fetches (those
// `lfs.fetchinclude` in .lfsconfig selects, minus `lfs.fetchexclude`) must total at most BUDGET_BYTES.
// Sizes come from the pointers in the index, so nothing is downloaded and git-lfs is not needed.
import { spawnSync } from "node:child_process";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import { parseLfsPointer } from "../src/library/lfs.ts";

/** The most bytes of LFS files a default clone may fetch. The one place the budget is set. */
export const BUDGET_BYTES = 40_000_000;

export interface LfsBudget {
  total: number;
  budget: number;
  files: number;
  over: boolean;
  folders: { folder: string; bytes: number; files: number }[];
}

function git(root: string, args: string[], input?: string | Buffer): Buffer {
  const run = spawnSync("git", args, { cwd: root, input, maxBuffer: 1 << 30 });
  if (run.status !== 0 && !(args[0] === "config" && run.status === 1))
    throw new Error(`git ${args.join(" ")} failed: ${run.stderr}`);
  return run.stdout;
}

function patterns(root: string, key: string): string[] {
  return git(root, ["config", "-f", ".lfsconfig", "--get", key])
    .toString()
    .split(",")
    .map((pattern) => pattern.trim())
    .filter(Boolean);
}

/**
 * A Git LFS include or exclude pattern as a regular expression, with gitignore(5) wildcards as
 * `git lfs help config` specifies: `**` crosses folders, `*` and `?` stay within one, and a
 * leading dot is an ordinary character (unlike shell globbing), so hidden files and folders match.
 */
function globRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i] as string;
    if (ch === "*" && glob[i + 1] === "*") {
      const slashAfter = glob[i + 2] === "/";
      out += slashAfter ? "(?:.*/)?" : ".*";
      i += slashAfter ? 2 : 1;
    } else if (ch === "*") out += "[^/]*";
    else if (ch === "?") out += "[^/]";
    else if (ch === "[") {
      const end = glob.indexOf("]", i + 2);
      if (end < 0) out += "\\[";
      else {
        const body = glob
          .slice(i + 1, end)
          .replace(/^!/, "^")
          .replace(/\\/g, "\\\\");
        out += `[${body}]`;
        i = end;
      }
    } else out += ch.replace(/[.+^${}()|\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}(?:/.*)?$`);
}

/** Whether Git LFS's fetch filter selects `path` with `pattern` (a folder pattern covers its contents). */
export function matches(path: string, pattern: string): boolean {
  const glob = pattern.replace(/^\/+/, "").replace(/\/+$/, "");
  if (glob === "") return false;
  const re = globRegExp(glob);
  return (
    re.test(path) ||
    (!glob.includes("/") &&
      path.split("/").some((_, i, parts) => re.test(parts.slice(i).join("/"))))
  );
}

/** The size of the LFS files in `root`'s index that a default clone fetches. */
export function lfsBudget(root: string, budget = BUDGET_BYTES): LfsBudget {
  const include = patterns(root, "lfs.fetchinclude");
  const exclude = patterns(root, "lfs.fetchexclude");
  const tracked = git(root, ["ls-files", "-z"]).toString().split("\0").filter(Boolean);
  const attrs = git(root, ["check-attr", "-z", "--stdin", "filter"], tracked.join("\0") + "\0")
    .toString()
    .split("\0");
  const lfs = new Set<string>();
  for (let i = 0; i + 2 < attrs.length; i += 3)
    if (attrs[i + 2] === "lfs") lfs.add(attrs[i] as string);
  const fetched = tracked.filter(
    (path) =>
      lfs.has(path) &&
      (include.length === 0 || include.some((p) => matches(path, p))) &&
      !exclude.some((p) => matches(path, p)),
  );

  const out = git(root, ["cat-file", "--batch"], fetched.map((path) => `:${path}\n`).join(""));
  const sizes: number[] = [];
  let at = 0;
  for (const _ of fetched) {
    const end = out.indexOf("\n", at);
    const blobSize = Number(out.subarray(at, end).toString().split(" ")[2]);
    const body = out.subarray(end + 1, end + 1 + blobSize);
    sizes.push(parseLfsPointer(body)?.size ?? blobSize);
    at = end + 1 + blobSize + 1;
  }

  const byFolder = new Map<string, { folder: string; bytes: number; files: number }>();
  let total = 0;
  fetched.forEach((path, index) => {
    const size = sizes[index] as number;
    const folder = posix.dirname(path).split("/").slice(0, 2).join("/");
    const entry = byFolder.get(folder) ?? { folder, bytes: 0, files: 0 };
    entry.bytes += size;
    entry.files += 1;
    byFolder.set(folder, entry);
    total += size;
  });
  const folders = [...byFolder.values()].sort((a, b) => b.bytes - a.bytes);
  return { total, budget, files: fetched.length, over: total > budget, folders };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = lfsBudget(process.cwd());
  const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;
  if (!result.over) {
    console.log(
      `lfs-budget: ${result.files} files, ${mb(result.total)} of ${mb(result.budget)} budget`,
    );
  } else {
    console.error(
      `lfs-budget: a default clone fetches ${mb(result.total)} of LFS files, over the ${mb(result.budget)} budget.`,
    );
    console.error("Largest folders:");
    for (const f of result.folders.slice(0, 5))
      console.error(`  ${f.folder}: ${mb(f.bytes)} in ${f.files} files`);
    console.error(
      'Fix: narrow lfs.fetchinclude in .lfsconfig (a folder nothing reads should not be in it; fetch it on demand with `git lfs pull -I "<folder>/**" -X ""`), or raise BUDGET_BYTES in scripts/lfs-budget.ts on an owner decision.',
    );
    process.exit(1);
  }
}
