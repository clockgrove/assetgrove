import "../fixtures/env.ts";
import { realpathSync } from "node:fs";
import { z } from "zod";
import { gitTarget } from "../fixtures/git.ts";
import { failureOutcome } from "../../src/commands/result.ts";
import { lfsObjectPath } from "../../src/library/lfs.ts";
import type { FamiliesPreset, HandedOffFamily } from "../../src/handoff/presets/index.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { CORE_REGISTRY } from "../../src/extensions/registry.ts";
import { writeToTarget } from "../../src/handoff.ts";
import { flat, syntheticProvenance } from "../fixtures/request-change.ts";
import { encodePng } from "../../src/image/raster.ts";
import { sha256Hex } from "../../src/library/canonical.ts";
import { cli } from "../../src/testing/cli.ts";
import type { AssetSpec } from "../../src/types.ts";
import { shelterSpec, syntheticProfile } from "../fixtures/synthetic.ts";
const provenance = { ...syntheticProvenance, generator: "sprite-strip" };
const strip = (n: number) => encodePng(flat(64, 8, [n, n, n]));
const idle = "assets/source/fern/idle.png";
const frames = { width: 16, height: 8, count: 4, durationMs: 90 };

async function setup(atlas = false) {
  const target = gitTarget(realpathSync(await mkdtemp(join(tmpdir(), "handoff-lfs-"))));
  let seen: HandedOffFamily[] = [];
  const collect: FamiliesPreset = {
    name: "test:collect",
    scope: "families",
    optionsSchema: z.strictObject({}),
    write: async (ctx) => {
      seen = ctx.families;
      return [];
    },
    check: async () => [],
  };
  const handoff = atlas
    ? [{ preset: "atlas-pack" }]
    : [{ preset: "manifest" }, { preset: collect.name }];
  const profile = syntheticProfile({ handoff });
  delete profile.validator;
  const presets = new Map([...CORE_REGISTRY.presets, [collect.name, collect] as const]);
  const pick = (family: string) =>
    writeToTarget({
      profile,
      targetDir: target,
      registry: { ...CORE_REGISTRY, presets },
      spec: { ...shelterSpec, animationFamily: family } as AssetSpec,
      bibleVersion: "v1",
      output: {
        bytes: strip(family === "idle" ? 10 : 60),
        mediaType: "image/png",
        extension: "png",
        fields: { frames, anchor: {}, bounds: {} },
      },
      provenance,
      run: { runId: "r1", candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" },
    });
  await pick("idle");
  const path = (rel: string) => join(target, rel);
  const bytes = await readFile(path(idle));
  const point = async (rel: string, local = true) => {
    const data = await readFile(path(rel));
    const oid = sha256Hex(data);
    if (local) {
      const file = lfsObjectPath(path(".git"), oid);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, data);
    }
    const version = "version https://git-lfs.github.com/spec/v1";
    await writeFile(path(rel), `${version}\noid sha256:${oid}\nsize ${data.length}\n`);
  };
  const check = async () => {
    const file = path("profile.json");
    await writeFile(file, JSON.stringify(profile));
    const args = ["atlas", "check", "--target", target, "--profile", file, "--json"];
    const { code, stdout } = await cli(args);
    assert.equal(code, 0);
    return JSON.parse(stdout);
  };
  return { path, bytes, point, check, walk: () => pick("walk"), families: () => seen };
}

test("card mismatch stops a family hand-off even for a valid local object", async () => {
  const f = await setup();
  await writeFile(f.path(idle), strip(90));
  await f.point(idle);
  await assert.rejects(
    f.walk(),
    (e) => failureOutcome(e).exitCode === 2 && String(e).includes("idle.png"),
  );
});
