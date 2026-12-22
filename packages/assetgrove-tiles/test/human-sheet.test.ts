import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sampleProfile, tempProject } from "@clockgrove/assetgrove/testing";
import entry from "../src/extension.ts";
import { BOUGHT_GRID, boughtSheet } from "./helpers/tiles.ts";

async function importSheet(origin: unknown) {
  const project = tempProject();
  function write(name: string, content: string | Uint8Array) {
    const path = join(project.dir, name);
    writeFileSync(path, content);
    return path;
  }
  try {
    const outcome = await project.run(
      "import",
      {
        sheet: write("meadow.png", boughtSheet()),
        spec: write(
          "spec.json",
          JSON.stringify({ kind: "tiles:sheet", assetId: "meadow", fields: { grid: BOUGHT_GRID } }),
        ),
        profile: write("profile.json", JSON.stringify(sampleProfile())),
        origin: write("origin.json", JSON.stringify(origin)),
        tool: "a pixel editor",
        asset: "meadow",
        runs: join(project.dir, "runs"),
      },
      { extensions: [entry] },
    );
    if (outcome.exitCode !== 0) return outcome.exitCode;
    const dir = outcome.fields["runDir"] as string;
    const [candidate] = JSON.parse(readFileSync(join(dir, "run.json"), "utf8")).candidates;
    assert.deepEqual(readFileSync(join(dir, candidate.file)), Buffer.from(boughtSheet()));
    assert.deepEqual(candidate.provenance.origin, origin);
    return outcome.exitCode;
  } finally {
    project.close();
  }
}

test("a human-made tile sheet stages unchanged with authorship evidence alone", async () => {
  assert.equal(await importSheet({ kind: "human-made", evidence: "I drew these tiles." }), 0);
});

test("a third-party tile sheet still needs supplier terms", async () => {
  assert.equal(await importSheet({ kind: "third-party", source: "Shop", evidence: "Order 1" }), 2);
});
