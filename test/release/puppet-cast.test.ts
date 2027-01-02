import "../fixtures/command-directory.ts";
import assert from "node:assert/strict";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { Budget } from "../../src/budget.ts";
import { cli } from "../../src/testing/cli.ts";
import { approve, writeSettings } from "../fixtures/env.ts";
import { drawing } from "../fixtures/painted-script.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("a picked cast shares a cap, fits each assembly and copies a changed walk for new picks", async (t) => {
  const w = await syntheticWorld();
  const ids = ["fern", "oak", "ash", "elm"];
  for (const [i, id] of ids.entries()) {
    const r = createRaster(80 + i, 64);
    if (id === "ash") r.data.fill(255);
    setPixel(r, 2, 2, [255, 0, 0, 255]);
    await writeFile(join(w.bibleDir, "refs", id + ".png"), i ? encodePng(r) : drawing());
  }
  const bible = await syntheticBibleMd(w, (b) => {
    for (const subject of ids) {
      const path = "refs/" + subject + ".png";
      b.identities[subject] = {
        approved: true,
        version: "1",
        turnaround: path,
        signatureFeatures: ["leaf"],
        proportions: "small",
        palette: ["#ff0000"],
      };
      b.anchors.positive.push({ subject, path, role: "turnaround", view: "right" });
    }
  });
  const profile = join(w.dir, "profile.json");
  await writeFile(profile, JSON.stringify(w.profile));
  const script = (name: string) =>
    fileURLToPath(new URL("../fixtures/" + name + "-script.ts", import.meta.url));
  approve(script("painted"), script("cast"));
  const folder = join(w.dir, "cast");
  const command = (subject: string, like = true) => [
    "puppet",
    "--bible",
    bible,
    "--profile",
    profile,
    "--runs",
    w.runsDir,
    "--subject",
    subject,
    "--provider-script",
    script(like ? "cast" : "painted"),
    ...(like ? ["--like", "fern", "--cast", folder] : ["--cycles", "walk,wave"]),
  ];
  async function run(argv: string[], code = 0) {
    const r = await cli([...argv, "--json"]);
    assert.equal(r.code, code, r.stderr + r.stdout.slice(0, 800));
    return JSON.parse(r.stdout);
  }
  const pick = (dir: string, id: string, code = 0) =>
    run(["pick", "--candidate", "c1", "--run", dir, "--target", join(folder, id)], code);
  const first = command("fern", false);
  const original = await run(first);
  await pick(original.runDir, "fern");
  const estimate = async (argv: string[]) => (await run([...argv, "--dry-run"])).plan.estimateUsd;
  const full = await estimate(first);
  const forecast = (await run([...command("oak"), "--dry-run"])).plan;
  assert.deepEqual(
    forecast.perCall
      .filter((c: { operation: string }) => c.operation === "puppet-joints")
      .map((c: { estimatedCostUsd: number }) => c.estimatedCostUsd),
    [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.15, 0.15],
  );
  assert.deepEqual(
    forecast.reviewRepaint.perCall
      .filter((c: { operation: string }) => c.operation === "puppet-joints")
      .map((c: { estimatedCostUsd: number }) => c.estimatedCostUsd),
    [0.1, 0.1, 0.15, 0.15],
  );
  const like = forecast.estimateUsd;
  assert.ok(like < full);
  const batch = command("oak,elm,ash");
  assert.notEqual((await cli([...batch, "--cap", String(like)])).code, 0);
  writeSettings({ caps: { runUsd: Math.ceil(3 * like) } });
  const plan = (await run([...batch, "--dry-run"])).plan;
  const jobs = plan.perCall.map((c: { purpose: string }) => c.purpose);
  assert.ok(jobs.includes("oak retry writing edit"));
  assert.ok(!jobs.includes("ash restore writing if mirrored"));
  batch.push("--cap", String(plan.estimateUsd));
  // With another $1.50 spent, the repaint fits alone but would take Elm's remaining fit budget.
  const protect = Budget.prototype.protectReplay;
  t.mock.method(
    Budget.prototype,
    "protectReplay",
    function (this: Budget) {
      protect.call(this);
      this.addPrior(1.5, "earlier calls");
    },
    { times: 1 },
  );
  const tight = await run([...batch, "--round", "2"], 1);
  assert.ok(tight.members[0].warnings.some((w: string) => w.includes("$0.6694")));
  const result = await run(batch, 1);
  const [oak, elm, ash] = result.members;
  assert.ok(elm.error);
  assert.deepEqual(result.previews, [...oak.previews, ...ash.previews]);
  await run(["puppet-edit", "--run", oak.runDir, "--path", "parts.1.rest", "--value", "33"]);
  const resumed = await run(batch, 1);
  assert.equal(resumed.members[0].rig.parts[1].rest, 33);
  // Members finish in any order, and so do the additions.
  assert.ok(Math.abs(resumed.spentUsd - result.spentUsd) < 1e-9);
  assert.deepEqual(
    oak.rig.parts.map((p: { name: string }) => p.name),
    ["tail", "bud"],
  );
  assert.equal(oak.rig.cycles.walk.moments[0].angles.tail, 12);
  assert.deepEqual(ash.rig.parts, [
    { ...original.rig.parts[0], size: 1.1, pin: [0.3, 0.4], offsets: { wide: [2, 1] } },
  ]);
  assert.ok(ash.warnings.includes("short legs"));
  await run(["puppet-edit", "--run", oak.runDir, "--path", "height", "--value", "9"]);
  for (const [member, count] of [
    [oak, 7],
    [ash, 5],
  ] as const) {
    const state = JSON.parse(await readFile(join(member.runDir, "puppet.json"), "utf8"));
    assert.equal(state.provenance.answers.length, count);
    await pick(member.runDir, member.subject);
  }
  const changed = await run([
    "puppet-edit",
    "--run",
    original.runDir,
    "--path",
    "cycles.walk.moments.0.angles.bud",
    "--value",
    "45",
  ]);
  await rename(join(folder, "fern"), join(folder, "fern-old"));
  await pick(original.runDir, "fern");
  const copied = await run([...command("ash,oak"), "--copy-cycle", "walk"]);
  assert.equal(copied.spentUsd, 0);
  assert.equal(copied.members.length, 2);
  const updated = copied.members[0];
  assert.deepEqual(updated.rig.parts, ash.rig.parts);
  // A copied walk rises and falls with the height its new figure stands at.
  const { height, ...moment } = changed.rig.cycles.walk.moments[0];
  const copiedHeight = (rig: { height: number }) => (height * rig.height) / changed.rig.height;
  const { height: lifted, ...rest } = updated.rig.cycles.walk.moments[0];
  assert.deepEqual(rest, moment);
  assert.ok(Math.abs(lifted - copiedHeight(updated.rig)) < 1e-9);
  assert.notDeepEqual(await readFile(updated.review), await readFile(ash.review));
  assert.equal(
    JSON.parse(await readFile(join(folder, "ash", "rig.json"), "utf8")).cycles.walk.moments[0]
      .angles.bud,
    10,
  );
  assert.equal(copied.members[1].rig.cycles.walk.moments[0].angles.tail, 12);
  assert.equal(copied.members[1].rig.cycles.walk.moments[0].angles.bud, 45);
  assert.equal(copied.members[1].rig.height, 9);
  assert.ok(
    Math.abs(
      copied.members[1].rig.cycles.walk.moments[0].height - copiedHeight(copied.members[1].rig),
    ) < 1e-9,
  );
  assert.deepEqual(copied.previews, [...updated.previews, ...copied.members[1].previews]);
  const replay = await run([...command("ash,oak"), "--copy-cycle", "walk"]);
  assert.deepEqual(replay.previews, copied.previews);
  const path = join(updated.runDir, "puppet.json");
  const state = JSON.parse(await readFile(path, "utf8"));
  const paint = state.provenance.calls.find(
    (c: { operation: string }) => c.operation === "puppet-paint",
  );
  delete paint.outputGrant;
  await writeFile(path, JSON.stringify(state));
  assert.equal((await pick(updated.runDir, "ash-new", 7)).error.code, "license_refused");
  writeSettings({
    routes: {
      "puppet-paint": {
        provider: "scripted",
        model: paint.model,
        outputGrant: {
          license: "LicenseRef-studio",
          plan: "studio",
          commercial: true,
          relabel: true,
        },
      },
    },
  });
  const declared = await run([
    "runs",
    "declare-grant",
    updated.runDir,
    "--route",
    paint.route,
    "--by",
    "Example",
  ]);
  assert.equal(declared.updated, 1);
  await pick(updated.runDir, "ash-new");
});
