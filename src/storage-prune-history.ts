import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { devNull } from "node:os";
import { gitReadOnlyEnv, withoutVariables } from "./env.ts";
import { isCardText, parseCard } from "./library/card.ts";
import { parseReview } from "./library/review.ts";
import { readStorageField, remoteKey, StorageError } from "./storage.ts";
import type { StorageSettings } from "./storage.ts";

function incomplete(dir: string): StorageError {
  return new StorageError("storage_failed", `cannot scan complete Git history in ${dir}`, [dir]);
}

function git(dir: string, args: string[], input?: string): Buffer {
  const env = withoutVariables(
    ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_SHALLOW_FILE"],
    gitReadOnlyEnv(),
  );
  // An empty graft path can fail with EINVAL on Windows. Give Git an empty file
  // and suppress only the deprecation advice it emits for opening that file.
  const result = spawnSync(
    "git",
    ["--no-replace-objects", "-c", "advice.graftFileDeprecated=false", ...args],
    {
      cwd: dir,
      env: { ...env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "", GIT_GRAFT_FILE: devNull },
      input,
      maxBuffer: 1 << 28,
    },
  );
  // Git can warn about a broken ref and still exit successfully.
  if (result.status !== 0 || result.stderr.length) throw incomplete(dir);
  return result.stdout;
}

function collect(blob: Buffer, oid: string, live: Set<string>): void {
  if (blob.includes(0) && !blob.subarray(0, 3).equals(Buffer.from("---"))) return;
  const text = blob.toString("utf8");
  if (text.trimStart().startsWith("version ")) {
    // Protect the oid even for noncanonical pointers accepted by Git LFS (e.g. no final LF).
    for (const match of text.matchAll(/^oid sha256:([0-9a-f]{64})$/gm)) live.add(match[1]!);
  } else if (text.startsWith("---") && isCardText(text)) {
    const { data } = parseCard(text, oid);
    const lock = data["lock"] as { sha256: string } | undefined;
    if (lock) live.add(lock.sha256);
    for (const file of readStorageField(data["storage"])?.files ?? []) live.add(file.sha256);
  } else if (text.trimStart().startsWith("{")) {
    let record: unknown;
    try {
      record = JSON.parse(text);
      if ((record as { type?: unknown }).type !== "AnnotationCollection") return;
    } catch {
      // Line-merged review records need not be strict JSON.
      if (!/"type"\s*:\s*"AnnotationCollection"/.test(text) || !text.includes('"ag:format"'))
        return;
      record = parseReview(text, oid);
    }
    // Review targets, lineage and provenance can name media beyond the current version.
    for (const match of JSON.stringify(record).matchAll(/[a-f0-9]{64}/g)) live.add(match[0]);
  }
}

function scan(dir: string, live: Set<string>): void {
  // A blob may occur under several different names. Scan its content once, regardless of path.
  const ids = git(dir, ["rev-list", "--objects", "--all", "--no-object-names"]).toString();
  if (!ids) return;
  const inventory = git(dir, ["cat-file", "--batch-check"], ids).toString();
  const batch: string[] = [];
  let bytes = 0;
  function flush() {
    if (!batch.length) return;
    const out = git(dir, ["cat-file", "--batch"], batch.join("\n") + "\n");
    let at = 0;
    for (const oid of batch) {
      const eol = out.indexOf(10, at);
      const [id, type, size] = out.toString("ascii", at, eol).split(" ");
      const end = eol + 1 + Number(size);
      if (id !== oid || type !== "blob" || out[end] !== 10) throw incomplete(dir);
      collect(out.subarray(eol + 1, end), oid, live);
      at = end + 1;
    }
    batch.length = 0;
    bytes = 0;
  }
  for (const row of inventory.trimEnd().split("\n")) {
    const [oid, type, size] = row.split(" ");
    if (!oid || !size) throw incomplete(dir);
    if (type !== "blob") continue;
    // Bound each batch without dropping large cards or reviews.
    if (bytes + Number(size) > 16 * 1024 * 1024) flush();
    batch.push(oid);
    bytes += Number(size);
  }
  flush();
}

export function pruneTips(dirs: string[]): string {
  return dirs.map((dir) => git(dir, ["rev-list", "--all", "--no-walk"]).toString()).join("\0");
}

export async function pruneHistory(
  targetDir: string,
  repos: string[],
  settings: StorageSettings,
): Promise<{ live: Set<string>; scope: string[] }> {
  const required = new Set(
    Object.keys(settings.repositories).map(
      (address) => remoteKey(address) ?? address.toLowerCase(),
    ),
  );
  const scope = new Set<string>();
  const dirs = new Map<string, string>();
  for (const dir of [targetDir, ...repos]) {
    const gitDir = realpathSync(git(dir, ["rev-parse", "--absolute-git-dir"]).toString().trimEnd());
    if (dirs.has(gitDir)) continue;
    if (git(dir, ["rev-parse", "--is-shallow-repository"]).toString().trim() !== "false")
      throw incomplete(dir);
    dirs.set(gitDir, dir);
    scope.add(gitDir);
    // Only the first fetch URL supplies this remote's tracking refs. A push URL proves nothing.
    for (const name of git(dir, ["remote"]).toString().trimEnd().split("\n")) {
      if (!name) continue;
      const key = remoteKey(git(dir, ["remote", "get-url", "--", name]).toString());
      if (!key) continue;
      scope.add(key);
      if (required.has(key) && git(dir, ["rev-list", "-1", `--remotes=${name}`]).length)
        required.delete(key);
    }
  }
  if (required.size) {
    throw new StorageError(
      "storage_failed",
      `missing mapped repositories: ${[...required].join(", ")}`,
      [...required],
    );
  }
  const live = new Set<string>();
  for (const dir of dirs.values()) scan(dir, live);
  return { live, scope: [...scope].sort() };
}
