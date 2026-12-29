import "../fixtures/env.ts";
import { bareGitTarget, gitTarget } from "../fixtures/git.ts";
import { approve, approveProfile, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { InputError } from "../../src/errors.ts";
import { loadReference } from "../../src/request.ts";
import { loadSourceReference } from "../../src/image/region.ts";
import { loadPhotos } from "../../src/turnaround.ts";
import { run } from "../../src/cli/main.ts";
import { loadExtensions } from "../../src/extensions/registry.ts";
import { DEFAULT_ROUND, requestDigest } from "../../src/runs/plan.ts";
import { defaultRoutes } from "../../src/routes.ts";
import {
  GROUPING_MAX_OUTPUT_TOKENS,
  GROUPING_PLAN_IMAGES,
  GROUPING_PLAN_PROMPT_BYTES,
} from "../../src/sheet/group.ts";
import { cli as kitCli } from "../../src/testing/index.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { readImport, writeImport } from "../../src/sheet/import.ts";
import { matteChecks } from "../../src/sheet/matte.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import {
  shelterSpec,
  syntheticBibleMd,
  syntheticWorld,
  writeStyleBible,
} from "../fixtures/synthetic.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const passingScript = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
approve(passingScript, passingScript.replace("script.ts", "reject.ts"));

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

function cli(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<Result> {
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

function noKey(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env["VERCEL_AI_GATEWAY_API_KEY"];
  return env;
}

/** Stdout must be exactly one JSON document. */
// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
function doc(result: Result): Record<string, any> {
  return JSON.parse(result.stdout);
}

async function files() {
  const world = await syntheticWorld();
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  approveProfile(world.profile, { targetDir: world.targetDir });
  const base = ["--spec", spec, "--bible", bible, "--profile", profile, "--runs", world.runsDir];
  return { world, base };
}

async function script(dir: string, body: string): Promise<string> {
  const path = join(dir, "script.mjs");
  await writeFile(path, `export default ${body};`);
  approve(path);
  return path;
}

test("--help lists every command and exits 0; a command's --help prints its usage", async () => {
  for (const flag of ["--help", "-h", "help"]) {
    const r = await cli([flag]);
    assert.equal(r.code, 0);
    for (const command of ["stage", "pick", "import", "generate-sheet", "write-families"]) {
      assert.match(r.stdout, new RegExp(`^  ${command} `, "m"));
    }
  }
  const r = await cli(["stage", "--help"]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /--dry-run/);
  // --help wins over an option it would otherwise refuse, as it did before the registry.
  const bad = await cli(["stage", "--cap", "abc", "--help"]);
  assert.equal(bad.code, 0);
  assert.match(bad.stdout, /--dry-run/);
  const v = await cli(["--version"]);
  assert.match(v.stdout, /^\d+\.\d+\.\d+/);
});

test("no command prints usage on stderr and exits 2", async () => {
  const r = await cli([]);
  assert.equal(r.code, 2);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /stage/);
});

test("an unknown command with --json is one invalid_input document", async () => {
  const r = await cli(["bogus", "--json"]);
  assert.equal(r.code, 2);
  const d = doc(r);
  assert.deepEqual(
    [d["ok"], d["exitCode"], d["command"], d["error"].code],
    [false, 2, null, "invalid_input"],
  );
  assert.match(r.stderr, /unknown command/);
});

test("pick --batch is reached with its flag anywhere after pick, as any flag", async () => {
  const r = await cli(["pick", "--json", "--batch", "missing-batch.json"]);
  assert.equal(r.code, 2);
  const d = doc(r);
  assert.equal(d["command"], "pick --batch");
  assert.match(d["error"].message, /cannot read the batch file missing-batch\.json/);
});

test("missing and malformed options are invalid_input", async () => {
  for (const args of [
    ["stage", "--json"],
    ["stage", "--json", "--nope"],
    ["pick", "--json", "--run", "x"],
  ]) {
    const r = await cli(args);
    assert.equal(r.code, 2, args.join(" "));
    assert.equal(doc(r)["error"].code, "invalid_input");
    assert.equal(doc(r)["command"], args[0]);
  }
  const { base } = await files();
  const r = await cli(["stage", ...base, "--cap", "lots", "--json"]);
  assert.equal(r.code, 2);
  assert.match(doc(r)["error"].message, /--cap/);
});

test("stage --dry-run plans without a key, a provider or writing anything", async () => {
  const { world, base } = await files();
  const r = await cli(["stage", ...base, "--dry-run", "--json"], noKey());
  assert.equal(r.code, 0, r.stderr);
  const d = doc(r);
  assert.equal(d["ok"], true);
  assert.equal(d["command"], "stage");
  assert.equal(d["dryRun"], true);
  assert.equal(d["plan"].requested, 4);
  assert.ok(!("nearMatches" in d));
  assert.ok(!("searchError" in d));
  assert.equal(d["plan"].withinCap, true);
  assert.ok(d["plan"].calls > 0 && d["plan"].estimateUsd > 0);
  assert.ok(d["plan"].perCandidate.length > 0);
  await assert.rejects(readdir(world.runsDir), { code: "ENOENT" });

  const human = await cli(["stage", ...base, "--dry-run"], noKey());
  assert.equal(human.code, 0);
  assert.match(human.stdout, /forecast/);
});

test("a dry run's text marks its run directory as not created, and --json keeps runDir", async () => {
  const { base } = await files();
  const env = noKey();
  const json = await kitCli(["stage", ...base, "--dry-run", "--json"], { env });
  assert.equal(json.code, 0, json.stderr);
  const runDir = doc(json)["runDir"] as string;
  assert.ok(runDir.endsWith(`r-${(doc(json)["digest"] as string).slice(0, 16)}`), runDir);
  const human = await kitCli(["stage", ...base, "--dry-run"], { env });
  assert.equal(human.code, 0, human.stderr);
  const lines = human.stdout.split(/\r?\n/);
  assert.ok(lines.includes(`run directory (not created) ${runDir}`), human.stdout);
  assert.ok(!lines.includes(`run directory ${runDir}`), human.stdout);
  assert.equal(existsSync(runDir), false);
});

test("a dry-run forecast over the cap is cap_refused and still carries the plan", async () => {
  const { base } = await files();
  const r = await cli(["stage", ...base, "--dry-run", "--cap", "0.01", "--json"], noKey());
  assert.equal(r.code, 3);
  const d = doc(r);
  assert.equal(d["error"].code, "cap_refused");
  assert.match(d["error"].message, /cap/);
  assert.equal(d["plan"].withinCap, false);
});

test("a full run through a provider script stages candidates", async () => {
  const { world, base } = await files();
  const r = await cli(
    ["stage", ...base, "--candidates", "2", "--provider-script", passingScript, "--json"],
    noKey(),
  );
  assert.equal(r.code, 0, r.stderr);
  const d = doc(r);
  assert.equal(d["ok"], true);
  assert.equal(d["candidates"].length, 2);
  assert.ok(d["runDir"].startsWith(world.runsDir));
  assert.match(JSON.stringify(d["candidates"][0].provenance), /scripted:/);
});

test("stage and generate-sheet read BIBLE.md, the one style bible; a JSON style bible is refused naming it", async () => {
  const { world, base } = await files();
  const md = await syntheticBibleMd(world);
  const withBible = (path: string) =>
    base.map((arg, i) => (base[i - 1] === "--bible" ? path : arg));
  // stage, end to end on BIBLE.md.
  const staged = await cli(
    ["stage", ...withBible(md), "--candidates", "1", "--provider-script", passingScript, "--json"],
    noKey(),
  );
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  assert.equal(doc(staged)["candidates"].length, 1);
  // The prompt carries the constitution: its axes and audience, as style notes.
  const record = await readFile(join(doc(staged)["runDir"], "run.json"), "utf8");
  assert.match(record, /rendering: painterly/);
  assert.match(record, /audience: all-ages/);
  // generate-sheet, end to end on BIBLE.md.
  const png = Buffer.from(
    syntheticSheet({ families: [{ name: "shelter", count: 6, facing: 1, walk: false }] }).png,
  ).toString("base64");
  const sheetScript = await script(
    world.dir,
    `{ image: () => ({ images: [{ mediaType: "image/png", bytes: Uint8Array.from(Buffer.from("${png}", "base64")) }] }),
       vision: () => ({ text: JSON.stringify({ families: [{ name: "shelter", frames: [1, 2, 3, 4, 5, 6] }] }) }) }`,
  );
  const sheet = await cli(
    [
      "generate-sheet",
      ...withBible(md),
      ...["--imports", join(world.dir, "imports"), "--provider-script", sheetScript, "--json"],
    ],
    noKey(),
  );
  assert.equal(sheet.code, 0, sheet.stdout + sheet.stderr);
  // A JSON style bible is refused before anything runs, naming BIBLE.md.
  const json = join(world.bibleDir, "bible.json");
  await writeFile(json, JSON.stringify(world.bible));
  const legacy = await cli(["stage", ...withBible(json), "--dry-run", "--json"], noKey());
  assert.equal(legacy.code, 2, legacy.stdout + legacy.stderr);
  assert.equal(doc(legacy)["error"].code, "invalid_input");
  assert.match(doc(legacy)["error"].message, /is JSON; Assetgrove reads only BIBLE\.md/);
});

test("a style bible missing a field is refused with exit 2 naming it, never a crash", async () => {
  const { world, base } = await files();
  const biblePath = base[base.indexOf("--bible") + 1] as string;
  const written = await readFile(biblePath, "utf8");
  const edited = (from: RegExp, to: string) => async () => {
    assert.match(written, from);
    await writeFile(biblePath, written.replace(from, to));
  };
  for (const [write, message] of [
    // No safe default: refused when the bible loads.
    [edited(/^version: .*\n/m, ""), /version must be a nonempty string/],
    [
      edited(/components:\n(\s*)- 0\.149\d*/, "components:\n$1- 7"),
      /palette\.swatch-0 RGB components must be 0\.\.1/,
    ],
    [edited(/- path: refs\/den\.png\n\s*role/, "- role"), /anchor\.path must be a nonempty string/],
    // A subject with no references: a request that needs them names the subject.
    [
      () => writeStyleBible(biblePath, { ...world.bible, references: [] }),
      /no reference images for subject "fern"/,
    ],
    // A request that sends the perspective sample names the missing field.
    [
      () => writeStyleBible(biblePath, { ...world.bible, perspective: undefined }),
      /names no perspective sample: set `perspective`/,
    ],
  ] as const) {
    await write();
    const r = await cli(
      ["stage", ...base, "--candidates", "1", "--provider-script", passingScript, "--json"],
      noKey(),
    );
    assert.equal(r.code, 2, `${String(message)}: ${r.stdout}${r.stderr}`);
    assert.equal(doc(r)["error"].code, "invalid_input");
    assert.match(doc(r)["error"].message, message);
  }
});

test("every candidate failing to generate is provider_error", async () => {
  const { world, base } = await files();
  const s = await script(
    world.dir,
    `{ image() { throw new Error("boom"); }, vision() { throw new Error("boom"); } }`,
  );
  const r = await cli(["stage", ...base, "--candidates", "1", "--provider-script", s, "--json"]);
  assert.equal(r.code, 4);
  assert.equal(doc(r)["error"].code, "provider_error");
});

test("a failing vision verdict without a stability entry is advisory: the candidate is staged", async () => {
  const { base } = await files();
  const r = await cli(
    [
      "stage",
      ...base,
      "--candidates",
      "1",
      "--provider-script",
      passingScript.replace("script.ts", "reject.ts"),
      "--json",
    ],
    noKey(),
  );
  // The vision checks have no measured stability entry, so their verdict filters nothing.
  assert.equal(r.code, 0, r.stderr);
  const d = doc(r);
  assert.equal(d["candidates"].length, 1);
  const identity = d["candidates"][0].reasons.find(
    (x: { check: string; source: string }) => x.check === "identity" && x.source === "vision",
  );
  assert.deepEqual([identity.passed, identity.shadow], [false, true]);
  assert.deepEqual(
    d["filtering"].find((f: { check: string }) => f.check === "identity"),
    { check: "identity", state: "advisory", cause: "no-entry" },
  );
});

test("a provider script without image and vision is invalid_input", async () => {
  const { world, base } = await files();
  const s = await script(world.dir, `{}`);
  const r = await cli(["stage", ...base, "--provider-script", s, "--dry-run", "--json"]);
  assert.equal(r.code, 2);
  assert.equal(doc(r)["error"].code, "invalid_input");
});

test("stage without a key and without a script is provider_error", async () => {
  const { base } = await files();
  const caps = { runUsd: 20, dailyUsd: 20 }; // Nano Banana 3's worst case is over the default caps
  writeSettings({
    providers: { "vercel-ai-gateway": { limit: { kind: "prepaid", usd: 50 } } },
    caps,
  });
  const r = await cli(["stage", ...base, "--json"], noKey());
  assert.equal(r.code, 4);
  assert.equal(doc(r)["error"].code, "provider_error");
  assert.match(r.stderr, /VERCEL_AI_GATEWAY_API_KEY is not set/);
});

test("pick reports a validator rejection as validator_rejected with the result", async () => {
  const { world, base } = await files();
  world.profile.validator = {
    command: [process.execPath, "-e", "console.error('nope'); process.exit(1)"],
  };
  await writeFile(join(world.dir, "profile.json"), JSON.stringify(world.profile));
  gitTarget(world.targetDir);
  approveProfile(world.profile, { targetDir: world.targetDir });
  const staged = doc(
    await cli([
      "stage",
      ...base,
      "--candidates",
      "1",
      "--provider-script",
      passingScript,
      "--json",
    ]),
  );
  const r = await cli([
    "pick",
    "--run",
    staged["runDir"],
    "--candidate",
    "c1",
    "--target",
    world.targetDir,
    "--json",
  ]);
  assert.equal(r.code, 6, r.stderr);
  const d = doc(r);
  assert.equal(d["error"].code, "validator_rejected");
  assert.equal(d["validator"].accepted, false);
});

async function cappedSheet() {
  const { base } = await files();
  return ["generate-sheet", ...base.slice(0, 6), "--dry-run", "--cap", "0.25"];
}

test("sheet-boundary includes policy in the cap verdict and displayed forecast", async () => {
  const args = await cappedSheet();
  const result = await kitCli([...args, "--json"]);
  const d = doc(result);
  assert.equal(result.code, 3);
  assert.equal(d.plan.withinCap, false);
  assert.equal(d.plan.estimateUsd, d.forecastUsd);
  assert.equal(d.error.code, "cap_refused");
  assert.equal(d.capSource, "flag");
  assert.equal(d.capUsd, 0.25);
  assert.equal(d.forecastUsd.toFixed(6), "0.250664");
  const text = await kitCli(args);
  const line = text.stdout.split(/\r?\n/).find((line) => line.includes("--cap"));
  assert.deepEqual(
    line?.match(/\$[\d.]+/g),
    [`$${d.forecastUsd.toFixed(4)}`, `$${d.capUsd.toFixed(2)}`],
    text.stdout,
  );
});

test("sheet-identity preserves the forecast, digest and refusal", async () => {
  const result = await kitCli([...(await cappedSheet()), "--json"]);
  const d = doc(result);
  assert.equal(result.code, 3);
  assert.equal(d.error.code, "cap_refused");
  assert.equal(d.forecastUsd.toFixed(6), "0.250664");
  assert.equal(
    d.digest,
    requestDigest({
      command: "generate-sheet",
      round: DEFAULT_ROUND,
      inputs: d.inputs,
      options: d.options,
      jobs: d.jobs,
      forecastUsd: d.forecastUsd,
      capUsd: 0.25,
      policyTextSha256: d.policyTextSha256,
    }),
  );
});

test("stage-total refuses when only the policy cost exceeds the cap", async () => {
  const { base } = await files();
  const args = ["stage", ...base, "--dry-run", "--json"];
  const total = doc(await kitCli(args)).forecastUsd;
  for (const [cap, ok] of [
    [total - 0.0005, false],
    [total, true],
  ] as const) {
    const result = await kitCli([...args, "--cap", String(cap)]);
    const d = doc(result);
    assert.equal(result.code, ok ? 0 : 3);
    assert.equal(d.plan.withinCap, ok);
    assert.equal(d.plan.estimateUsd, total);
    assert.equal(d.plan.perRequest.at(-1).operation, "prompt-policy");
  }
});

test("sheet-policy: generate-sheet --dry-run forecasts the sheet and grouping calls without a key", async () => {
  const { world, base } = await files();
  const r = await cli(["generate-sheet", ...base.slice(0, 6), "--dry-run", "--json"], noKey());
  assert.equal(r.code, 0, r.stderr);
  const d = doc(r);
  assert.equal(d.ok, true);
  assert.equal(d.command, "generate-sheet");
  assert.deepEqual(
    d.plan.perCall.map((c: { operation: string }) => c.operation),
    // Up to 24 sheet-blob decisions on blobs slicing cannot tell by area: an upper bound.
    ["sheet", ...Array<string>(24).fill("sheet-blob"), "vision", "prompt-policy"],
  );
  // The grouping proposal is forecast at the most a capped call within the plan's allowance can
  // cost, not at the vision route's flat estimate.
  const prices = defaultRoutes.vision.tokenPricing!;
  const grouping =
    ((GROUPING_PLAN_PROMPT_BYTES + GROUPING_PLAN_IMAGES * prices.imageTokens) *
      prices.inputUsdPerMillion +
      GROUPING_MAX_OUTPUT_TOKENS * prices.outputUsdPerMillion) /
    1e6;
  assert.equal(d.plan.calls, d.plan.perCall.length);
  const sum = d.plan.perCall.reduce(
    (n: number, c: { estimatedCostUsd: number }) => n + c.estimatedCostUsd,
    0,
  );
  assert.ok(Math.abs(sum - d.forecastUsd) < 1e-9);
  const vision = d.plan.perCall.at(-2) as { estimatedCostUsd: number };
  assert.ok(Math.abs(vision.estimatedCostUsd - grouping) < 1e-9, String(vision.estimatedCostUsd));
  assert.equal((await readdir(world.dir)).includes("imports"), false);
  const over = await cli([
    "generate-sheet",
    ...base.slice(0, 6),
    "--cap",
    "0",
    "--dry-run",
    "--json",
  ]);
  assert.equal(over.code, 3);
  assert.equal(doc(over).error.code, "cap_refused");
});

test("generate-sheet fails QA (exit 5) when the sheet holds another frame count, and keeps it", async () => {
  const { world, base } = await files();
  // The spec asks for 6 frames; the scripted model draws a 16-figure sheet.
  const png = Buffer.from(syntheticSheet().png).toString("base64");
  const provider = await script(
    world.dir,
    `{ image: () => ({ images: [{ mediaType: "image/png", bytes: Uint8Array.from(Buffer.from("${png}", "base64")) }], costUsd: 0.2 }), vision: () => ({ text: "{}" }) }`,
  );
  const imports = join(world.dir, "imports");
  const r = await cli([
    "generate-sheet",
    ...base.slice(0, 6),
    ...["--provider-script", provider, "--imports", imports, "--json"],
  ]);
  assert.equal(r.code, 5, r.stderr);
  const d = doc(r);
  assert.equal(d.error.code, "qa_found_nothing");
  assert.match(d.error.message, /found 16 figures on the sheet where 6 are asked for/);
  assert.deepEqual([d.found, d.expected, d.spentUsd], [16, 6, 0.2]);
  assert.match(d.kept, /sheet\.png$/);
  const [kept] = await readdir(imports);
  assert.deepEqual((await readdir(join(imports, kept as string))).sort(), [
    "sheet.json",
    "sheet.png",
  ]);
});

test("write-families on a missing import is one invalid_input document", async () => {
  const { world } = await files();
  const r = await cli([
    "write-families",
    ...["--import", join(world.dir, "nope"), "--target", world.targetDir, "--json"],
  ]);
  assert.equal(r.code, 2);
  const d = doc(r);
  assert.equal(d.command, "write-families");
  assert.equal(d.error.code, "invalid_input");
});

test("--help with --json is one JSON document carrying the usage", async () => {
  for (const args of [
    ["--help", "--json"],
    ["-h", "--json"],
    ["stage", "--help", "--json"],
  ]) {
    const r = await cli(args);
    assert.equal(r.code, 0, args.join(" "));
    const d = doc(r);
    assert.equal(d["ok"], true);
    assert.equal(d["exitCode"], 0);
    assert.equal(d["command"], args[0] === "stage" ? "stage" : null);
    assert.match(d["usage"], /--json|stage/);
  }
});

test("--help --json lists exactly the registry's commands, and src/cli.ts is a short entry", async () => {
  const { commands } = await import("../../src/commands/registry.ts");
  const commandNames = commands.map((c) => c.name);
  const d = doc(await cli(["--help", "--json"]));
  assert.deepEqual(d["commands"], [...commandNames]);
  for (const name of commandNames) assert.match(d["usage"], new RegExp(`^  ${name} `, "m"));
  const entry = await readFile(join(root, "src", "cli.ts"), "utf8");
  assert.ok(entry.split("\n").length < 40, "src/cli.ts is under 40 lines");
});

test("no command takes a routes file: --routes is invalid_input", async () => {
  const { world, base } = await files();
  const routes = join(world.dir, "routes.json");
  await writeFile(routes, "{}");
  for (const args of [
    ["stage", ...base, "--dry-run"],
    ["identity-check", "--bible", join(world.bibleDir, "BIBLE.md")],
  ]) {
    const r = await cli([...args, "--routes", routes, "--json"], noKey());
    assert.equal(r.code, 2, args[0]);
    assert.equal(doc(r)["error"].code, "invalid_input");
    assert.match(doc(r)["error"].message, /--routes/);
  }
});

test("import rebuilds a deleted staging directory on an identical request", async () => {
  const { world } = await files();
  const sheet = join(world.dir, "sheet.png");
  await writeFile(sheet, syntheticSheet().png);
  const args = [
    "import",
    ...["--sheet", sheet, "--profile", join(world.dir, "profile.json")],
    ...["--asset", "fern", "--tool", "synthetic", "--no-propose"],
    ...["--digital-source-type", "digitalCreation", "--imports", join(world.dir, "imports")],
    ...["--runs", world.runsDir, "--json"],
  ];
  const first = await kitCli(args);
  assert.equal(first.code, 0, first.stdout + first.stderr);
  const { importDir, frames } = doc(first);
  const bytes = await readFile(join(importDir, frames[0].file));
  assert.equal(doc(await kitCli(args)).reused, true);
  await rm(importDir, { recursive: true });
  const rebuilt = await kitCli(args);
  assert.equal(rebuilt.code, 0, rebuilt.stdout + rebuilt.stderr);
  assert.deepEqual(await readFile(join(doc(rebuilt).importDir, frames[0].file)), bytes);
});

async function legacyImport(transparent: boolean) {
  const { world } = await files();
  const image = createRaster(256, 64);
  const sheet = join(world.dir, "sheet.png");
  const profile = join(world.dir, "profile.json");
  if (!transparent) {
    for (let i = 0; i < image.data.length; i += 4) image.data.set([250, 250, 250, 255], i);
    const style = { color: { rule: "palette", palette: ["#fafafa", "#5a3c28"] } };
    await writeFile(profile, JSON.stringify({ ...world.profile, style }));
  }
  for (let c = 0; c < 4; c++)
    for (let y = 8; y < 56; y++)
      for (let x = 16; x < 48; x++) {
        const edge = Math.min(y - 8, 55 - y, x - 16, 47 - x) < (transparent ? 1 : 3);
        const rim = transparent ? 0 : 190;
        setPixel(image, x + c * 64, y, edge ? [rim, rim, rim, 255] : [90, 60, 40, 255]);
      }
  await writeFile(sheet, encodePng(image));
  const args = [
    "import",
    ...["--sheet", sheet, "--profile", profile, "--asset", "fern", "--tool", "synthetic"],
    ...["--no-propose", "--digital-source-type", "digitalCreation"],
    ...["--imports", join(world.dir, "imports"), "--runs", world.runsDir, "--json"],
  ];
  const result = await kitCli(args);
  assert.equal(result.code, transparent ? 0 : 5, result.stdout);
  const { importDir, runDir, grouping } = doc(result);
  const record = await readImport(importDir);
  // Recreate the old matte measurements and successful state written despite failed checks.
  if (transparent) {
    for (const frame of record.frames) {
      frame.quality.haloPixels = frame.quality.edgePixels;
      frame.quality.haloFraction = 1;
      frame.checks = matteChecks(frame.quality);
    }
    await writeImport(importDir, record);
  }
  const path = join(runDir, "state.json");
  const state = JSON.parse(await readFile(path, "utf8"));
  const fields = { ...record, importDir, grouping };
  const outcome = { exitCode: 0, fields, human: "" };
  await writeFile(path, JSON.stringify({ ...state, status: "finished", exitCode: 0, outcome }));
  return { args, importDir, grouping };
}

test("import refreshes legacy transparent halo failures and preserves grouping edits", async () => {
  const { args, importDir, grouping } = await legacyImport(true);
  const file = join(importDir, "grouping.json");
  const edited = JSON.stringify({ ...grouping, notes: "edited by hand" });
  await writeFile(file, edited);
  const replay = await kitCli(args);
  assert.equal(replay.code, 0, replay.stdout);
  assert.equal(doc(replay).importDir, importDir);
  const record = await readImport(importDir);
  assert.equal(record.frames.length, 4);
  assert.deepEqual(doc(replay).frames, record.frames);
  for (const frame of record.frames) {
    assert.equal(frame.quality.haloPixels, 0);
    assert.equal(frame.checks.find((c) => c.check === "halo")?.passed, true);
  }
  assert.equal(await readFile(file, "utf8"), edited);
});

test("import refuses legacy successful runs with opaque residue", async () => {
  const { args, importDir } = await legacyImport(false);
  const replay = await kitCli(args);
  assert.equal(replay.code, 5, replay.stdout);
  assert.equal(doc(replay).error.code, "qa_found_nothing");
  assert.deepEqual(
    doc(replay).failed,
    (await readImport(importDir)).frames.map((f) => ({
      frame: f.id,
      checks: f.checks.filter((c) => !c.passed),
    })),
  );
});

test("import of a sheet that is not an image is invalid_input", async () => {
  const { world } = await files();
  const sheet = join(world.dir, "sheet.png");
  await writeFile(sheet, "not a png");
  const r = await cli([
    "import",
    "--sheet",
    sheet,
    "--profile",
    join(world.dir, "profile.json"),
    "--asset",
    "fern",
    "--tool",
    "synthetic",
    "--no-propose",
    "--imports",
    join(world.dir, "imports"),
    "--json",
  ]);
  assert.equal(r.code, 2, r.stderr);
  assert.equal(doc(r)["error"].code, "invalid_input");
  assert.match(doc(r)["error"].message, /cannot decode the sheet/);
});

/** A provider script that records every call in `marker`, so a test can prove none was made. */
async function recordingScript(dir: string): Promise<{ path: string; marker: string }> {
  const path = join(dir, "recording.mjs");
  const marker = join(dir, "provider-called");
  await writeFile(
    path,
    `import { appendFileSync } from "node:fs";
const record = (kind) => { appendFileSync(${JSON.stringify(marker)}, kind + "\\n"); throw new Error("no call expected"); };
export default { image: () => record("image"), vision: () => record("vision") };`,
  );
  approve(path);
  return { path, marker };
}

const LFS_POINTER =
  "version https://git-lfs.github.com/spec/v1\n" +
  "oid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\n" +
  "size 12345\n";

test("generate-sheet refuses Git LFS pointer references as invalid_input with no provider call", async () => {
  const { world, base } = await files();
  for (const ref of ["fern-sheet.png", "fern-turnaround.png", "den.png", "perspective.png"]) {
    await writeFile(join(world.bibleDir, "refs", ref), LFS_POINTER);
  }
  await writeFile(join(world.dir, "key-pose.png"), LFS_POINTER);
  const provider = await recordingScript(world.dir);
  const r = await cli([
    "generate-sheet",
    ...base.slice(0, 6),
    ...["--provider-script", provider.path, "--imports", join(world.dir, "imports"), "--json"],
  ]);
  assert.equal(r.code, 2, r.stderr);
  const d = doc(r);
  assert.equal(d.error.code, "invalid_input");
  assert.match(d.error.message, /Git LFS pointer/);
  assert.match(d.error.message, /git lfs pull/);
  assert.equal(existsSync(provider.marker), false, "a provider call was made");
  assert.equal(existsSync(join(world.dir, "imports")), false);
});

test("a pointer reference names its file and the one command that fetches it", async () => {
  const root = bareGitTarget(realpathSync(await mkdtemp(join(tmpdir(), "lfs-pull-"))));
  await mkdir(join(root, "refs"));
  const ref = join(root, "refs", "ref.png");
  await writeFile(ref, LFS_POINTER);
  await assert.rejects(
    loadReference("refs/ref.png", "style", root),
    (error: Error) =>
      error instanceof InputError &&
      error.message.includes(ref) &&
      error.message.includes('`git lfs pull -I "refs/ref.png" -X ""`'),
  );
});

test("every image reader names a pointer file and the one command that fetches it", async () => {
  const root = bareGitTarget(realpathSync(await mkdtemp(join(tmpdir(), "lfs-pull-"))));
  await mkdir(join(root, "refs"));
  const ref = join(root, "refs", "ref.png");
  await writeFile(ref, LFS_POINTER);
  const command = '`git lfs pull -I "refs/ref.png" -X ""`';
  const named = (error: Error) =>
    error instanceof InputError && error.message.includes(ref) && error.message.includes(command);
  await assert.rejects(loadSourceReference("refs/ref.png", "--image", "anchor", root), named);
  await assert.rejects(
    loadSourceReference("refs/ref.png#xywh=0,0,1,1", "--image", "anchor", root),
    named,
  );
  await assert.rejects(loadPhotos([ref]), named);
});

test("stage refuses a reference that is not an image, naming the file, with no provider call", async () => {
  const { world, base } = await files();
  const perspective = join(world.bibleDir, "refs", "perspective.png");
  await writeFile(perspective, "not an image");
  const provider = await recordingScript(world.dir);
  const r = await cli([
    "stage",
    ...base,
    ...["--candidates", "2", "--provider-script", provider.path, "--json"],
  ]);
  assert.equal(r.code, 2, r.stderr);
  const d = doc(r);
  assert.equal(d.error.code, "invalid_input");
  assert.ok(d.error.message.includes(perspective), d.error.message);
  assert.equal(existsSync(provider.marker), false, "a provider call was made");
});

test("run() with a non-TTY stdin builds no prompt port: an unapproved script exits 8 unasked", async () => {
  useAttended();
  const world = await syntheticWorld();
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  const copy = join(world.dir, "unapproved-script.ts");
  await copyFile(passingScript, copy);
  await writeFile(copy, `${await readFile(copy, "utf8")}\n// a copy\n`);
  let reads = 0;
  const stdin = new Readable({
    read() {
      reads++;
      this.push(null);
    },
  });
  let out = "";
  let err = "";
  const sink = (append: (text: string) => void) =>
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        append(chunk.toString("utf8"));
        done();
      },
    });
  // stderr is a terminal; stdin is not, so a person at it cannot be asked.
  const stderr = Object.assign(
    sink((t) => (err += t)),
    { isTTY: true },
  );
  const code = await run(
    [
      "stage",
      "--spec",
      spec,
      "--bible",
      bible,
      "--profile",
      profile,
      "--runs",
      world.runsDir,
      "--candidates",
      "1",
      "--provider-script",
      copy,
      "--json",
    ],
    { stdout: sink((t) => (out += t)), stderr, stdin },
  );
  assert.equal(code, 8, err);
  assert.equal(JSON.parse(out).error.code, "confirmation_required");
  assert.equal(reads, 0, "stdin was read");
  assert.ok(!err.includes("Approve?"), err);
});

test("the test kit's cli() runs in process with process.env swapped for the call and put back after, also when the command fails", async () => {
  process.env["ASSETGROVE_KIT_PROBE"] = "kept";
  const before = { ...process.env };
  const env: NodeJS.ProcessEnv = { ...process.env, ASSETGROVE_CONFIG: "relative-settings.json" };
  delete env["ASSETGROVE_KIT_PROBE"];
  try {
    const r = await kitCli(["settings", "path", "--json"], { env });
    // The run read the swapped environment: the relative settings path is refused.
    assert.equal(r.code, 2, r.stdout + r.stderr);
    assert.match(r.stdout, /relative-settings\.json/);
    assert.equal(r.signal, undefined);
    assert.deepEqual({ ...process.env }, before);
  } finally {
    delete process.env["ASSETGROVE_KIT_PROBE"];
  }
});

test("the test kit's cli() runs a call in another working directory as a child process there", async () => {
  const dir = bareGitTarget(realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-kit-cwd-"))));
  const settings = join(dir, "settings.json");
  await writeFile(
    settings,
    JSON.stringify({ format: "assetgrove-settings/2", providers: { "vercel-ai-gateway": {} } }),
  );
  const env = { ...process.env, ASSETGROVE_CONFIG: settings };
  const cwd = process.cwd();
  // From here the settings file is outside every project; from inside dir it is in one.
  const here = await kitCli(["settings", "path", "--json"], { env });
  assert.equal(here.code, 0, here.stdout + here.stderr);
  const there = await kitCli(["settings", "path", "--json"], { env, cwd: dir });
  assert.equal(there.code, 2, there.stdout + there.stderr);
  assert.equal(JSON.parse(there.stdout).error.code, "settings_invalid");
  assert.equal(process.cwd(), cwd);
});

test("a pack's context.log writes to the log loadExtensions is given, not this process's stderr", async () => {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-pack-log-")));
  const pkg = join(dir, "node_modules", "pack-log");
  await mkdir(pkg, { recursive: true });
  await writeFile(
    join(pkg, "package.json"),
    JSON.stringify({
      name: "pack-log",
      version: "1.0.0",
      type: "module",
      assetgrove: { api: 3, entry: "./index.js" },
      peerDependencies: { "@clockgrove/assetgrove": ">=0.0.0" },
    }),
  );
  await writeFile(
    join(pkg, "index.js"),
    'export default (context) => { context.log("loaded"); return { api: context.api, name: "pack-log" }; };\n',
  );
  const lines: string[] = [];
  await loadExtensions({ extensions: ["pack-log"], path: "settings.json" }, dir, (l) =>
    lines.push(l),
  );
  assert.deepEqual(lines, ["[pack-log] loaded"]);
});
