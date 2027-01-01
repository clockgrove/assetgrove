import { isolatedCli } from "../fixtures/isolated-cli.ts";
import "../fixtures/env.ts";
import { checkStyles, json, run, styles } from "../fixtures/style-slots.ts";
import { approveProfile, declareLimit, useAttended } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { flipRaster, handednessVerdict, judgeHandedness } from "../../src/animation/handedness.ts";
import { createRaster, decodePng, encodePng, opaqueBox, setPixel } from "../../src/image/raster.ts";
import { promptPolicyPrompt } from "../../src/policy/model.ts";
import { collectPromptParts } from "../../src/policy/text.ts";
import { facingLines } from "../../src/sheet/generate.ts";
import type { StabilityEntry } from "../../src/qa/stability.ts";
import { defaultRoutes } from "../../src/routes.ts";
import type { Route } from "../../src/routes.ts";
import { parseCard } from "../../src/library/card.ts";
import { libraryConfig, scanLibrary } from "../../src/library/write.ts";
import {
  DIGITAL_SOURCE_TYPES,
  embedDigitalSourceType,
  readDigitalSourceType,
} from "../../src/metadata.ts";
import { cli } from "../../src/testing/cli.ts";
import { approve, HEADLESS_OPERATOR } from "../fixtures/env.ts";
import { OVERLAP_TIMEOUT, assertSerialOrder, overlap, overlapCaller } from "../fixtures/overlap.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";
import { markLocal } from "../fixtures/local-mark.ts";
import { BUILTIN_TEMPLATES } from "../../src/animation/templates.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

isolatedCli();

/**
 * A library holding fern's walk in the given facings (each strip 4 frames of 32px, its provenance
 * beside it unless `provenance` is false), a profile that sets four facings and the command's arguments.
 */
async function world(facings = ["east"], provenance = true, oneShot = false) {
  const w = await syntheticWorld();
  const profile = {
    ...w.profile,
    animation: {
      facings: { set: "four" },
      ...(oneShot && {
        templates: [
          { ...BUILTIN_TEMPLATES.find((t) => t.name === "idle")!, name: "settle", loop: false },
        ],
      }),
    },
  };
  const root = libraryConfig(profile, w.targetDir).root;
  await mkdir(root, { recursive: true });
  const strip = createRaster(128, 32);
  for (let f = 0; f < 4; f++)
    for (let y = 8; y < 28; y++)
      for (let x = 6; x < 14 + f * 2; x++) setPixel(strip, f * 32 + x, y, [200, 40, 40, 255]);
  const bytes = encodePng(strip);
  for (const facing of facings) {
    const id = `fern-walk-${facing}`;
    await writeFile(join(root, `${id}.png`), bytes);
    if (provenance)
      await writeFile(
        join(root, `${id}.png.provenance.json`),
        JSON.stringify({
          digitalSourceType: DIGITAL_SOURCE_TYPES.human,
          parameters: { frame: { width: 32, height: 32 }, frameCount: 4 },
        }),
      );
    await writeFile(
      join(root, `${id}.md`),
      `---\nformat: assetgrove-card/1\ntype: Game Asset\ntitle: Fern walk ${facing}\nkind: sprite-strip\nsubject: fern\nanimationFamily: walk-${facing}\naction: walk\nfacing: ${facing}\nresource: ${id}.png\n---\n`,
    );
  }
  const files = {
    spec: join(w.dir, "spec.json"),
    bible: await syntheticBibleMd(w),
    profile: join(w.dir, "profile.json"),
  };
  await writeFile(
    files.spec,
    JSON.stringify({
      kind: "sprite-strip",
      assetId: "fern",
      action: "walk",
      template: oneShot ? "settle" : "none",
      frames: { count: 6 },
    }),
  );
  await writeFile(files.profile, JSON.stringify(profile));
  approveProfile(profile, { targetDir: w.targetDir });
  const inputs = ["--spec", files.spec, "--bible", files.bible, "--profile", files.profile];
  const imports = ["--imports", join(w.dir, "imports")];
  const target = ["fill-facings", "--target", w.targetDir];
  const args = [...target, ...inputs, "--runs", w.runsDir, ...imports];
  return { w, args, sheetArgs: ["generate-sheet", ...inputs, ...imports], files };
}

const sheet = (count: number) =>
  Buffer.from(
    syntheticSheet({ columns: count, families: [{ name: "walk", count, facing: 1, walk: false }] })
      .png,
  ).toString("base64");
const png = sheet(6);

/**
 * A provider script whose image calls answer with `sheets` in turn (base64 PNGs) and log each
 * prompt and reference count to `log`; its grouping names the six frames.
 */
async function script(
  dir: string,
  sheets: string[],
  log: string,
  families: object[] = [{ name: "walk", frames: [1, 2, 3, 4, 5, 6] }],
  /** Sheets by the text their prompt holds; directions run at once, so their order is not fixed. */
  byPrompt: Record<string, string> = {},
) {
  const path = join(dir, "script.mjs");
  await writeFile(
    path,
    `import { appendFileSync } from "node:fs";
     const sheets = ${JSON.stringify(sheets)}, byPrompt = ${JSON.stringify(byPrompt)}; let n = 0;
     export default {
       image: (r) => {
         appendFileSync(${JSON.stringify(log)}, JSON.stringify({ prompt: r.prompt, references: r.references.length }) + "\\n");
         const named = Object.keys(byPrompt).find((text) => r.prompt.includes(text));
         const sheet = named === undefined ? sheets[n++ % sheets.length] : byPrompt[named];
         return { images: [{ mediaType: "image/png", bytes: Uint8Array.from(Buffer.from(sheet, "base64")) }] };
       },
       vision: () => ({ text: ${JSON.stringify(JSON.stringify({ families }))} }) };`,
  );
  approve(path);
  return path;
}

test("fill-facings refuses a top-level family template value before generation", async () => {
  const { w, args, files } = await world(["east", "west", "south"]);
  const profile = await json(files.profile);
  profile.manifest.region = "{{spec.region?}}";
  await writeFile(files.profile, JSON.stringify(profile));
  approveProfile(profile, { targetDir: w.targetDir });
  await writeFile(files.spec, JSON.stringify({ ...(await json(files.spec)), region: "north" }));
  const log = join(w.dir, "image-calls.jsonl");
  const path = await script(w.dir, [png], log);
  const result = await cli([...args, "--provider-script", path]);
  assert.equal(result.code, 2, result.stderr);
  assert.ok(result.stderr.includes("region") && result.stderr.includes("fields"), result.stderr);
  await assert.rejects(readFile(log), { code: "ENOENT" });
});

test("fill-facings sends a one-shot direction ending in the final pose", async () => {
  const { w, args } = await world(["east", "west", "south"], true, true);
  const log = join(w.dir, "image-calls.jsonl");
  const path = await script(w.dir, [png], log);
  const r = await cli([...args, "--provider-script", path, "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const { prompt } = JSON.parse(await readFile(log, "utf8"));
  const { motionEnding } = await import("../../src/sheet/generate.ts");
  const { imports } = JSON.parse(r.stdout);
  assert.equal(imports.length, 1);
  assert.equal(imports[0].facing, "north");
  assert.equal(imports[0].how, "generate");
  assert.ok(prompt.includes(motionEnding(false, "sheet")));
  assert.ok(!prompt.includes(motionEnding(true, "sheet")));
});

test("fill-facings --dry-run mirrors the west of the east that exists, generates north and south and spends nothing", async () => {
  const bare = await world(["east"], false);
  const refused = await cli([...bare.args, "--dry-run", "--json"]);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stdout + refused.stderr, /fern-walk-east.*declares no digital source type/);
  const { w, args } = await world();
  const r = await cli([...args, "--dry-run", "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  assert.deepEqual(
    d.steps.map((s: { facing: string; how: string; from?: { assetId: string } }) => [
      s.facing,
      s.how,
      s.from?.assetId,
    ]),
    [
      ["north", "generate", undefined],
      ["south", "generate", undefined],
      ["west", "mirror", "fern-walk-east"],
    ],
  );
  assert.equal(d.plan.sheets, 2);
  assert.equal(d.plan.estimateUsd, d.forecastUsd);
  const low = await cli([...args, "--dry-run", "--json", "--cap", String(d.forecastUsd - 0.0005)]);
  assert.equal(low.code, 3);
  assert.equal(JSON.parse(low.stdout).plan.withinCap, false);
  assert.equal(
    d.plan.perCall.filter((c: { operation: string }) => c.operation === "sheet").length,
    2,
  );
  assert.equal((await readdir(w.dir)).includes("imports"), false);
});

test("fill-facings generates each missing direction and imports the west as a mirror of the library's east", async () => {
  const { w, args } = await world();
  const path = join(w.dir, "script.mjs");
  await writeFile(
    path,
    `export default { image: () => ({ images: [{ mediaType: "image/png", bytes: Uint8Array.from(Buffer.from("${png}", "base64")) }] }),
       vision: () => ({ text: JSON.stringify({ families: [{ name: "walk", frames: [1, 2, 3, 4, 5, 6] }] }) }) };`,
  );
  approve(path);
  const r = await cli([...args, "--provider-script", path, "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  const made = d.imports as { facing: string; how: string; importDir: string }[];
  assert.deepEqual(
    made.map((i) => [i.facing, i.how]),
    [
      ["west", "mirror"],
      ["north", "generate"],
      ["south", "generate"],
    ],
  );
  const west = JSON.parse(
    await readFile(join(made[0]?.importDir as string, "grouping.json"), "utf8"),
  );
  assert.deepEqual(
    west.families.map((f: { facing: string; name: string; template: string }) => [
      f.facing,
      f.name,
      f.template,
    ]),
    [["west", "walk-west", "none"]],
  );
});

for (const command of ["fill-facings", "generate-sheet"]) {
  for (const perspective of [false, true])
    test(`${command} excludes the subject${perspective ? " and perspective" : ""} before filling style slots`, async () => {
      const { w, args, files, sheetArgs } = await world(["north", "south"]);
      const { hashes } = await styles(w, "png", true);
      if (perspective)
        await copyFile(join(w.bibleDir, "a.png"), join(w.bibleDir, "refs/perspective.png"));
      const spec = await json(files.spec);
      if (command === "generate-sheet") spec.animationFamily = "walk";
      // Sheets use perspective but never send a composition as a layout. It can still supply style.
      if (perspective)
        spec.composition = {
          image: "bible/b.png",
          landmarks: [{ name: "gate", x: 32, y: 32, tolerance: 20 }],
        };
      await writeFile(files.spec, JSON.stringify(spec));
      const base = command === "generate-sheet" ? sheetArgs : args;
      const flags = [...base, "--provider-script", await script(w.dir, [png], join(w.dir, "log"))];
      const dry = await run(...flags, "--dry-run");
      const result = await run(...flags);
      const dir = result.importDir ?? result.imports[0].importDir;
      const { generation } = await json(join(dir, "import.json"));
      checkStyles(
        dry.styleReferences,
        generation.calls,
        "sheet",
        perspective ? hashes.slice(1) : hashes,
      );
    });
}

test("fill-facings mirrors a direction it generates in the same request, and sends the existing directions and the style references", async () => {
  const { w, args } = await world(["north", "south"]);
  // A style reference in the bible goes on each generated facing's sheet call.
  await writeFile(join(w.bibleDir, "style.png"), encodePng(createRaster(16, 16)));
  await syntheticBibleMd(w, (b) => {
    b.anchors.positive.push({ path: "style.png", role: "style" });
    b.styleReferences = [{ anchor: "style.png", rights: "own" }];
  });
  const log = join(w.dir, "image-calls.jsonl");
  const r = await cli([...args, "--provider-script", await script(w.dir, [png], log), "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const made = JSON.parse(r.stdout).imports as { facing: string; how: string; importDir: string }[];
  assert.deepEqual(
    made.map((i) => [i.facing, i.how]),
    [
      ["east", "generate"],
      ["west", "mirror"],
    ],
  );
  assert.equal(made[1]?.importDir, made[0]?.importDir);
  const grouping = JSON.parse(
    await readFile(join(made[0]?.importDir as string, "grouping.json"), "utf8"),
  );
  assert.deepEqual(grouping.families.at(-1), {
    name: "walk-west",
    mirrorOf: "walk",
    action: "walk",
    facing: "west",
    reason: "The horizontal mirror of the generated walk facing east, each frame flipped in place.",
    template: "none",
  });
  const [call] = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.match(
    call.prompt,
    /Existing direction \(existing direction north\) of the same character/,
  );
  assert.match(
    call.prompt,
    /Existing direction \(existing direction south\) of the same character/,
  );
  assert.match(call.prompt, /facing east/);
  assert.match(call.prompt, /Style reference, the game's approved art/);
});

const HELD = `import { readFileSync } from "node:fs";
const data = JSON.parse(readFileSync(import.meta.filename + ".json", "utf8"));
const { hold } = await import(data.overlap);
const bytes = Uint8Array.from(Buffer.from(data.png, "base64"));
export default { image: hold(() => ({ images: [{ mediaType: "image/png", bytes }], ...("costUsd" in data && { costUsd: data.costUsd }) })),
  vision: () => ({ text: JSON.stringify({ families: [{ name: "walk", frames: [1, 2, 3, 4, 5, 6] }] }) }) };`;

/** A script whose sheets are held until `overlap.expect`'s count are in flight, each at `costUsd`;
 * its text is the fixed HELD, which reads its data from `<module>.json` beside it. */
async function heldScript(dir: string, costUsd?: number) {
  const path = join(dir, "script.mjs");
  const overlap = pathToFileURL(join(import.meta.dirname, "../fixtures/overlap.ts")).href;
  await writeFile(`${path}.json`, JSON.stringify({ overlap, png, costUsd }));
  await writeFile(path, HELD);
  approve(path);
  return path;
}

test(
  "fill-facings sends its directions' sheets at once, in order, each keeping its own record",
  OVERLAP_TIMEOUT,
  async () => {
    const { w, args } = await world();
    overlap.expect(2);
    const r = await cli([...args, "--provider-script", await heldScript(w.dir), "--json"]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(overlap.peak, 2);
    const d = JSON.parse(r.stdout);
    const shown = d.imports.map((i: { facing: string; how: string }) => `${i.facing} ${i.how}`);
    assert.deepEqual(shown, ["west mirror", "north generate", "south generate"]);
    // Each import records its own sheet call, not the other direction's.
    for (const i of d.imports.filter((i: { how: string }) => i.how === "generate")) {
      const record = JSON.parse(await readFile(join(i.importDir, "import.json"), "utf8"));
      const sheets = record.generation.calls.flatMap((c: { operation: string; prompt: string }) =>
        c.operation === "sheet" ? [c.prompt.includes(`facing ${i.facing}`)] : [],
      );
      assert.deepEqual(sheets, [true]);
    }
  },
);

test("fill-facings directions share one Budget", OVERLAP_TIMEOUT, async () => {
  const { w, args } = await world();
  const cap = JSON.parse((await cli([...args, "--dry-run", "--json"])).stdout).plan.estimateUsd;
  // Both sheets settle at 0.6 of a cap that fits the forecast: one Budget leaves no grouping room.
  const path = await heldScript(w.dir, (cap + 0.01) * 0.6);
  overlap.expect(2);
  const r = await cli([...args, "--provider-script", path, "--cap", `${cap + 0.01}`, "--json"]);
  assert.equal(r.code, 5, r.stdout + r.stderr);
  const failed = JSON.parse(r.stdout).imports.map((i: { failed?: string }) => !!i.failed);
  assert.deepEqual(failed, [false, true, true], r.stdout);
  // Each sheet's overrun is in the run's output, with its model and settled amount.
  const settled = `$${((cap + 0.01) * 0.6).toFixed(4)}`;
  const lines = r.stderr.split("\n").filter((l) => l.startsWith("overrun:"));
  assert.equal(
    lines.filter((l) => l.includes("gemini-nano-banana-3") && l.includes(settled)).length,
    2,
  );
});

test("a mirror the grouping model proposed for a generated direction is replaced by the one fill-facings adds", async () => {
  const grouping = await proposedGrouping([
    { name: "walk", frames: [1, 2, 3, 4, 5, 6] },
    { name: "walk-left", mirrorOf: "walk" },
  ]);
  assert.deepEqual(
    grouping.families.map((f: { name: string; mirrorOf?: string }) => [f.name, f.mirrorOf]),
    [
      ["walk", undefined],
      ["walk-west", "walk"],
    ],
  );
});

async function proposedGrouping(families: object[]) {
  const { w, args } = await world(["north", "south"]);
  const log = join(w.dir, "image-calls.jsonl");
  const path = await script(w.dir, [png], log, families);
  const r = await cli([...args, "--provider-script", path, "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const [made] = JSON.parse(r.stdout).imports as { importDir: string }[];
  return JSON.parse(await readFile(join(made?.importDir as string, "grouping.json"), "utf8"));
}

test("multi-source-mirror keeps the facing spec choice before grouping confirmation", async () => {
  const g = await proposedGrouping([
    { name: "walk", frames: [1, 2, 3, 4, 5] },
    { name: "turn", frames: [6] },
  ]);
  assert.equal(g.families.find((f: { name: string }) => f.name === "walk-west").template, "none");
});

test("a generated sheet's only family named for its mirror's facing is renamed to the source's, and a dropped family's frames are unassigned", async () => {
  const fill = async (families: object[]) => {
    const g = await proposedGrouping(families);
    return {
      families: g.families.map((f: { name: string; mirrorOf?: string; frames?: number[] }) => [
        f.name,
        f.mirrorOf,
        f.frames,
      ]),
      unassigned: g.unassigned,
    };
  };
  // The grouping model named the east sheet's only family for the mirror's facing.
  assert.deepEqual(await fill([{ name: "walk-west", frames: [1, 2, 3, 4, 5, 6] }]), {
    families: [
      ["walk-east", undefined, [1, 2, 3, 4, 5, 6]],
      ["walk-west", "walk-east", undefined],
    ],
    unassigned: [],
  });
  // A second family of its own named for the mirror's facing is dropped, its frames unassigned.
  assert.deepEqual(
    await fill([
      { name: "walk", frames: [1, 2, 3, 4] },
      { name: "walk-west", frames: [5, 6] },
    ]),
    {
      families: [
        ["walk", undefined, [1, 2, 3, 4]],
        ["walk-west", "walk", undefined],
      ],
      unassigned: [5, 6],
    },
  );
});

test("fill-facings lists a direction whose sheet does not slice as failed with its spend, runs the others and exits 5", async () => {
  const { w, args } = await world();
  const log = join(w.dir, "image-calls.jsonl");
  const path = await script(w.dir, [png], log, undefined, { "facing south": sheet(4) });
  const r = await cli([...args, "--provider-script", path, "--json"]);
  assert.equal(r.code, 5, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  const made = d.imports as { facing: string; how: string; failed?: string; spentUsd?: number }[];
  assert.deepEqual(
    made.map((i) => [i.facing, i.how, i.failed !== undefined]),
    [
      ["west", "mirror", false],
      ["north", "generate", false],
      ["south", "generate", true],
    ],
  );
  assert.match(made[2]?.failed as string, /slicing found 4 figures/);
  assert.equal(typeof made[2]?.spentUsd, "number");
});

async function swordLock(w: Awaited<ReturnType<typeof syntheticWorld>>) {
  await syntheticBibleMd(w, (b) => {
    b.identities = {
      fern: {
        version: "1",
        approved: true,
        turnaround: "refs/fern-turnaround.png",
        references: ["refs/den.png"],
        signatureFeatures: ["long ears"],
        proportions: "small body",
        palette: ["#292433"],
        sidedFeatures: [{ feature: "sword", side: "right" }],
      },
    };
  });
}

/** `world(facings)` whose lock gives fern a sword on its right, and a script whose `decide` is `decide`. */
async function sidedWorld(facings: string[], decide: string) {
  const { w, args } = await world(facings);
  await swordLock(w);
  const path = join(w.dir, "script.mjs");
  await writeFile(
    path,
    `import { appendFileSync } from "node:fs";
     export default { image: () => ({ images: [{ mediaType: "image/png", bytes: Uint8Array.from(Buffer.from("${png}", "base64")) }] }),
       vision: () => ({ text: JSON.stringify({ families: [{ name: "walk", frames: [1, 2, 3, 4, 5, 6] }] }) }),
       decide: ${decide} };`,
  );
  approve(path);
  return { w, args: [...args, ...["--identity-mode", "off", "--provider-script", path, "--json"]] };
}

test("fill-facings judges each generated direction's handedness without saying the locked side, and fails a mirror naming the swapped feature", async () => {
  const { w, args } = await sidedWorld(
    ["east"],
    `(r) => { appendFileSync(new URL("decide.jsonl", import.meta.url), JSON.stringify({ prompt: r.prompt }) + "\\n");
       return { answer: { type: "choice", choice: r.prompt.includes("facing north") ? "left" : "right" } }; }`,
  );
  const r = await cli(args);
  assert.equal(r.code, 5, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  const made = Object.fromEntries(
    d.imports.map((i: { facing: string }) => [i.facing, i]),
  ) as Record<
    string,
    {
      failed?: string;
      handedness: { passed: boolean; shadow?: true; source: string; reason: string }[];
    }
  >;
  // The mirror of east swaps fern's sides: it fails, naming the sword, with no model asked.
  assert.match(made["west"]?.failed as string, /^handedness: .*sword.*generateFacings/);
  assert.deepEqual(
    made["west"]?.handedness.map((h) => [h.source, h.passed, h.shadow]),
    [["deterministic", false, undefined]],
  );
  // A generated direction's swap is named too, advisory until a stability entry qualifies.
  assert.equal(made["north"]?.failed, undefined);
  assert.equal(made["north"]?.handedness[0]?.passed, false);
  assert.equal(made["north"]?.handedness[0]?.shadow, true);
  assert.match(made["north"]?.handedness[0]?.reason as string, /sword/);
  assert.equal(made["south"]?.handedness[0]?.passed, true);
  assert.deepEqual(d.filtering, [{ check: "handedness", state: "advisory", cause: "no-entry" }]);
  const prompts = (await readFile(join(w.dir, "decide.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).prompt as string);
  assert.deepEqual(
    prompts.map((p) => /facing (\w+)/.exec(p)?.[1]),
    ["north", "south"],
  );
  // The prompt never says which side the lock expects.
  for (const p of prompts) assert.doesNotMatch(p, /lock|right side|own right/);
});

test("fill-facings fails a mirror of a direction it generates without asking a model, and keeps a direction whose check failed", async () => {
  const { w, args } = await sidedWorld(
    [],
    `(r) => { const m = r.prompt.match(/facing (\\w+)/); appendFileSync(new URL("decide.jsonl", import.meta.url), JSON.stringify({ facing: m[1] }) + "\\n");
       if (m[1] === "north") throw new Error("decider down"); return { answer: { type: "choice", choice: "right" } }; }`,
  );
  const r = await cli(args);
  assert.equal(r.code, 5, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  const north = d.imports.find((i: { facing: string }) => i.facing === "north");
  assert.equal(typeof north.importDir, "string");
  assert.match(north.handedness.notJudged, /decider down/);
  const west = d.imports.find((i: { facing: string }) => i.facing === "west");
  assert.match(west.failed, /mirrors east.*sword the lock puts on its right would be on its left/);
  const asked = (await readFile(join(w.dir, "decide.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).facing);
  assert.deepEqual(asked.sort(), ["east", "north", "south"]);
  // The east import keeps no mirror family for the failed west.
  const east = d.imports.find((i: { facing: string }) => i.facing === "east");
  const grouping = JSON.parse(await readFile(join(east.importDir, "grouping.json"), "utf8"));
  assert.deepEqual(
    grouping.families.map((f: { name: string }) => f.name),
    ["walk"],
  );
});

test("handedness: features are judged at once, in order", OVERLAP_TIMEOUT, async () => {
  const seen = ["left", "hidden", "right"];
  const answer = (i: number) => ({ type: "choice", choice: seen[i] });
  const { provider, call, overlap } = overlapCaller(answer, 3);
  const features = ["sword", "shield", "cape"].map((feature) => ({ feature, side: "right" }));
  const turnaround = { role: "t", path: "t", mediaType: "", bytes: new Uint8Array(), sha256: "" };
  const options = { subject: "fern", facing: "east", turnaround, candidate: createRaster(8, 8) };
  const reasons = await judgeHandedness(call, { ...options, features } as never);
  const verdicts = reasons.map((r) => `${r.reason.split(" ")[1]} ${r.passed}`);
  assert.deepEqual(verdicts, ["sword false", "shield true", "cape true"]);
  assertSerialOrder(provider, call.records, overlap, 3);
});

test("a handedness reason fails its direction, naming the feature, once a stability entry qualifies", () => {
  const swapped = [
    {
      check: "handedness",
      source: "decision" as const,
      passed: false,
      reason: "the sword is on the character's left",
    },
  ];
  const entry: StabilityEntry = {
    checkId: "handedness",
    version: "2",
    model: (defaultRoutes.handedness as Route).model,
    ...{ cases: 30, passCases: 15, failCases: 15, falsePasses: 0, falseFails: 0, repeats: 3 },
    ...{
      agreement: 0.95,
      measuredAt: "2026-12-04T00:00:00.000Z",
      measuredBy: "a synthetic fixture",
    },
    labelledSetSha256: "0".repeat(64),
  };
  assert.match(handednessVerdict(swapped, defaultRoutes).advisory[0] as string, /sword/);
  const filtered = handednessVerdict(swapped, defaultRoutes, [entry]);
  assert.match(filtered.failure as string, /^handedness: the sword/);
  assert.deepEqual(filtered.filtering, [{ check: "handedness", state: "filtering" }]);
});

const CAMERA = { projection: "parallel", yawDeg: 0, elevationDeg: 0, pixelsPerUnit: 10 };

/**
 * An empty four-facing library and fern as a rigged box (2.1 x 3 x 1 units unless `extents` says)
 * with a block on its front (+z), rendered into 32x40 frames at `camera`; the spec names the model.
 */
async function renderWorld(
  options: {
    extents?: [number, number, number];
    generateFacings?: string[];
    camera?: Record<string, unknown> | null;
    clip?: string;
    declared?: boolean;
  } = {},
) {
  const { w, args } = await world([]);
  const specPath = args[args.indexOf("--spec") + 1] as string;
  const profilePath = args[args.indexOf("--profile") + 1] as string;
  const model = syntheticCharacter({
    extents: options.extents ?? [2.1, 3, 1],
    marker: { centre: [0.3, 2, 0.65], extents: [0.4, 0.4, 0.3] },
    clips: [{ name: options.clip ?? "walk", durationS: 0.4, loopClosed: true }],
  });
  // The model is the families' editable source, so it lives in the library.
  const modelPath = join(libraryConfig(w.profile, w.targetDir).root, "fern.glb");
  await mkdir(dirname(modelPath), { recursive: true });
  await writeFile(modelPath, model);
  const spec = {
    kind: "sprite-strip",
    assetId: "fern",
    action: "walk",
    template: "none",
    model: relative(dirname(specPath), modelPath),
    frames: { count: 2 },
    ...(options.generateFacings && { generateFacings: options.generateFacings }),
  };
  await writeFile(specPath, JSON.stringify(spec));
  // The synthetic validator's binary-alpha and palette rules are a 2D sheet's; a render is antialiased.
  const { validator: _, ...base } = JSON.parse(await readFile(profilePath, "utf8"));
  const camera = options.camera === undefined ? CAMERA : options.camera;
  const profile = {
    ...base,
    frames: { ...base.frames, width: 32, height: 40 },
    ...(camera && { camera }),
  };
  await writeFile(profilePath, JSON.stringify(profile));
  approveProfile(profile, { targetDir: w.targetDir });
  const imports = args[args.indexOf("--imports") + 1] as string;
  const full = [
    ...args,
    ...(options.declared === false ? [] : ["--digital-source-type", "digitalCreation"]),
    "--json",
  ];
  return { w, args: full, spec, profile, model, modelPath, imports };
}

/** Which side of a figure a part sticks out on: a row reaching past the bottom row's left or right. */
function sticksOut(r: ReturnType<typeof decodePng>): "left" | "right" | "none" {
  const rows: Array<[number, number]> = [];
  for (let y = 0; y < r.height; y++) {
    let left = -1;
    let right = -1;
    for (let x = 0; x < r.width; x++)
      if ((r.data[(y * r.width + x) * 4 + 3] as number) >= 128) {
        if (left < 0) left = x;
        right = x;
      }
    if (left >= 0) rows.push([left, right]);
  }
  const [bottomLeft, bottomRight] = rows.at(-1) as [number, number];
  if (rows.some(([, right]) => right > bottomRight)) return "right";
  if (rows.some(([left]) => left < bottomLeft)) return "left";
  return "none";
}

/** Confirms an import's proposed grouping and writes it into the target, returning each family's files. */
async function writeImport(importDir: string, target: string) {
  const path = join(importDir, "grouping.json");
  const grouping = JSON.parse(await readFile(path, "utf8"));
  await writeFile(path, JSON.stringify({ ...grouping, status: "confirmed" }));
  const written = await cli([
    ...["write-families", "--import", importDir, "--target", target, "--json"],
  ]);
  assert.equal(written.code, 0, written.stdout + written.stderr);
  return JSON.parse(written.stdout).families as Array<{
    name: string;
    animation: { template?: string; templateSource: string };
    result: { mediaPath: string; manifestPath: string; provenancePath?: string };
  }>;
}

/** Equal pixels, a transparent pixel's colour ignored. */
function samePixels(a: ReturnType<typeof decodePng>, b: ReturnType<typeof decodePng>): boolean {
  if (a.width !== b.width || a.height !== b.height) return false;
  for (let i = 0; i < a.data.length; i += 4) {
    if (a.data[i + 3] !== b.data[i + 3]) return false;
    if (a.data[i + 3] !== 0)
      for (let c = 0; c < 3; c++) if (a.data[i + c] !== b.data[i + c]) return false;
  }
  return true;
}

const modelDeclaration = {
  value: DIGITAL_SOURCE_TYPES.human,
  declaredBy: `process:headless:${HEADLESS_OPERATOR}`,
};

async function modelFamilies(mode: "declared" | "embedded" | "mirror" = "declared") {
  const { w, args, modelPath, model } = await renderWorld({
    declared: mode !== "embedded",
    ...(mode !== "mirror" && { generateFacings: ["east", "west"] }),
  });
  if (mode === "embedded")
    await writeFile(
      modelPath,
      embedDigitalSourceType(model, "model/gltf-binary", DIGITAL_SOURCE_TYPES.human),
    );
  const filled = await cli(args);
  assert.equal(filled.code, 0, filled.stdout + filled.stderr);
  const imports: { how: string; importDir: string }[] = JSON.parse(filled.stdout).imports;
  const families = [];
  for (const { how, importDir } of imports) {
    if (how !== "render") continue;
    const record = JSON.parse(await readFile(join(importDir, "import.json"), "utf8"));
    for (const { result, name } of await writeImport(importDir, w.targetDir)) {
      const provenance = result.provenancePath
        ? JSON.parse(await readFile(result.provenancePath, "utf8"))
        : JSON.parse(await readFile(result.manifestPath, "utf8")).provenance.generated;
      families.push({ name, record, provenance, media: result.mediaPath });
    }
  }
  assert.equal(families.length, 4);
  return { families, root: libraryConfig(w.profile, w.targetDir).root };
}

let declared: ReturnType<typeof modelFamilies> | undefined;
const declaredModel = () => (declared ??= modelFamilies());

test("declared-model-cards attribute each rendered direction to the operator", async () => {
  const { root } = await declaredModel();
  const { cards } = scanLibrary(root);
  assert.equal(cards.length, 4);
  for (const { dir, id } of cards) {
    const path = join(dir, `${id}.md`);
    assert.deepEqual(parseCard(await readFile(path, "utf8"), path).data["origin"], {
      kind: "human-made",
      digitalSourceType: modelDeclaration.value,
      evidence: `Declared ${modelDeclaration.value} by ${modelDeclaration.declaredBy}`,
    });
  }
});

test("declared-model-provenance keeps the declaration in each import and written family", async () => {
  for (const { record, provenance } of (await declaredModel()).families) {
    assert.deepEqual(record.sourceDeclaration, modelDeclaration);
    assert.deepEqual(provenance.sourceDeclaration, modelDeclaration);
  }
});

test("declared-model-reports credit all rendered directions and resolve them for Godot", async () => {
  const { root } = await declaredModel();
  const report = JSON.parse(await readFile(join(root, "credits.report.json"), "utf8"));
  assert.equal(report.assets.length, 4);
  for (const asset of report.assets) assert.equal(asset.origin, "human-made");
  const summary = await cli(["disclosure", root, "--json"]);
  assert.equal(summary.code, 0, summary.stdout + summary.stderr);
  const { assets, godot } = JSON.parse(summary.stdout);
  assert.equal(assets, 4);
  assert.deepEqual(godot.unresolvedAssets, []);
});

test("embedded-model metadata marks the strip without a declaration", async () => {
  for (const { record, provenance, media } of (await modelFamilies("embedded")).families) {
    assert.equal(
      readDigitalSourceType(await readFile(media), "image/png"),
      DIGITAL_SOURCE_TYPES.human,
    );
    for (const data of [record, provenance]) {
      assert.equal(data.digitalSourceType, DIGITAL_SOURCE_TYPES.human);
      assert.equal(data.sourceDeclaration, undefined);
    }
  }
});

test("mirrored-model directions carry no declaration from the rendered family", async () => {
  const { families } = await modelFamilies("mirror");
  const west = families.find((f) => f.name === "walk-west");
  assert.ok(west?.provenance.parameters.mirrorOf);
  assert.equal(west.provenance.sourceDeclaration, undefined);
  assert.equal(west.provenance.origin, undefined);
});

test("fill-facings renders each generated direction at the camera turned to it, and write-families writes the render as drawn", async () => {
  const { w, args, spec, profile, model, modelPath } = await renderWorld({
    generateFacings: ["east", "west"],
  });
  const r = await cli(args);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  assert.equal(d.spentUsd, 0);
  const made = d.imports as { facing: string; how: string; importDir: string }[];
  assert.deepEqual(
    made.map((i) => [i.facing, i.how]),
    [
      ["north", "render"],
      ["east", "render"],
      ["south", "render"],
      ["west", "render"],
    ],
  );
  // The block on fern's front sticks out to the right facing east, to the left facing west, and
  // is behind the body facing north.
  const sides: Record<string, string> = {};
  for (const i of made) {
    const record = JSON.parse(await readFile(join(i.importDir, "import.json"), "utf8"));
    const file = join(i.importDir, record.frames[0].file);
    sides[i.facing] = sticksOut(decodePng(new Uint8Array(await readFile(file))));
  }
  assert.deepEqual(sides, { north: "none", east: "right", south: "none", west: "left" });

  const { renderFrames } = await import("../../src/sprite/render.ts");
  const { CORE_REGISTRY } = await import("../../src/extensions/registry.ts");
  for (const [facing, yaw] of [
    ["east", 270],
    ["north", 180],
  ] as const) {
    const i = made.find((m) => m.facing === facing) as (typeof made)[number];
    const [family] = await writeImport(i.importDir, w.targetDir);
    assert.ok(family);
    const rendered = await renderFrames({
      spec: spec as never,
      profile,
      bytes: model,
      path: modelPath,
      traits: CORE_REGISTRY,
      yawOffsetDeg: yaw,
      clip: "walk",
    });
    const strip = decodePng(new Uint8Array(await readFile(family.result.mediaPath)));
    assert.ok(samePixels(strip, rendered.strip), `${facing}: the written strip is the render`);
    const manifest = JSON.parse(await readFile(family.result.manifestPath, "utf8"));
    assert.deepEqual(manifest.anchor, rendered.groundPoint);
    const provenance = family.result.provenancePath
      ? JSON.parse(await readFile(family.result.provenancePath, "utf8"))
      : manifest.provenance.generated;
    assert.deepEqual(provenance.models, []);
    assert.equal(provenance.route, "render:parallel");
    assert.equal(provenance.parameters.commonScale, 1);
    assert.equal(provenance.parameters.camera.yawDeg, yaw);
    assert.equal(provenance.parameters.clip, "walk");
    assert.deepEqual(provenance.parameters.groundPoint, rendered.groundPoint);
    assert.equal(provenance.editableSource.sha256, rendered.modelSha);
    assert.equal(provenance.editableSource.format, "glb");
    // The import's sheet is the rendered strip, not the model.
    const { sheet } = JSON.parse(await readFile(join(i.importDir, "import.json"), "utf8"));
    assert.equal(sheet.mediaType, "image/png");
    assert.doesNotMatch(sheet.path, /\.glb$/);
  }
});

test("a mirror of a rendered direction is written as the render flipped, on the mirrored ground point", async () => {
  const { w, args } = await renderWorld();
  const r = await cli(args);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const made = JSON.parse(r.stdout).imports as { facing: string; how: string; importDir: string }[];
  const east = made.find((i) => i.facing === "east" && i.how === "render");
  assert.ok(east);
  assert.ok(made.some((i) => i.facing === "west" && i.how === "mirror"));
  const families = await writeImport(east.importDir, w.targetDir);
  const read = async (name: string) => {
    const f = families.find((x) => x.name === name) as (typeof families)[number];
    return {
      strip: decodePng(new Uint8Array(await readFile(f.result.mediaPath))),
      anchor: JSON.parse(await readFile(f.result.manifestPath, "utf8")).anchor,
    };
  };
  const right = await read("walk-east");
  const left = await read("walk-west");
  const flipped = createRaster(right.strip.width, right.strip.height);
  for (let y = 0; y < right.strip.height; y++)
    for (let x = 0; x < right.strip.width; x++) {
      const cell = x - (x % 32);
      const from = (y * right.strip.width + cell + 31 - (x - cell)) * 4;
      flipped.data.set(right.strip.data.subarray(from, from + 4), (y * right.strip.width + x) * 4);
    }
  assert.ok(samePixels(left.strip, flipped), "walk-west is walk-east flipped in place");
  assert.deepEqual(left.anchor, { x: 31 - right.anchor.x, y: right.anchor.y });
});

test("fill-facings with a model refuses, before anything is written, a profile with no camera, a model without the clip and an undeclared source type", async () => {
  for (const [options, pattern] of [
    [{ camera: null }, /declares no camera/],
    [{ clip: "idle" }, /has no clip named "walk"/],
    [{ declared: false }, /declares no digital source type/],
  ] as const) {
    const { args, imports } = await renderWorld(options);
    for (const run of [[...args, "--dry-run"], args]) {
      const r = await cli(run);
      assert.equal(r.code, 2, r.stdout + r.stderr);
      const { error } = JSON.parse(r.stdout);
      assert.equal(error.code, "invalid_input");
      assert.match(error.message, pattern);
      await assert.rejects(readdir(imports), "nothing is written");
    }
  }
});

test("fill-facings lists a direction the model does not fit as failed and renders the others (exit 5)", async () => {
  // 3.5 units wide is 35 px facing north or south, past the 32 px frame; east and west are 13.
  const { args, imports } = await renderWorld({
    extents: [3.5, 3, 1],
    generateFacings: ["east", "west"],
  });
  const plan = await cli([...args, "--dry-run"]);
  assert.equal(plan.code, 0, plan.stdout + plan.stderr);
  const p = JSON.parse(plan.stdout);
  assert.deepEqual(
    p.steps.map((s: { facing: string; how: string }) => [s.facing, s.how]),
    [
      ["north", "render"],
      ["east", "render"],
      ["south", "render"],
      ["west", "render"],
    ],
  );
  assert.equal(p.plan.sheets, 0);
  assert.equal(p.plan.renders, 4);
  const r = await cli(args);
  assert.equal(r.code, 5, r.stdout + r.stderr);
  const made = JSON.parse(r.stdout).fields?.imports ?? JSON.parse(r.stdout).imports;
  const failed = (made as Array<{ facing: string; failed?: string }>)
    .filter((i) => i.failed !== undefined)
    .map((i) => i.facing);
  assert.deepEqual(failed, ["north", "south"]);
  assert.equal((await readdir(imports)).length, 2);
});

test("fill-facings refuses to show a generated direction a strip marked local, and still mirrors one", async () => {
  const { w, args } = await world();
  const root = libraryConfig(
    { ...w.profile, animation: { facings: { set: "four" } } },
    w.targetDir,
  ).root;
  const bible = await markLocal(w.targetDir, join(root, "fern-walk-east.png"));
  const refused = await cli([...args, "--dry-run", "--json"]);
  assert.equal(refused.code, 2, refused.stdout + refused.stderr);
  const { error } = JSON.parse(refused.stdout);
  assert.equal(error.code, "invalid_input");
  assert.equal(error.localImages.length, 1);
  assert.deepEqual(error.localImages[0].from, { bible, entry: "anchors.positive[0]" });
  assert.match(error.localImages[0].route, /:sheet:/);

  // Only the west is missing: a mirror is made here and sends nothing.
  const whole = await world(["north", "east", "south"]);
  await markLocal(
    whole.w.targetDir,
    join(
      libraryConfig(
        { ...whole.w.profile, animation: { facings: { set: "four" } } },
        whole.w.targetDir,
      ).root,
      "fern-walk-east.png",
    ),
  );
  const mirrored = await cli([...whole.args, "--dry-run", "--json"]);
  assert.equal(mirrored.code, 0, mirrored.stdout + mirrored.stderr);
});

const exceptWest = ["east", "north", "south"];

async function recordedFill(facings: string[]) {
  const { w, args, files } = await world(facings);
  const log = join(w.dir, "events");
  await writeFile(log, "");
  const base = await script(w.dir, [png], join(w.dir, "images"));
  const path = join(w.dir, "record.mjs");
  await writeFile(
    path,
    `import base from ${JSON.stringify(pathToFileURL(base).href)};
    import { appendFileSync } from "node:fs";
    const note = value => appendFileSync(${JSON.stringify(log)},JSON.stringify(value)+"\\n");
    export default {
      paid:true,
      promptPolicy: r => (note(r.prompt), {answer:{type:"boolean",probability:0}}),
      image: r => (note("image"),base.image(r)),
      vision: r => (note("vision"),base.vision(r)),
      decide: () => (note("decide"), {answer:{type:"choice",choice:"right"}})
    };`,
  );
  approve(path);
  return {
    w,
    files,
    args: [...args, "--provider-script", path, "--json"],
    events: async () =>
      (await readFile(log, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}

test("offline-mirror plans no jobs and runs without confirmation", async () => {
  const { args, events } = await recordedFill(exceptWest);
  useAttended();
  const dry = await cli([...args, "--dry-run"]);
  assert.equal(dry.code, 0, dry.stdout);
  const plan = JSON.parse(dry.stdout);
  assert.deepEqual(plan.jobs, []);
  assert.equal(plan.forecastUsd, 0);
  assert.equal(plan.plan.calls, 0);
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout);
  assert.equal(JSON.parse(result.stdout).imports[0].how, "mirror");
  assert.deepEqual(await events(), []);
});

test("keyless-mirror works with the gateway configured", async () => {
  const { args } = await world(exceptWest);
  declareLimit("vercel-ai-gateway", { kind: "prepaid", usd: 5 });
  const env = { ...process.env };
  delete env["VERCEL_AI_GATEWAY_API_KEY"];
  const result = await cli([...args, "--json"], { env });
  assert.equal(result.code, 0, result.stdout);
});

test("sided-mirror names the swapped feature without a call", async () => {
  const { w, args, events } = await recordedFill(exceptWest);
  await swordLock(w);
  const result = await cli([...args, "--identity-mode", "off"]);
  assert.equal(result.code, 5, result.stdout);
  const [west] = JSON.parse(result.stdout).imports;
  assert.equal(west.facing, "west");
  assert.ok(west.failed.includes("sword"));
  assert.deepEqual(await events(), []);
  const dry = await cli([...args, "--dry-run", "--identity-mode", "off"]);
  assert.deepEqual(JSON.parse(dry.stdout).jobs, []);
});

test("mixed-budget fits two handedness decisions beside a free mirror", async () => {
  const { args } = await sidedWorld(["east"], '() => ({answer:{type:"choice",choice:"right"}})');
  const dry = await cli([...args, "--dry-run", "--cap", "0.5025"]);
  assert.equal(dry.code, 0, dry.stdout);
  const { jobs, forecastUsd } = JSON.parse(dry.stdout);
  assert.equal(jobs.find((j: { operation: string }) => j.operation === "handedness").count, 2);
  assert.equal(forecastUsd, 0.502328);
});

test("generated-policy checks the same file and direction text once before generation", async () => {
  const { args, files, events } = await recordedFill(["east", "west", "south"]);
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout);
  const spec = JSON.parse(await readFile(files.spec, "utf8"));
  const prompt = promptPolicyPrompt([
    ...(await collectPromptParts(files)),
    ...["fern", ...facingLines({ ...spec, facing: "north" })].map((text) => ({
      label: "text" as const,
      text,
    })),
  ]);
  assert.deepEqual(await events(), [prompt, "image", "vision"]);
});

test("rendered-policy plans handedness for each render and one prompt check", async () => {
  const { w, args } = await renderWorld({ generateFacings: ["east", "west"] });
  await swordLock(w);
  const dry = await cli([...args, "--identity-mode", "off", "--dry-run"]);
  assert.equal(dry.code, 0, dry.stdout);
  const { jobs, plan } = JSON.parse(dry.stdout);
  assert.equal(plan.renders, 4);
  assert.deepEqual(
    jobs.map((j: { operation: string; count: number }) => [j.operation, j.count]),
    [
      ["prompt-policy", 1],
      ["handedness", 4],
    ],
  );
});

test("rendered handedness sends only the turnaround from the lock", async () => {
  const { w, args } = await renderWorld();
  await swordLock(w);
  await markLocal(w.targetDir, join(w.bibleDir, "refs/den.png"));
  const dry = await cli([...args, "--identity-mode", "off", "--dry-run"]);
  assert.equal(dry.code, 0, dry.stdout);
});

let renamed: ReturnType<typeof makeRenamedWalk> | undefined;
const renamedWalk = () => (renamed ??= makeRenamedWalk());

async function makeRenamedWalk() {
  const { w, args, files } = await world(["north", "south"]);
  const { validator: _, ...profile } = JSON.parse(await readFile(files.profile, "utf8"));
  await writeFile(files.profile, JSON.stringify(profile));
  approveProfile(profile, { targetDir: w.targetDir });
  const spec = JSON.parse(await readFile(files.spec, "utf8"));
  spec.frames.count = 3;
  await writeFile(files.spec, JSON.stringify(spec));
  const moving = syntheticSheet({ families: [{ name: "walk", count: 3, facing: 1, walk: true }] });
  const provider = await script(
    w.dir,
    [Buffer.from(moving.png).toString("base64")],
    join(w.dir, "calls"),
    [{ name: "walk", frames: [1, 2, 3] }],
  );
  const result = await cli([...args, "--provider-script", provider, "--json"]);
  assert.equal(result.code, 0, result.stderr);
  const { importDir } = JSON.parse(result.stdout).imports[0];
  const families = await writeImport(importDir, w.targetDir);
  assert.deepEqual(
    families.map((f) => f.name),
    ["walk", "walk-west"],
  );
  return { importDir, families };
}

test("renamed-write keeps both generated facings explicitly without a template", async () => {
  const { families } = await renamedWalk();
  for (const { animation } of families) {
    assert.equal(animation.template, undefined);
    assert.equal(animation.templateSource, "declared");
  }
});

function offlineQa(dir: string, ...options: string[]) {
  const output = ["--out", join(dir, options.length ? "qa-spec" : "qa"), "--no-vision", "--json"];
  return cli(["animation-qa", "--import", dir, ...output, ...options]);
}

test("explicit-spec applies to the renamed import source alone", async () => {
  const { importDir } = await renamedWalk();
  const spec = join(importDir, "explicit.json");
  await writeFile(spec, JSON.stringify({ animationFamily: "walk-east", template: "walk" }));
  const result = await offlineQa(importDir, "--spec", spec);
  assert.equal(result.code, 5, result.stderr);
  const [east, west] = JSON.parse(result.stdout).families;
  assert.equal(east.template, "walk");
  assert.equal(west.template, undefined);
});

test("renamed-qa passes both three-frame facings offline", async () => {
  const result = await offlineQa((await renamedWalk()).importDir);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    JSON.parse(result.stdout).families.map((f: { family: string }) => f.family),
    ["walk", "walk-west"],
  );
});

test("renamed-motion mirrors each frame's displacement", async () => {
  const { families } = await renamedWalk();
  const motion = await Promise.all(
    families.map(async ({ result }, index) => {
      const strip = decodePng(await readFile(result.mediaPath));
      const width = strip.width / 3;
      const positions = [0, 1, 2].map((i) => {
        const box = opaqueBox(strip, { x: i * width, y: 0, width, height: strip.height }, 128)!;
        const x = box.x;
        return [index ? width - x - box.width : x, box.y] as const;
      });
      return positions.map(([x, y]) => [x - positions[0]![0], y - positions[0]![1]]);
    }),
  );
  assert.deepEqual(motion[0], motion[1]);
});
