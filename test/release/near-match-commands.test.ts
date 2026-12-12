/**
 * Near matches through the plan step of plan, stage, apply and generate-sheet (issue #240, design
 * section 7.6): with a stub search slot listed, each command's `--dry-run` plan lists the pick the
 * slot returns in `nearMatches.matches` with a sheet, and plan and apply hand the slot the same reference
 * images. The real slot has its own tests in the search package.
 */
import "../fixtures/env.ts";
import { SCRIPTED_LIMIT, approve, approveProfile, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadBible, serializeBible } from "../../src/bible.ts";
import { REFUSED_VARIABLES } from "../../src/env.ts";
import { encodePng } from "../../src/image/raster.ts";
import { fixtureLibrary } from "../fixtures/library.ts";
import { bareGitTarget } from "../fixtures/git.ts";
import {
  drawSubject,
  shelterSpec,
  syntheticProfile,
  syntheticWorld,
  writeStyleBible,
} from "../fixtures/synthetic.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const cliPath = join(root, "src", "cli.ts");
const script = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
const STUB = "assetgrove-near-stub";
approve(script);

const lib = fixtureLibrary();
const temporary: string[] = [lib.dir];
after(async () => {
  await Promise.all(temporary.map((dir) => rm(dir, { recursive: true, force: true })));
});

const log = join(lib.dir, "near.log");
const pkg = join(lib.dir, "node_modules", STUB);
mkdirSync(pkg, { recursive: true });
writeFileSync(
  join(pkg, "package.json"),
  JSON.stringify({
    name: STUB,
    version: "1.0.0",
    type: "module",
    peerDependencies: { "@clockgrove/assetgrove": ">=0.2.0" },
    assetgrove: { api: 3, entry: "./index.js" },
  }),
);
writeFileSync(
  join(pkg, "index.js"),
  `import { appendFileSync } from "node:fs";
export default function extension() {
  return {
    api: 3,
    name: "near-stub",
    search: {
      async nearMatch(query, ctx) {
        appendFileSync(${JSON.stringify(log)}, JSON.stringify({ references: query.references.length }) + "\\n");
        const [i] = await ctx.library.list(["pick"]);
        return {
          hits: [{ address: i.address, rank: 1, score: 1, source: i.source, path: i.path, view: "",
            fields: { kind: i.kind, subject: i.subject }, sharedText: {} }],
          fresh: true, builtFrom: null,
        };
      },
      async find() { throw new Error("unused"); },
      async outliers() { return { members: 0, ranking: [] }; },
      async index() { return {}; },
      async status() { return {}; },
      async setup() { return {}; },
    },
  };
}
`,
);

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  delete env["VERCEL_AI_GATEWAY_API_KEY"];
  for (const name of REFUSED_VARIABLES) {
    delete env[name];
    delete env[name.toLowerCase()];
  }
  return env;
}

function cli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const child = execFile(
      process.execPath,
      [cliPath, ...args],
      { cwd: lib.dir, env: childEnv(), maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) =>
        done({ code: error ? (error.code as unknown as number) : 0, stdout, stderr }),
    );
    child.stdin?.end();
  });
}

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;

async function dryRun(args: string[]): Promise<Doc> {
  const run = await cli([...args, "--provider-script", script, "--dry-run", "--json"]);
  assert.equal(run.code, 0, `${args[0]}: ${run.stdout}${run.stderr}`);
  return JSON.parse(run.stdout) as Doc;
}

function listsThePick(name: string, d: Doc): void {
  const near = d["nearMatches"];
  assert.equal(near?.searched, true, `${name} searched`);
  assert.ok(near.libraryCount >= near.considered && near.considered > 0, name);
  assert.equal(near.matches.length, 1, `${name} matches`);
  assert.match(near.matches[0].address, /^asset:\/\/test-grove\//, name);
  assert.ok(near.sheet && existsSync(near.sheet), `${name} sheet`);
  assert.equal(d["searchError"], undefined, name);
}

test("the plan step of plan, stage, apply and generate-sheet lists the near match the slot returns", async () => {
  writeSettings({
    providers: { scripted: { limit: { ...SCRIPTED_LIMIT } } },
    extensions: [STUB],
    search: {
      embedder: "scripted",
      model: "siglip2-base",
      candidates: true,
      nearMatch: true,
      folders: [],
    },
  });
  const world = await syntheticWorld();
  temporary.push(world.dir);
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  writeFileSync(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  writeFileSync(profile, JSON.stringify(world.profile));
  approveProfile(world.profile, { targetDir: world.targetDir });
  const files = ["--spec", spec, "--bible", bible, "--profile", profile];
  const runs = ["--runs", world.runsDir];

  writeFileSync(log, "");
  const stage = await dryRun(["stage", ...files, ...runs]);
  listsThePick("stage", stage);
  const sheet = await dryRun(["generate-sheet", ...files, ...runs]);
  listsThePick("generate-sheet", sheet);

  // plan and apply: a still spec with a key pose, a bible from init that locks its subject's
  // identity and carries style anchors, and the saved plan apply reads.
  const dir = join(world.dir, "plan");
  mkdirSync(dir);
  bareGitTarget(join(dir, "bible"));
  const init = await cli([
    ...["init", "--directory", join(dir, "bible"), "--world", "Synthetic Grove"],
    ...["--profile-preset", "sprite-32", "--style-preset", "flat-cartoon-kids", "--json"],
  ]);
  assert.equal(init.code, 0, init.stderr);
  const planBible = (JSON.parse(init.stdout).files as { path: string; role: string }[]).find(
    (f) => f.role === "bible",
  )!.path;
  const pngBytes = encodePng(drawSubject(96));
  const bibleDoc = await loadBible(planBible);
  for (const name of ["icon-turn.png", "anchor.png", "avoid.png"])
    writeFileSync(join(bibleDoc.dir, name), pngBytes);
  writeFileSync(join(dir, "icon-pose.png"), pngBytes);
  bibleDoc.data.referenceLicense = "NOASSERTION";
  bibleDoc.data.identities["icon"] = {
    version: "1",
    approved: true,
    turnaround: "icon-turn.png",
    signatureFeatures: ["round face"],
    proportions: "round",
    palette: ["#292433"],
  };
  bibleDoc.data.anchors.positive = [{ path: "anchor.png", role: "style" }];
  bibleDoc.data.anchors.negative = [{ path: "avoid.png", role: "avoid" }];
  writeFileSync(planBible, serializeBible(bibleDoc.data, bibleDoc.prose));
  const planSpec = join(dir, "still-spec.json");
  const planProfile = join(dir, "plan-profile.json");
  const out = join(dir, "plan.json");
  writeFileSync(
    planSpec,
    JSON.stringify({
      kind: "still",
      assetId: "icon",
      subject: "icon",
      animationFamily: "still",
      keyPose: "icon-pose.png",
    }),
  );
  writeFileSync(planProfile, JSON.stringify(syntheticProfile()));
  const planFlags = [
    ...["--spec", planSpec, "--bible", planBible, "--profile", planProfile],
    ...["--out", out, "--runs", join(dir, "runs")],
  ];
  const plan = await dryRun(["plan", ...planFlags]);
  listsThePick("plan", plan);
  // Saving the plan needs a compiler answer: a script of its own that answers like a passing model.
  const saver = join(dir, "saver.mjs");
  const synthetic = fileURLToPath(new URL("../fixtures/synthetic.ts", import.meta.url));
  const raster = fileURLToPath(new URL("../../src/image/raster.ts", import.meta.url));
  writeFileSync(
    saver,
    `import { pathToFileURL } from 'node:url';
const { drawSubject } = await import(pathToFileURL(${JSON.stringify(synthetic)}));
const { encodePng } = await import(pathToFileURL(${JSON.stringify(raster)}));
const checks = ['transparency','frame-count','identity','perspective','style'].map(check => ({check, passed: true, reason: 'scripted match'}));
export default {
  image() { return {images:[{mediaType:'image/png',bytes:encodePng(drawSubject(96))}]}; },
  vision() { return {text: JSON.stringify({prompt:'A friendly round icon, flat cel shading.',negativePrompt:'No text.',violations:[],clamps:[],styleScore:1,passed:true,reason:'scripted match',checks})}; },
};`,
  );
  approve(saver);
  const saved = await cli(["plan", ...planFlags, "--provider-script", saver, "--json"]);
  assert.equal(saved.code, 0, saved.stderr);
  const apply = await dryRun(["apply", out, "--out", join(dir, "apply-runs")]);
  listsThePick("apply", apply);

  // The request's own references reach the slot. stage and generate-sheet: the JSON bible's two
  // references tagged "fern" and the key pose, not the den prop or the perspective sample. plan
  // (dry run, then saved) and apply: the identity turnaround and the key pose, not the anchors.
  const counts = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((l) => (JSON.parse(l) as { references: number }).references);
  assert.deepEqual(counts, [3, 3, 2, 2, 2]);
});
