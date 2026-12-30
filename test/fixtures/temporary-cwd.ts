// Paid commands and MCP startup scan tracked files in the working directory.
// Give each test its own empty directory outside the source checkout.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach } from "node:test";

const directories: { original: string; dir: string }[] = [];
beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-cwd-"));
  directories.push({ original: process.cwd(), dir });
  process.chdir(dir);
});

afterEach(async () => {
  const current = directories.pop();
  if (!current) return;
  process.chdir(current.original);
  await rm(current.dir, { recursive: true, force: true });
});
