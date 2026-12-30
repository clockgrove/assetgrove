import "../fixtures/temporary-cwd.ts";
import { approve, approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import jpeg from "jpeg-js";
import { encodePngChunk } from "../../src/metadata.ts";
import type { SavedPlan } from "../../src/planning.ts";
import { sha256 } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import * as art from "../fixtures/synthetic.ts";

const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));
async function run(...args: string[]) {
  const result = await cli([...args, "--json"]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

function tagged(png: Buffer) {
  const text = encodePngChunk({ type: "tEXt", data: Buffer.from("Software\0Painter") });
  return Buffer.concat([png.subarray(0, -12), text, png.subarray(-12)]);
}

async function setup(t: TestContext, keyPose = "key-pose.png") {
  const world = await art.syntheticWorld();
  const { dir, bibleDir, profile, runsDir } = world;
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, "provider.mjs");
  const sent = join(dir, "sent.png");
  await writeFile(
    script,
    `import base from "${new URL("../fixtures/script.ts", import.meta.url)}";
    import {writeFileSync} from "node:fs";
    export default {...base,
      vision:({prompt})=>prompt.includes('"violations":[]') ? {text:JSON.stringify({
        prompt:"A resting fox",negativePrompt:"No text",violations:[],clamps:[],framePrompts:Array(6).fill("A resting pose")
      })} : base.vision(),
      styleVerdict:()=>({answer:{type:"boolean",probability:0}}),
      image(request){
        if(request.references?.length)writeFileSync(${JSON.stringify(sent)},request.references[0].bytes);
        return base.image(request);
      }};`,
  );
  approve(script);
  approveProfile(profile, { targetDir: world.targetDir });
  const spec = join(dir, "spec.json");
  const target = join(dir, "profile.json");
  const plan = join(dir, "plan.json");
  const template = join(dir, "template.md");
  const subject = join(bibleDir, "refs/fern-sheet.png");
  const pose = join(dir, keyPose);
  await writeFile(spec, JSON.stringify({ ...art.shelterSpec, keyPose }));
  await writeFile(target, JSON.stringify(profile));
  await writeFile(template, "Create original art.\n{{constitution}}\n{{spec}}\n");
  const options = join(dir, "options.json");
  await writeFile(options, JSON.stringify({ candidates: 1 }));
  const flags = ["--template", template, "--run-options", options, "--out", plan];
  const base = ["--spec", spec, "--bible", await art.syntheticBibleMd(world), "--profile", target];
  const provider = ["--provider-script", script];
  return {
    dir,
    subject,
    pose,
    base,
    sent,
    async save(): Promise<SavedPlan> {
      await run("plan", ...base, ...provider, ...flags);
      return json(plan);
    },
    apply: ["apply", plan, ...provider, "--out", runsDir],
    stage: () => run("stage", ...base, "--runs", runsDir, "--candidates", "1", ...provider),
  };
}

test("PNG subject with Software survives plan and apply", async (t) => {
  const f = await setup(t);
  await writeFile(f.subject, tagged(await readFile(f.subject)));
  await f.save();
  await run(...f.apply);
});

for (const orientation of [1, 6, "HEIC"]) {
  test("photo key pose survives plan and apply " + orientation, async (t) => {
    const heic = orientation === "HEIC";
    const f = await setup(t, heic ? "pose.heic" : "pose.jpg");
    const exifBuffer = Buffer.from(
      "45786966000049492a0008000000010012010300010000000600000000000000",
      "hex",
    );
    if (typeof orientation === "number") exifBuffer[24] = orientation;
    const photo = { ...art.drawSubject(96), exifBuffer };
    const fixture = new URL("../fixtures/heic/rotated.heic", import.meta.url);
    await writeFile(f.pose, heic ? await readFile(fixture) : jpeg.encode(photo, 95).data);
    await f.save();
    await run(...f.apply);
  });
}

test("inputs name every reference by the hash of its file", async (t) => {
  const f = await setup(t);
  for (const path of [f.subject, f.pose]) await writeFile(path, tagged(await readFile(path)));
  const { inputs } = await f.save();
  const refs = Object.entries(inputs).filter(([name]) => name.startsWith("reference/"));
  assert.ok(refs.length >= 2);
  for (const [, input] of refs) assert.equal(input.sha256, sha256(await readFile(input.path)));
});

test("edits to metadata alone or pixels invalidate the plan", async (t) => {
  const f = await setup(t);
  const png = await readFile(f.subject);
  await f.save();
  for (const edit of [tagged(png), await readFile(f.pose)]) {
    await writeFile(f.subject, edit);
    const result = await cli([...f.apply, "--json"]);
    assert.equal(result.code, 2);
    assert.equal(JSON.parse(result.stdout).error.code, "invalid_input");
  }
});

test("sprite stage records the key pose file", async (t) => {
  const f = await setup(t);
  await writeFile(f.pose, tagged(await readFile(f.pose)));
  const { path, sha256: hash } = (await f.stage()).candidates[0].provenance.parameters.keyPose;
  assert.equal(hash, sha256(await readFile(join(f.dir, path))));
});

test("sprite generate-sheet records the key pose file", async (t) => {
  const f = await setup(t);
  await writeFile(f.pose, tagged(await readFile(f.pose)));
  const families = [{ name: "shelter", count: 6, facing: 1 as const, walk: false }];
  const png = syntheticSheet({ families }).png;
  const provider = join(f.dir, "sheet.mjs");
  await writeFile(
    provider,
    `export default {
    image:()=>({images:[{mediaType:"image/png",bytes:Buffer.from("${Buffer.from(png).toString("base64")}","base64")}]}),
    vision:()=>({text:JSON.stringify({families:[{name:"shelter",frames:[1,2,3,4,5,6]}]})})};`,
  );
  approve(provider);
  const out = ["--imports", join(f.dir, "imports"), "--provider-script", provider];
  const { importDir } = await run("generate-sheet", ...f.base, ...out);
  const { generation } = await json(join(importDir, "import.json"));
  const { path, sha256: hash } = generation.parameters.keyPose;
  assert.equal(hash, sha256(await readFile(join(f.dir, path))));
});

test("sent pose is clean and the call hashes those bytes", async (t) => {
  const f = await setup(t);
  const clean = await readFile(f.pose);
  await writeFile(f.pose, tagged(clean));
  const { candidates } = await f.stage();
  assert.deepEqual(await readFile(f.sent), clean);
  assert.deepEqual(candidates[0].provenance.calls[0].referenceHashes, [sha256(clean)]);
});
