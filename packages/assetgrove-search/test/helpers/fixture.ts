import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `ag-search-${prefix}-`));
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
}

/** Every file under a folder with its size and mtime: equal snapshots mean nothing was written. */
export async function snapshot(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const name of (await readdir(dir, { recursive: true })).sort()) {
    const s = await stat(join(dir, name));
    // Listed with `/` on every system, so a caller can match a path the same way everywhere.
    out.push(`${name.replaceAll("\\", "/")} ${s.isDirectory() ? "d" : s.size} ${s.mtimeMs}`);
  }
  return out;
}

export const cleanup = (...dirs: string[]) =>
  // Windows refuses to remove a table folder for a moment after its store was last read (EPERM or
  // EBUSY); `rm` retries those itself when given a retry count.
  Promise.all(
    dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })),
  );
