/** Several sources filter in the store, so every ranking's pool is drawn from them (issue #374). */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { searchSlot } from "../src/extension.ts";
import type { SearchContext } from "@clockgrove/assetgrove/extension";
import { cleanup, tempDir } from "./helpers/fixture.ts";
import { projectLibrary } from "./helpers/project.ts";

async function project(files: Record<string, { caption: string; card: object }>) {
  const root = await tempDir("project");
  const stateDir = await tempDir("state");
  for (const [path, f] of Object.entries(files)) {
    const abs = join(root, path);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, f.caption);
    await writeFile(abs.replace(/\.png$/, ".card.json"), JSON.stringify(f.card));
  }
  const ctx: SearchContext = {
    stateDir,
    worktree: root,
    game: "demo",
    settings: {
      embedder: "scripted",
      model: "siglip2-base",
      candidates: true,
      nearMatch: true,
      folders: [],
    },
    library: projectLibrary(root, { head: "head-1", clean: true }),
    env: {},
    log: () => undefined,
  };
  return { root, stateDir, ctx };
}

describe("several --source values", () => {
  let p: Awaited<ReturnType<typeof project>>;
  before(async () => {
    const files: Record<string, { caption: string; card: object }> = {};
    // 300 picks that all outrank the candidates for "rock".
    for (let i = 0; i < 300; i++) {
      files[`pick/rock-${i}.png`] = { caption: "rock", card: { text: "rock" } };
    }
    for (let i = 0; i < 3; i++) {
      files[`candidate/stone-${i}.png`] = {
        caption: "a mossy stone",
        card: { text: "a mossy stone" },
      };
    }
    p = await project(files);
  });
  after(() => cleanup(p.root, p.stateDir));

  it("draw every ranking's pool from the requested sources", async () => {
    const r = await searchSlot.find(
      { words: "rock", sources: ["candidate", "folder"], limit: 5 },
      p.ctx,
    );
    assert.deepEqual(r.hits.map((h) => h.address).sort(), [
      "asset://g/candidate/stone-0",
      "asset://g/candidate/stone-1",
      "asset://g/candidate/stone-2",
    ]);
    const both = await searchSlot.find(
      { words: "rock", sources: ["candidate", "pick"], limit: 400 },
      p.ctx,
    );
    assert.equal(both.hits.length, 303);
  });
});
