import "../fixtures/env.ts";
import { approve, approveProfile } from "../fixtures/env.ts";
import { gitTarget } from "../fixtures/git.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadBible } from "../../src/bible.ts";
import { confirmCommand } from "../../src/commands/confirm.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { loadSettings } from "../../src/settings.ts";
import { encodePng } from "../../src/image/raster.ts";
import { SHOT_GUIDANCE, shotList } from "../../src/turnaround-photos.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import {
  drawSubject,
  syntheticBibleMd,
  syntheticProfile,
  syntheticWorld,
} from "../fixtures/synthetic.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../fixtures/turnaround-script.ts", import.meta.url));
const SCRIPT_3D = fileURLToPath(new URL("../fixtures/model3d-script.ts", import.meta.url));
const SCRIPT_PHOTOS = fileURLToPath(new URL("../fixtures/photo-view-script.ts", import.meta.url));
approve(SCRIPT);
approve(SCRIPT_3D);
approve(SCRIPT_PHOTOS);

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

function cli(args: string[], extraEnv: Record<string, string> = {}): Promise<Result> {
  const env = { ...process.env, ...extraEnv };
  delete env["VERCEL_AI_GATEWAY_API_KEY"];
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      ["src/cli.ts", ...args],
      { cwd: root, env },
      (error, stdout, stderr) =>
        resolve({ code: error ? (error.code as unknown as number) : 0, stdout, stderr }),
    );
    child.stdin?.end();
  });
}

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
const doc = (r: Result): Record<string, any> => JSON.parse(r.stdout);
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(path)));
    else out.push(path);
  }
  return out;
}

async function world() {
  const w = await syntheticWorld();
  const dir = realpathSync(w.dir);
  gitTarget(dir);
  const bible = await syntheticBibleMd(w);
  const profile = join(dir, "profile.json");
  await writeFile(profile, JSON.stringify(w.profile));
  approveProfile(w.profile, { targetDir: dir });
  // The developer's own folder, outside the world.
  const photoDir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-photos-")));
  const photos = [join(photoDir, "fern-1.png"), join(photoDir, "fern-2.png")];
  const bytes = [encodePng(drawSubject(80, 3)), encodePng(drawSubject(80, -3))];
  await writeFile(photos[0] as string, bytes[0] as Uint8Array);
  await writeFile(photos[1] as string, bytes[1] as Uint8Array);
  const runs = join(dir, "runs");
  const base = [
    "--subject",
    "fern",
    "--photo",
    photos[0] as string,
    "--photo",
    photos[1] as string,
    "--bible",
    bible,
    "--profile",
    profile,
    "--runs",
    runs,
  ];
  return { dir, bible, profile, photos, photoShas: bytes.map(sha), runs, base, photoDir };
}

test("--dry-run plans one sheet per candidate and one subject decision per view, and spends nothing", async () => {
  const w = await world();
  const r = await cli(["turnaround", ...w.base, "--candidates", "2", "--dry-run", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const jobs = doc(r)["jobs"] as { operation: string; count: number }[];
  assert.equal(jobs.find((j) => j.operation === "turnaround")?.count, 2);
  assert.equal(jobs.find((j) => j.operation === "turnaround-subject")?.count, 8);
  assert.equal(existsSync(w.runs), false);
  // The shot list, and what checking the two photos against it first would cost.
  const plan = doc(r)["plan"];
  assert.deepEqual(plan.shots, shotList());
  assert.equal(plan.photoCheck.flag, "--check-photos");
  assert.equal(plan.photoCheck.calls, 3);
  assert.ok(plan.photoCheck.estimateUsd > 0);
});

test("the help and docs/turnaround.md give the shot list the dry run returns", async () => {
  const help = await cli(["turnaround", "--help"]);
  assert.equal(help.code, 0, help.stderr);
  const page = await readFile(join(root, "docs", "turnaround.md"), "utf8");
  for (const [view, guidance] of Object.entries(SHOT_GUIDANCE)) {
    assert.ok(help.stdout.includes(`${view}: ${guidance}`), `help: ${view}`);
    assert.ok(page.includes(guidance), `docs/turnaround.md: ${view}`);
  }
});

test("--check-photos reports each wanted view as covered or missing, with its cost, and makes no sheet", async () => {
  const w = await world();
  const args = ["turnaround", ...w.base, "--check-photos", "--provider-script", SCRIPT_PHOTOS];
  // Its forecast is the check's alone: policy and one decision per photo, no sheet call.
  const planned = await cli([...args, "--dry-run", "--json"]);
  assert.equal(planned.code, 0, planned.stdout + planned.stderr);
  const jobs = doc(planned)["jobs"] as { operation: string; count: number }[];
  assert.equal(jobs.find((j) => j.operation === "reference-view")?.count, 2);
  assert.equal(
    jobs.some((j) => j.operation.startsWith("turnaround")),
    false,
  );
  const forecast = doc(planned)["plan"].photoCheck;
  assert.equal(forecast.paid, true);
  assert.equal(forecast.estimateUsd, doc(planned)["plan"].estimateUsd);
  assert.equal(doc(planned)["plan"].estimateUsd, doc(planned)["forecastUsd"]);
  const low = await cli([
    ...args,
    "--dry-run",
    "--json",
    "--cap",
    String(forecast.estimateUsd - 0.0005),
  ]);
  assert.equal(low.code, 3);
  assert.equal(doc(low)["plan"].withinCap, false);

  const log = join(w.dir, "decisions.log");
  const r = await cli([...args, "--json"], { SCRIPT_PHOTO_VIEW_LOG: log });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const check = doc(r);
  assert.deepEqual(
    check["coverage"].map((c: { view: string; covered: boolean; photos: string[] }) => [
      c.view,
      c.covered,
      c.photos,
    ]),
    [
      ["front", true, ["photo 1"]],
      ["three-quarter", false, []],
      ["side", true, ["photo 2"]],
      ["back", false, []],
    ],
  );
  assert.deepEqual(check["missing"], ["three-quarter", "back"]);
  assert.equal(check["coverage"][3].guidance, SHOT_GUIDANCE.back);
  assert.deepEqual(
    check["photos"].map((p: { label: string; sha256: string; view: string }) => [
      p.label,
      p.sha256,
      p.view,
    ]),
    [
      ["photo 1", w.photoShas[0], "front"],
      ["photo 2", w.photoShas[1], "left"],
    ],
  );
  // The cost is stated, and it is the two decisions': the script's image call would have failed.
  assert.equal(check["paid"], true);
  assert.ok(check["spentUsd"] > 0);
  assert.ok(
    Math.abs(check["spentUsd"] - check["photos"][0].costUsd - check["photos"][1].costUsd) < 1e-9,
  );
  const runDir: string = check["runDir"];
  assert.equal(existsSync(join(runDir, "turnaround.json")), false);
  assert.equal(existsSync(join(runDir, "c1")), false);
  for (const photo of w.photos) assert.ok(!r.stdout.includes(photo));

  // The run's record, as the executor writes it for every paid run: the whole result in
  // state.json, the spend and its confirmation in run.json, and one journal entry per call with
  // the photo's hash, the model, the cost and the answer.
  const json = async (...file: string[]) =>
    JSON.parse(await readFile(join(runDir, ...file), "utf8"));
  const state = await json("state.json");
  assert.equal(state.status, "finished");
  for (const field of ["coverage", "missing", "photos", "spentUsd"])
    assert.deepEqual(state.outcome.fields[field], check[field], field);
  const run = await json("run.json");
  assert.equal(run.spentUsd, check["spentUsd"]);
  assert.equal(run.confirmation.kind, "spend");
  const journal = await Promise.all(
    (await readdir(join(runDir, "calls"))).map((f) => json("calls", f)),
  );
  const operations = journal.map((c) => c.operation).sort();
  assert.deepEqual(operations, ["prompt-policy", "reference-view", "reference-view"]);
  assert.equal(forecast.calls, operations.length);
  const lines: { operation: string; estimatedCostUsd: number }[] = doc(planned)["plan"].perCall;
  assert.deepEqual(lines.map((line) => line.operation).sort(), operations);
  assert.equal(
    lines.reduce((sum, line) => sum + line.estimatedCostUsd, 0),
    forecast.estimateUsd,
  );
  const sheet = await cli([
    "turnaround",
    ...w.base,
    "--provider-script",
    SCRIPT_PHOTOS,
    "--dry-run",
    "--json",
  ]);
  assert.equal(sheet.code, 0, sheet.stderr);
  assert.deepEqual(doc(sheet)["plan"].photoCheck, { ...forecast, planned: false });
  assert.deepEqual(
    journal
      .filter((c) => c.operation === "reference-view")
      .map((c) => [
        c.record.referenceHashes[0],
        c.record.model,
        c.record.costUsd,
        c.result.answer.choice,
      ])
      .sort(),
    check["photos"]
      .map((p: Record<string, unknown>) => [p["sha256"], p["model"], p["costUsd"], p["view"]])
      .sort(),
  );

  // The same request again returns the finished run: no decision is made and nothing is spent.
  const ledger: string = doc(planned)["spend"].ledger;
  const spent = await readFile(ledger, "utf8");
  const again = await cli([...args, "--json"], { SCRIPT_PHOTO_VIEW_LOG: log });
  assert.equal(again.code, 0, again.stdout + again.stderr);
  assert.equal(doc(again)["reused"], true);
  for (const field of ["coverage", "missing", "photos", "spentUsd", "runDir"])
    assert.deepEqual(doc(again)[field], check[field], field);
  assert.equal((await readFile(log, "utf8")).trim().split("\n").length, 2);
  assert.equal(await readFile(ledger, "utf8"), spent);
  assert.equal((await readdir(join(runDir, "calls"))).length, journal.length);
});

test("photos to a picked turnaround, and the lock is read by later runs with no hand edit", async () => {
  const w = await world();
  const r = await cli([
    "turnaround",
    ...w.base,
    "--candidates",
    "2",
    "--provider-script",
    SCRIPT,
    "--json",
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r);
  const [c1, c2] = run["candidates"];
  assert.equal(c1.id, "c1");
  assert.equal(c1.passed, true, JSON.stringify(c1.reasons));
  assert.equal(Object.keys(c1.views).length, 4);
  assert.ok(c1.costUsd > 0);
  assert.equal(c1.costUsd, c1.calls[0].costUsd);
  assert.deepEqual(c1.calls[0].referenceHashes, w.photoShas);
  assert.equal(c2.passed, false);
  assert.ok(c2.reasons.some((x: { reason: string }) => /back cell is empty/.test(x.reason)));
  const runDir: string = run["runDir"];
  assert.ok(existsSync(join(runDir, "contact.png")));

  // The photos stay with the developer: no path in the record, no copy under the world.
  const record = await readFile(join(runDir, "turnaround.json"), "utf8");
  assert.equal(JSON.parse(record).promptPolicy.probability, 0);
  for (const photo of w.photos) assert.ok(!record.includes(photo));
  assert.ok(!record.includes(w.photoDir));
  const held = new Set(w.photoShas);
  for (const file of await walk(w.dir)) assert.ok(!held.has(sha(await readFile(file))), file);

  const rejected = await cli(["pick", "--run", runDir, "--candidate", "c2", "--json"]);
  assert.equal(rejected.code, 2, rejected.stdout + rejected.stderr);

  // The pick approves the lock, so headless settings do not answer it: a person confirms it.
  const asked = await cli(["pick", "--run", runDir, "--candidate", "c1", "--json"]);
  assert.equal(asked.code, 8, asked.stdout + asked.stderr);
  const pending = doc(asked)["error"];
  assert.equal(pending.code, "confirmation_required");
  const person = await runCommand(
    confirmCommand,
    { id: pending.confirmation.id },
    {
      settings: loadSettings(),
      log: () => {},
      prompt: { method: "tty", confirm: async () => true },
    },
  );
  assert.equal(person.exitCode, 0, person.error?.message);
  const picked = await cli(["pick", "--run", runDir, "--candidate", "c1", "--json"]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const bible = (await loadBible(w.bible)).data;
  const anchors = bible.anchors.positive.filter((a) => a.path.startsWith("turnarounds/fern/"));
  assert.deepEqual(
    anchors.map((a) => a.view),
    ["front", "three-quarter", "left", "back"],
  );
  assert.equal(bible.identities["fern"]?.turnaround, "turnarounds/fern/three-quarter.png");
  const views: string[] = [];
  for (const view of ["front", "three-quarter", "side", "back"]) {
    const provenance = JSON.parse(
      await readFile(
        join(w.dir, "bible", "turnarounds", "fern", `${view}.provenance.json`),
        "utf8",
      ),
    );
    assert.deepEqual(
      provenance.photos.map((p: { sha256: string }) => p.sha256),
      w.photoShas,
    );
    assert.equal(provenance.confirmation.method, "terminal");
    views.push(sha(await readFile(join(w.dir, "bible", "turnarounds", "fern", `${view}.png`))));
  }
  assert.equal(new Set(views).size, 4, "each view has its own bytes");
  const lock = bible.identities["fern"];
  assert.equal(lock?.approved, true);
  assert.equal(lock?.version, `${run["runId"]}/c1`);

  const spec = join(w.dir, "still.json");
  await writeFile(
    spec,
    JSON.stringify({
      kind: "still",
      assetId: "fern-idle",
      animationFamily: "idle",
      subject: "fern",
    }),
  );
  const staged = await cli([
    "stage",
    "--spec",
    spec,
    "--bible",
    w.bible,
    "--profile",
    w.profile,
    "--runs",
    w.runs,
    "--candidates",
    "1",
    "--provider-script",
    SCRIPT,
    "--json",
  ]);
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  const stagedDir: string = doc(staged)["runDir"];
  const text = (
    await Promise.all((await walk(stagedDir)).map((f) => readFile(f, "utf8").catch(() => "")))
  ).join("\n");
  for (const hash of views) assert.ok(text.includes(hash), hash);

  // A run that scores identity reads the new lock: its version, and the four views' own bytes.
  const sheetPath = join(w.dir, "walk-sheet.png");
  await writeFile(sheetPath, syntheticSheet().png);
  const imported = await cli([
    "import",
    "--sheet",
    sheetPath,
    "--profile",
    w.profile,
    "--asset",
    "fern-walk",
    "--subject",
    "fern",
    "--tool",
    "hand drawn",
    "--no-propose",
    "--bible",
    w.bible,
    "--imports",
    join(w.dir, "imports"),
    "--provider-script",
    SCRIPT,
    "--json",
  ]);
  assert.equal(imported.code, 0, imported.stdout + imported.stderr);
  const identity = doc(imported)["identity"];
  assert.equal(identity.lockVersion, `${run["runId"]}/c1`);
  const importDir: string = doc(imported)["importDir"];
  const importText = (
    await Promise.all((await walk(importDir)).map((f) => readFile(f, "utf8").catch(() => "")))
  ).join("\n");
  for (const hash of views) assert.ok(importText.includes(hash), hash);

  // A character-3d run of the subject takes the four views as its references: its front
  // requirement is met, and the side view counts as the left one it declares.
  const profile3d = {
    ...syntheticProfile(),
    name: "synthetic-grove-3d",
    model3d: {
      format: "glb",
      budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
      forward: "+z",
      units: "m",
      turntable: { sizePx: 64 },
    },
    layout: {
      media: "characters/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
      manifest: "characters/{{spec.assetId}}/manifest.json",
    },
    manifest: { assetId: "{{spec.assetId}}", review: { status: "pending" } },
  };
  const profile3dPath = join(w.dir, "profile-3d.json");
  await writeFile(profile3dPath, JSON.stringify(profile3d));
  approveProfile(profile3d, { targetDir: w.dir });
  const spec3d = join(w.dir, "character-3d.json");
  await writeFile(
    spec3d,
    JSON.stringify({
      kind: "character-3d",
      assetId: "fern-3d",
      subject: "fern",
      gait: "biped",
      clips: ["idle"],
      heightM: 0.5,
    }),
  );
  const staged3d = await cli(
    [
      "stage",
      "--spec",
      spec3d,
      "--bible",
      w.bible,
      "--profile",
      profile3dPath,
      "--runs",
      w.runs,
      "--candidates",
      "1",
      "--provider-script",
      SCRIPT_3D,
      "--json",
    ],
    { SCRIPT_REFERENCE_VIEWS: JSON.stringify({ "character sheet": "front", turnaround: "left" }) },
  );
  assert.equal(staged3d.code, 0, staged3d.stdout + staged3d.stderr);
  const model = doc(staged3d)["candidates"][0].provenance.calls.find(
    (c: { operation: string }) => c.operation === "model3d",
  );
  // The fixture bible's own two fern references are judged as before; the picked views are
  // declared, so none of them costs a view call.
  const picked3d = model.parameters.views.filter((v: { path: string }) =>
    v.path.startsWith("turnarounds/fern/"),
  );
  assert.deepEqual(
    picked3d.map((v: { view: string }) => v.view),
    ["front", "three-quarter", "left", "back"],
  );
  assert.deepEqual(
    picked3d.map((v: { sha256: string }) => v.sha256),
    views,
  );
  for (const hash of views) assert.ok(model.referenceHashes.includes(hash), hash);
});

test("pick of a normal run without --target still exits 2", async () => {
  const w = await world();
  await mkdir(join(w.dir, "empty-run"));
  const r = await cli(["pick", "--run", join(w.dir, "empty-run"), "--json"]);
  assert.equal(r.code, 2, r.stdout + r.stderr);
});
