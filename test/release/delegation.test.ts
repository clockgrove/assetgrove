import { isolatedCli } from "../fixtures/isolated-cli.ts";
import "../fixtures/env.ts";
import { approve, approveProfile, approvalsDir, stateDir, writeSettings } from "../fixtures/env.ts";
import { gitTarget } from "../fixtures/git.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { commandIdentity, scriptIdentity } from "../../src/approvals.ts";
import { encodePng } from "../../src/image/raster.ts";
import { cli, type CliCallResult } from "../../src/testing/index.ts";
import {
  drawSubject,
  shelterSpec,
  syntheticBibleMd,
  syntheticWorld,
  writeStyleBible,
} from "../fixtures/synthetic.ts";

isolatedCli();

// The base settings are headless: a person is present but delegated.
const SCRIPT = fileURLToPath(new URL("../fixtures/turnaround-script.ts", import.meta.url));
const PASSING = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
approve(SCRIPT, PASSING);

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
const doc = (r: CliCallResult): Record<string, any> => JSON.parse(r.stdout);

const delegate = (...scopes: string[]) =>
  writeSettings({ delegation: { by: "dev:example", scopes } });

/** A finished turnaround run whose candidate c1 passed. */
async function turnaroundRun(candidates = 2): Promise<{ dir: string; runDir: string }> {
  const w = await syntheticWorld();
  const dir = realpathSync(w.dir);
  gitTarget(dir);
  const bible = await syntheticBibleMd(w);
  const profile = join(dir, "profile.json");
  await writeFile(profile, JSON.stringify(w.profile));
  approveProfile(w.profile, { targetDir: dir });
  const photoDir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-photos-")));
  const photos = [join(photoDir, "fern-1.png"), join(photoDir, "fern-2.png")];
  await writeFile(photos[0]!, encodePng(drawSubject(80, 3)));
  await writeFile(photos[1]!, encodePng(drawSubject(80, -3)));
  const r = await cli([
    "turnaround",
    ...["--subject", "fern", "--photo", photos[0]!, "--photo", photos[1]!],
    ...["--bible", bible, "--profile", profile, "--runs", join(dir, "runs")],
    ...["--candidates", String(candidates), "--provider-script", SCRIPT, "--json"],
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  return { dir, runDir: doc(r)["runDir"] };
}

test("a delegated turnaround pick is recorded as method delegated, by the person, through the client", async () => {
  const { dir, runDir } = await turnaroundRun(1);
  delegate("pick");
  const picked = await cli(["pick", "--run", runDir, "--candidate", "c1", "--json"]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const provenance = JSON.parse(
    await readFile(join(dir, "bible", "turnarounds", "fern", "front.provenance.json"), "utf8"),
  );
  const { method, delegatedBy, scope, client, selfReported, choice } = provenance.confirmation;
  assert.deepEqual(
    { method, delegatedBy, scope, client, selfReported, choice },
    {
      method: "delegated",
      delegatedBy: "dev:example",
      scope: "pick",
      client: "cli",
      selfReported: true,
      choice: "c1",
    },
  );
});

test("a delegated turnaround pick that names no candidate exits 2 invalid_input", async () => {
  const { runDir } = await turnaroundRun();
  delegate("pick");
  const unnamed = await cli(["pick", "--run", runDir, "--json"]);
  assert.equal(unnamed.code, 2, unnamed.stdout + unnamed.stderr);
  assert.equal(doc(unnamed)["error"].code, "invalid_input");
});

test("a scope not delegated still asks: a turnaround pick under a spend and command delegation exits 8", async () => {
  const { runDir } = await turnaroundRun();
  delegate("spend", "command");
  const asked = await cli(["pick", "--run", runDir, "--candidate", "c1", "--json"]);
  assert.equal(asked.code, 8, asked.stdout + asked.stderr);
  assert.equal(doc(asked)["error"].code, "confirmation_required");
});

test("a delegated gated command runs for that run, names the command in provenance and writes no approval", async () => {
  const world = await syntheticWorld();
  gitTarget(world.targetDir);
  const validator = [process.execPath, "-e", "process.exit(0)", "{{manifest}}"];
  world.profile.validator = { command: validator };
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify({ ...shelterSpec, frames: { count: 2 } }));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  const staged = await cli([
    "stage",
    ...["--spec", spec, "--bible", bible, "--profile", profile, "--runs", world.runsDir],
    ...["--candidates", "1", "--provider-script", PASSING, "--json"],
  ]);
  assert.equal(staged.code, 0, staged.stderr);
  delegate("command");
  const picked = await cli([
    "pick",
    ...["--run", doc(staged)["runDir"], "--candidate", "c1", "--target", world.targetDir],
    "--json",
  ]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const { hash } = commandIdentity("validator", validator, world.targetDir);
  const step = {
    kind: "validator",
    hash,
    method: "delegated",
    argv: validator,
    delegatedBy: "dev:example",
    scope: "command",
    client: "cli",
    selfReported: true,
  };
  assert.equal(doc(picked)["validator"].accepted, true);
  assert.deepEqual(doc(picked)["validator"].approval, step);
  const manifest = JSON.parse(await readFile(doc(picked)["manifestPath"], "utf8"));
  assert.deepEqual(manifest.provenance.generated.commands, [step]);
  assert.equal(existsSync(join(approvalsDir, `${hash}.json`)), false);
});

test("a delegated provider script loads and leaves a record naming it, who delegated it and the client", async () => {
  const world = await syntheticWorld();
  const scriptDir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-delegated-script-")));
  const script = join(scriptDir, "delegated-script.ts");
  await writeFile(
    script,
    `export { default } from ${JSON.stringify(pathToFileURL(PASSING).href)};\n`,
  );
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  const stage = () =>
    cli([
      "stage",
      ...["--spec", spec, "--bible", bible, "--profile", profile, "--runs", world.runsDir],
      ...["--candidates", "1", "--provider-script", script, "--json"],
    ]);
  const asked = await stage();
  assert.equal(asked.code, 8, asked.stdout + asked.stderr);
  delegate("command");
  const staged = await stage();
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  const { hash } = scriptIdentity(script);
  const names = (await readdir(join(stateDir, "delegated"))).filter((n) => n.includes(hash));
  assert.ok(names.length >= 1, "the delegated script left a record");
  const record = JSON.parse(await readFile(join(stateDir, "delegated", names[0]!), "utf8"));
  const { kind, method, argv, delegatedBy, scope, client, selfReported } = record;
  assert.deepEqual(
    { kind, hash: record.hash, method, argv, delegatedBy, scope, client, selfReported },
    {
      kind: "provider-script",
      hash,
      method: "delegated",
      argv: ["delegated-script.ts"],
      delegatedBy: "dev:example",
      scope: "command",
      client: "cli",
      selfReported: true,
    },
  );
  assert.equal(existsSync(join(approvalsDir, `${hash}.json`)), false);
});
