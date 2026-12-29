import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { localMarkOf } from "../../src/local-use.ts";
import { sha256 } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { fernAseprite, samplePng, sampleProfile, tempProject } from "../../src/testing/index.ts";
import { markLocal } from "../fixtures/local-mark.ts";

for (const format of ["png", "aseprite"]) {
  for (const mark of ["bible", "suffix", "unmarked"]) {
    test(`stage-source records strip provenance (${format}-${mark}) without a model call`, async (t) => {
      const project = tempProject();
      t.after(() => project.close());
      const at = (name: string) => join(project.dir, name);
      const name = `fern.${format}`;
      const path = `.assetgrove/art-direction/${name}`;
      const editable = format === "aseprite";
      const bytes = editable ? fernAseprite() : samplePng();
      await mkdir(dirname(at(path)), { recursive: true });
      await writeFile(at(path), bytes);
      const bible = mark === "bible" ? await markLocal(project.dir, at(path)) : undefined;
      const source = mark === "suffix" ? path + "#use=local" : path;
      const frames = editable
        ? { width: 32, height: 40, count: 4 }
        : { width: 4, height: 4, count: 4 };
      const spec = { kind: "sprite-strip", assetId: "fern", animationFamily: "idle", frames };
      await writeFile(at("spec.json"), JSON.stringify(spec));
      await writeFile(at("profile.json"), JSON.stringify(sampleProfile()));
      const result = await cli(
        [
          ...[
            "stage-source",
            "--source",
            source,
            "--spec",
            "spec.json",
            "--profile",
            "profile.json",
          ],
          ...["--digital-source-type", "digitalCreation", "--runs", "runs", "--json"],
        ],
        { cwd: project.dir },
      );
      assert.equal(result.code, 0, result.stdout + result.stderr);
      const out = JSON.parse(result.stdout);
      const run = JSON.parse(await readFile(join(out.runDir, "run.json"), "utf8"));
      const provenance = run.candidates[0].provenance;
      assert.deepEqual(provenance.calls, []);
      assert.equal(run.spentUsd, 0);
      const field = editable ? "editableSource" : "sourceFile";
      assert.deepEqual(out[field], provenance[field]);
      const staged = join(out.runDir, run.candidates[0].file);
      assert.equal(localMarkOf(staged) !== undefined, mark !== "unmarked");
      if (mark === "unmarked") {
        assert.equal(out[field].use, undefined);
        assert.equal(out.localImages, undefined);
        return;
      }
      assert.equal(out[field].use, "local");
      const from = bible
        ? { bible, entry: "anchors.positive[0]" }
        : { suffix: "#use=local", option: "--source" };
      assert.deepEqual(out.localImages, [
        { path: bible ? name : path, sha256: sha256(bytes), use: "local", from },
      ]);
    });
  }
}
