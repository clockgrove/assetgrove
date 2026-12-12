import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { lfsBudget, matches } from "../../scripts/lfs-budget.ts";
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
    "kept/.render/huge.png": pointer(50_000_000),
    "kept/.large.png": pointer(7),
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
  const within = lfsBudget(dir, 50_001_007);
  assert.equal(within.over, false);
  assert.equal(within.total, 50_001_007);
  assert.equal(within.files, 4);
  const over = lfsBudget(dir, 50_001_006);
  assert.equal(over.over, true);
  assert.deepEqual(over.folders, [
    { folder: "kept/.render", bytes: 50_000_000, files: 1 },
    { folder: "kept", bytes: 1007, files: 3 },
  ]);
});

test("include patterns match hidden files and folders as Git LFS does", () => {
  assert.equal(matches("docs/.render/huge.png", "docs/**"), true);
  assert.equal(matches("docs/.large.png", "docs/**"), true);
  assert.equal(matches("a/.b.png", "*.png"), true);
  assert.equal(matches("docs", "docs/**"), false);
  assert.equal(matches("xdocs/a.png", "docs/**"), false);
  assert.equal(matches("bench/x/a.png", "docs/**"), false);
});
