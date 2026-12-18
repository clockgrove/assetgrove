/**
 * init's Git LFS hook install writes only into the repository's own git directory: a hooks
 * directory set by core.hooksPath, which other repositories may share, is left alone.
 */
import "./fixtures/env.ts";
import { bareGitTarget, git } from "./fixtures/git.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installLfsHooks } from "../src/gitlfs.ts";

test("a core.hooksPath outside the repository gets no hooks, and the failure names it", () => {
  const root = mkdtempSync(join(tmpdir(), "lfs-hooks-"));
  const shared = join(root, "shared-hooks");
  mkdirSync(shared);
  const repo = bareGitTarget(join(root, "repo"));
  git(repo, ["config", "--local", "core.hooksPath", shared]);
  const failure = installLfsHooks(repo);
  assert.match(failure ?? "", /core\.hooksPath/);
  assert.match(failure ?? "", /shared-hooks/);
  assert.deepEqual(readdirSync(shared), []);
});
