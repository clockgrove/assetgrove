import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compressGlb } from "../../src/model3d/compress.ts";
import { sha256 } from "../../src/request.ts";
import { lodChain } from "../../src/model3d/lod/command.ts";
import { readProvenance } from "../../src/model3d/rig/command.ts";
import { lodModel } from "../fixtures/lod.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

test("lod records the compressed input hash in both provenance fields", async () => {
  const { bytes } = await compressGlb("prop.glb", lodModel(), { meshopt: true });
  const dir = await mkdtemp(join(tmpdir(), "lod-source-"));
  const model = join(dir, "prop.glb");
  const record = join(dir, "provenance.json");
  await writeFile(model, bytes);
  await writeFile(record, JSON.stringify({ calls: [], digitalSourceType: "digitalCreation" }));
  const target = syntheticProfile({
    model3d: {
      format: "glb",
      units: "m",
      budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 3 },
      turntable: { sizePx: 64 },
      lods: [
        { level: 0, triangleRatio: 1, minScreenHeight: 0.15 },
        { level: 1, triangleRatio: 0.33, minScreenHeight: 0.05 },
        { level: 2, triangleRatio: 0.1, minScreenHeight: 0 },
      ],
    },
  });
  delete target.validator;
  const input = { path: model, bytes };
  const { run } = await lodChain({
    model: input,
    profile: target,
    spec: { kind: "prop-3d", assetId: "prop", heightM: 1 },
    runsDir: join(dir, "runs"),
    provenance: await readProvenance(record, input),
  });
  const { provenance } = run.candidates[0]!;
  const hash = sha256(bytes);
  assert.partialDeepStrictEqual(provenance.parameters, { lod: { sourceSha256: hash } });
  assert.partialDeepStrictEqual(provenance.steps?.at(-1), { op: "lod-chain", inputs: [hash] });
});
