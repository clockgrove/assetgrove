import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pickCommand } from "../../src/commands/pick.ts";
import { runCommand } from "../../src/commands/runner.ts";
import type { ConfirmPort, ConfirmRequest } from "../../src/confirm/prompt.ts";
import { emptyReview, appendVersion, writeReview } from "../../src/library/review.ts";
import { encodePng } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { sha256 } from "../../src/request.ts";
import { loadSettings } from "../../src/settings.ts";
import type { Provenance } from "../../src/types.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { drawSubject } from "../fixtures/synthetic.ts";
import { gitTarget } from "../fixtures/git.ts";

const provenance: Provenance = {
  digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
  generator: "still",
  route: "scripted",
  models: ["synthetic"],
  prompt: "a test prop",
  parameters: {},
  requestIds: [],
  referenceHashes: [],
  bibleVersion: "1",
  license: "MIT",
  providerTerms: [],
  startedAt: "2026-01-01T00:00:00Z",
  finishedAt: "2026-01-01T00:00:01Z",
  costUsd: 0,
  calls: [],
};
const bytes = encodePng(drawSubject(32, 1));
const different = encodePng(drawSubject(32, 2));
const context = (prompt?: ConfirmPort) => ({
  settings: loadSettings(),
  log: () => {},
  ...(prompt && { prompt }),
});
const port = (answer: boolean, asked: ConfirmRequest[] = []): ConfirmPort => ({
  method: "tty",
  confirm: async (request) => {
    asked.push(request);
    return answer;
  },
});

async function tracked(target: string, id: string, versions: Uint8Array[]) {
  const root = join(target, "assets");
  await mkdir(root, { recursive: true });
  let record = emptyReview(`asset://test-grove/${id}/review`);
  for (const [i, version] of versions.entries())
    record = appendVersion(record, {
      sha256: sha256(version),
      at: `2026-01-0${i + 1}T00:00:00Z`,
      run: `old-${id}`,
      candidate: "c1",
      confirmation: { method: "tty" },
    });
  await writeFile(join(root, `${id}.review.json`), writeReview(record));
  await writeFile(join(root, `${id}.png`), versions.at(-1)!);
  await writeFile(
    join(root, `${id}.md`),
    `---\ntype: Game Asset\nformat: assetgrove-card/1\ntitle: Same title\nresource: ${id}.png\nversion: ${versions.length}\nlock: { sha256: ${sha256(versions.at(-1)!)} }\n---\n`,
  );
}

async function setup(assetId = "incoming") {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-exact-")));
  const target = gitTarget(join(dir, "target"));
  const profile = libraryProfile();
  await tracked(target, "lantern", [bytes, different]);
  await tracked(target, "twin", [bytes]);
  const run = join(dir, "run");
  await mkdir(run);
  await writeFile(join(run, "c1.png"), bytes);
  await writeFile(join(run, "c2.png"), different);
  await writeFile(
    join(run, "run.json"),
    JSON.stringify({
      runId: "r-exact",
      createdAt: "2026-01-02T00:00:00Z",
      spec: { kind: "still", assetId },
      specDir: dir,
      profile,
      bibleVersion: "1",
      capUsd: 0,
      estimateUsd: 0,
      spentUsd: 0,
      requested: 2,
      filtered: 0,
      errors: [],
      candidates: [bytes, different].map((b, i) => ({
        id: `c${i + 1}`,
        file: `c${i + 1}.png`,
        mediaType: "image/png",
        extension: "png",
        sha256: sha256(b),
        reasons: [],
        fields: {},
        provenance,
      })),
    }),
  );
  const args = { run, target, candidate: "c1" };
  return { target, run, args };
}

async function snapshot(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const path = join(root, entry.name);
    if (entry.isDirectory())
      for (const [name, value] of Object.entries(await snapshot(path)))
        files[`${entry.name}/${name}`] = value;
    else files[entry.name] = (await readFile(path)).toString("base64");
  }
  return files;
}

test("duplicate decisions reject changed matches, changed input and replaying an older own version", async () => {
  const f = await setup();
  const stale: ConfirmPort = {
    method: "tty",
    confirm: async () => {
      await tracked(f.target, "new-match", [bytes]);
      return true;
    },
  };
  const result = await runCommand(
    pickCommand,
    { ...f.args, duplicate: "keep-separate" },
    context(stale),
  );
  assert.equal(result.error?.code, "plan_changed");
  const before = await snapshot(f.target);
  await writeFile(join(f.run, "c1.png"), different);
  const changed = await runCommand(
    pickCommand,
    { ...f.args, duplicate: "existing-version", existingVersion: "lantern@1" },
    context(port(true)),
  );
  assert.equal(changed.error?.code, "invalid_input");
  assert.deepEqual(await snapshot(f.target), before);
  const own = await setup("lantern");
  const replay = await runCommand(
    pickCommand,
    { ...own.args, duplicate: "keep-separate" },
    context(port(true)),
  );
  assert.equal(replay.error?.code, "version_exists");
});
