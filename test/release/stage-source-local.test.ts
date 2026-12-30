import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { CORE_REGISTRY } from "../../src/extensions/registry.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { prepareSource } from "../../src/source/stage.ts";
import { fernAseprite, sampleProfile, tempProject } from "../../src/testing/index.ts";

test("the editable strip's provenance carries its local-use restriction", async (t) => {
  const project = tempProject();
  t.after(() => project.close());
  const path = join(project.dir, "fern.aseprite");
  const profile = join(project.dir, "profile.json");
  await writeFile(path, fernAseprite());
  await writeFile(profile, JSON.stringify(sampleProfile()));
  const { candidate } = await prepareSource({
    source: path + "#use=local",
    profile,
    traits: CORE_REGISTRY,
    runsDir: join(project.dir, "runs"),
    digitalSourceType: DIGITAL_SOURCE_TYPES.human,
    spec: {
      kind: "sprite-strip",
      assetId: "fern",
      animationFamily: "idle",
      frames: { width: 32, height: 40, count: 4 },
    },
  });
  assert.equal(candidate.provenance.editableSource?.use, "local");
});
