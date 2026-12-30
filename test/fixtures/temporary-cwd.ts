// Paid commands and MCP startup scan tracked files in the working directory.
// Give each test its own empty directory outside the source checkout.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach } from "node:test";

beforeEach(async (t) => {
  const original = process.cwd();
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-cwd-"));
  t.after(async () => {
    process.chdir(original);
    await rm(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
});
