/**
 * The plan step's near matches with this package and its local model not downloaded (issue #941),
 * through core's stage command: a new project with an empty library is not searched, reason
 * `library-empty`, and nothing loads the model; once it holds a pick of the kind, the step says
 * the model is missing and how to fix it. On darwin-x64 the pack loads and the step names the platform.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  bibleMarkdown,
  extensionContext,
  sampleBible,
  samplePng,
  sampleProfile,
  tempProject,
} from "@clockgrove/assetgrove/testing";
import searchExtension from "../src/extension.ts";
import { writeLibrary } from "./helpers/core-library.ts";

const script = fileURLToPath(new URL("./fixtures/embed-script.ts", import.meta.url));
const project = tempProject();
const cwd = process.cwd();
after(() => {
  process.chdir(cwd);
  project.close();
});
project.writeSettings({ search: { embedder: "local", nearMatch: true } }, { attended: true });
const extensions = [searchExtension(extensionContext("search"))];

const work = join(project.stateDir, "work");
mkdirSync(work);
const files = {
  spec: join(work, "spec.json"),
  bible: join(work, "BIBLE.md"),
  profile: join(work, "profile.json"),
};
writeFileSync(
  files.spec,
  JSON.stringify({ kind: "still", assetId: "lamp", animationFamily: "still", keyPose: "pose.png" }),
);
writeFileSync(join(work, "pose.png"), samplePng());
writeFileSync(files.bible, bibleMarkdown(sampleBible()));
writeFileSync(files.profile, JSON.stringify(sampleProfile()));

/** The `stage --dry-run` plan step's near matches, run in process as the MCP tool answers it. */
async function nearMatches(loaded = extensions): Promise<Record<string, unknown>> {
  process.chdir(project.dir);
  const outcome = await project.run(
    "stage",
    { ...files, providerScript: script, runs: join(work, "runs"), dryRun: true },
    // The provider script's first run is approved as a person on a TTY would; a dry run spends nothing.
    { extensions: loaded, confirm: () => true },
  );
  assert.equal(outcome.exitCode, 0, JSON.stringify(outcome.error));
  return outcome.fields["nearMatches"] as Record<string, unknown>;
}

test("a new project's empty library is not searched and loads no model; a pick of the kind asks for the model", async () => {
  mkdirSync(join(project.dir, ".assetgrove"), { recursive: true });
  writeFileSync(
    join(project.dir, ".assetgrove", "profile.json"),
    JSON.stringify(sampleProfile({ library: { root: "assets", game: "test-grove" } })),
  );
  assert.deepEqual(await nearMatches(), {
    searched: false,
    reason: "library-empty",
    libraryCount: 0,
    considered: 0,
    matches: [],
  });
  assert.equal(existsSync(join(project.stateDir, "search")), false, "no index opened");

  writeLibrary(project.dir);
  const missing = await nearMatches();
  assert.equal(missing["searched"], false);
  assert.equal(missing["reason"], "model-missing");
  assert.match(String(missing["fix"]), /extensions setup search/);
  assert.ok((missing["considered"] as number) > 0);
  assert.ok((missing["libraryCount"] as number) > (missing["considered"] as number));
});

test("on darwin-x64 the pack loads, the plan step names the platform, and a search call refuses", async () => {
  const onMac = searchExtension(extensionContext("search"), { platform: "darwin", arch: "x64" });
  const near = await nearMatches([onMac]);
  assert.deepEqual(
    [near["searched"], near["reason"], near["platform"]],
    [false, "platform", "darwin-x64"],
  );
  await assert.rejects(
    onMac.search!.status({} as never),
    (e: { code?: string; details?: Record<string, unknown> }) =>
      e.code === "extension_unavailable" && e.details?.["reason"] === "platform",
  );
});
