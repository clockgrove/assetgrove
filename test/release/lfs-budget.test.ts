import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { lfsBudget } from "../../scripts/lfs-budget.ts";
import { git } from "../fixtures/git.ts";

const pointer = (size: number) =>
  `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize ${size}\n`;

async function repo(): Promise<string> {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "lfs-budget-")));
  git(dir, ["init", "-q"]);
  const files: Record<string, string> = {
    ".gitattributes": "*.png filter=lfs diff=lfs merge=lfs -text\n",
    ".lfsconfig": "[lfs]\n\tfetchinclude = kept/**\n",
    "kept/a.png": pointer(600),
    "kept/b.png": pointer(400),
    "left/c.png": pointer(10_000_000),
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  git(dir, ["-c", "filter.lfs.clean=cat", "-c", "filter.lfs.required=false", "add", "."]);
  return dir;
}

test("the budget counts only the LFS files the include list fetches", async () => {
  const dir = await repo();
  const within = lfsBudget(dir, 1000);
  assert.equal(within.over, false);
  assert.equal(within.total, 1000);
  assert.equal(within.files, 2);
  const over = lfsBudget(dir, 999);
  assert.equal(over.over, true);
  assert.deepEqual(over.folders, [{ folder: "kept", bytes: 1000, files: 2 }]);
});
