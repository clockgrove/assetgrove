/**
 * #991: `still`, `sheet` and `edit` default to Nano Banana 3, priced at its tiers; #1020: so do
 * `lookdev` and `turnaround`, at low thinking. The routes they replaced stay one `settings.routes`
 * entry away.
 */
import "../fixtures/env.ts";
import { approve, approveProfile, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
import { encodePng } from "../../src/image/raster.ts";
import { thinkingLevelOf } from "../../src/image-output.ts";
import { defaultRoutes, imageCallEstimateUsd, resolveRoute } from "../../src/routes.ts";
import { turnaroundRoute } from "../../src/turnaround.ts";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import {
  drawSubject,
  shelterSpec,
  syntheticBibleMd,
  syntheticWorld,
  writeStyleBible,
} from "../fixtures/synthetic.ts";

const NB3 = "google/gemini-nano-banana-3";
const SCRIPT = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
approve(SCRIPT);

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;
async function ok(args: string[], cwd?: string): Promise<Doc> {
  const r = await cli([...args, "--json"], cwd === undefined ? {} : { cwd });
  assert.equal(r.code, 0, `${args[0]}: ${r.stdout}${r.stderr}`);
  return JSON.parse(r.stdout) as Doc;
}

test("with no route settings, the dry runs of stage, generate-sheet and request-change plan Nano Banana 3 at its listed reservation", async () => {
  writeSettings({ routes: {} });
  // The reservations settings show lists (below).
  const reservation: Record<string, number> = { still: 0.130848, sheet: 0.147648, edit: 0.130848 };
  const world = await syntheticWorld();
  const target = gitTarget(world.targetDir);
  const bible = join(world.bibleDir, "BIBLE.md");
  await writeStyleBible(bible, world.bible);
  const profile = join(world.dir, "profile.json");
  Object.assign(world.profile, {
    layout: {
      media: "assets/{{spec.assetId}}.{{output.extension}}",
      manifest: "manifests/{{spec.assetId}}.json",
    },
    manifest: { assetId: "{{spec.assetId}}", review: { status: "pending" } },
    library: { root: "assets", game: "test-grove" },
  });
  delete world.profile.validator;
  await writeFile(profile, JSON.stringify(world.profile));
  const spec = async (name: string, body: object) => {
    const path = join(world.dir, `${name}.json`);
    await writeFile(path, JSON.stringify(body));
    return ["--spec", path, "--bible", bible, "--profile", profile];
  };
  const still = await spec("still", { kind: "still", assetId: "lantern", subject: "fern" });
  const strip = await spec("strip", shelterSpec);
  const planned = (d: Doc, op: string) => (d["jobs"] as Doc[]).filter((c) => c["operation"] === op);

  const staged = planned(await ok(["stage", ...still, "--dry-run"]), "still");
  const sheet = planned(await ok(["generate-sheet", ...strip, "--dry-run"]), "sheet");
  const runs = join(world.dir, "runs");
  const script = ["--provider-script", SCRIPT];
  const made = await ok(["stage", ...still, "--runs", runs, "--candidates", "1", ...script]);
  await ok(["pick", "--run", made["runDir"], "--candidate", "c1", "--target", target]);
  const card = join(target, "assets", "lantern.md");
  const change = await ok(
    ["request-change", card, "--region", "0,0,30,30 : redder", "--runs", runs, "--dry-run"],
    target,
  );
  const edit = planned(change, "edit");

  for (const [op, calls] of [
    ["still", staged],
    ["sheet", sheet],
    ["edit", edit],
  ] as const) {
    assert.ok(calls.length > 0, op);
    for (const c of calls) {
      assert.equal(c["model"], NB3, op);
      assert.equal(c["estimatedCostUsd"], reservation[op], op);
    }
  }
});

test("settings show prices each Nano Banana 3 default at its size tier, with its reservation and listing date", async () => {
  const prices = (await ok(["settings", "show"]))["prices"] as Doc[];
  const pick = (route: string) =>
    prices.find((p) => p["route"] === route && p["provider"] === "vercel-ai-gateway")!;
  const at = (route: string) => {
    const p = pick(route);
    return [p["model"], p["unit"], p["usd"], p["size"], p["reservationUsd"], p["listedOn"]];
  };
  const listed = [0.130848, "2026-12-09"];
  assert.deepEqual(at("still"), [NB3, "1024x1024 image", 0.0336, "1024x1024", ...listed]);
  assert.deepEqual(at("sheet"), [NB3, "1536x1024 image", 0.0504, "1536x1024", 0.147648, listed[1]]);
  assert.deepEqual(at("edit"), [NB3, "image", 0.0336, null, ...listed]);
  // #1020: a restyle at the 4 images it sends, a turnaround sheet at the most photos.
  assert.deepEqual(at("lookdev"), [
    NB3,
    "1024x1024 image",
    0.0336,
    "1024x1024",
    0.114048,
    listed[1],
  ]);
  assert.deepEqual(at("turnaround"), [NB3, "1024x1024 image", 0.0336, "1024x1024", ...listed]);
  assert.deepEqual([pick("still")["quality"], pick("still")["references"]], [null, 0]);
});

test("a route setting still picks gpt-image-2 for still and sheet and Flux Kontext Pro for edit, each with its own prices, options and terms", () => {
  const gateway = "vercel-ai-gateway";
  const routes = {
    still: { provider: gateway, model: "openai/gpt-image-2" },
    sheet: { provider: gateway, model: "openai/gpt-image-2" },
    edit: { provider: gateway, model: "bfl/flux-kontext-pro" },
    lookdev: { provider: gateway, model: "openai/gpt-image-2" },
    turnaround: { provider: gateway, model: "openai/gpt-image-2" },
  };
  const at = (op: string) => {
    const r = resolveRoute({ roles: {}, routes }, op, [{ id: gateway, adapter: gatewayAdapter }]);
    const quality = r.providerOptions?.["openai"]?.["quality"];
    const usd = Math.round(r.estimatedCostUsd * 1e6) / 1e6;
    return [r.model, r.size, usd, quality, r.supportsSeed, r.outputGrant?.license, r.inputShaped];
  };
  const [gpt, grant] = ["openai/gpt-image-2", "LicenseRef-openai-api"];
  assert.deepEqual(at("still"), [gpt, "1024x1024", 0.48576, "high", undefined, grant, undefined]);
  assert.deepEqual(at("sheet"), [gpt, "1536x1024", 0.60576, "high", undefined, grant, undefined]);
  const flux = ["bfl/flux-kontext-pro", undefined, 0.05, undefined, true, "LicenseRef-bfl-api"];
  assert.deepEqual(at("edit"), [...flux, undefined]);
  // #1020: lookdev and turnaround on gpt-image-2 as before, with no thinking level.
  for (const op of ["lookdev", "turnaround"])
    assert.deepEqual(at(op), [gpt, "1024x1024", 0.48576, "high", undefined, grant, undefined]);
});

test("with no route settings, lookdev and turnaround run on Nano Banana 3 at low thinking, and turnaround's dry run names both (#1020)", async () => {
  writeSettings({ routes: {} });
  for (const op of ["lookdev", "turnaround"])
    assert.deepEqual([defaultRoutes[op]?.model, thinkingLevelOf(defaultRoutes[op]!)], [NB3, "low"]);
  // #1015 measured low thinking on these two only: still, sheet and edit ask none.
  for (const op of ["still", "sheet", "edit"])
    assert.equal(thinkingLevelOf(defaultRoutes[op]!), undefined, op);
  const w = await syntheticWorld();
  const dir = realpathSync(w.dir);
  gitTarget(dir);
  const profile = join(dir, "profile.json");
  await writeFile(profile, JSON.stringify(w.profile));
  approveProfile(w.profile, { targetDir: dir });
  const photo = join(dir, "fern.png");
  await writeFile(photo, encodePng(drawSubject(80, 3)));
  const dry = await ok([
    "turnaround",
    ...["--subject", "fern", "--photo", photo, "--bible", await syntheticBibleMd(w)],
    ...["--profile", profile, "--runs", join(dir, "runs"), "--dry-run"],
  ]);
  const sheets = (dry["plan"]["perCall"] as Doc[]).filter((c) => c["operation"] === "turnaround");
  assert.equal(sheets.length, 3);
  for (const c of sheets)
    assert.deepEqual(
      [c["model"], c["thinkingLevel"], c["estimatedCostUsd"]],
      [NB3, "low", 0.130848],
    );
});

test("with no settings, a default 4-candidate sprite-strip stage --dry-run fits the default run cap (#1000)", async () => {
  writeSettings({ routes: {} });
  const world = await syntheticWorld();
  const bible = join(world.bibleDir, "BIBLE.md");
  await writeStyleBible(bible, world.bible);
  const profile = join(world.dir, "profile.json");
  await writeFile(profile, JSON.stringify(world.profile));
  const strip = join(world.dir, "strip.json");
  await writeFile(strip, JSON.stringify(shelterSpec));
  const dry = await ok([
    "stage",
    "--spec",
    strip,
    "--bible",
    bible,
    "--profile",
    profile,
    "--dry-run",
  ]);
  const edits = (dry["jobs"] as Doc[]).find((j) => j["operation"] === "edit")!;
  assert.deepEqual([dry["candidates"], dry["capUsd"], dry["capSource"]], [4, 5, "settings"]);
  assert.deepEqual(
    [edits["model"], edits["count"], edits["estimatedCostUsd"]],
    [NB3, 24, 0.130848],
  );
  assert.ok(dry["forecastUsd"] <= dry["capUsd"], `forecast ${dry["forecastUsd"]}`);
});

test("a Gemini 3 Pro Image route set for lookdev or turnaround keeps its own bound: only Nano Banana 3 is forecast per tier (#1020)", () => {
  const gateway = "vercel-ai-gateway";
  const pro = { provider: gateway, model: "google/gemini-3-pro-image", size: "1024x1024" };
  const routes = { lookdev: pro, turnaround: pro };
  const at = (op: string) =>
    resolveRoute({ roles: {}, routes }, op, [{ id: gateway, adapter: gatewayAdapter }]);
  const round = (usd: number) => Math.round(usd * 1e6) / 1e6;
  const restyle = at("lookdev");
  assert.equal(restyle.estimatedCostUsd, 0.231296);
  // A restyle's 4 images: the route's bound, as before #1020.
  assert.equal(imageCallEstimateUsd(restyle, 4), 0.231296);
  // A wide sheet: the bound scaled by its pixels, as before #1020.
  const wide = turnaroundRoute(at("turnaround"), { size: "1536x1024" });
  assert.equal(round(wide.estimatedCostUsd), 0.346944);
  // Nano Banana 3 at the same size and references: its own forecast.
  assert.equal(round(imageCallEstimateUsd(defaultRoutes["lookdev"]!, 4)), 0.114048);
  assert.equal(
    round(turnaroundRoute(defaultRoutes["turnaround"]!, { size: "1536x1024" }).estimatedCostUsd),
    0.147648,
  );
});
