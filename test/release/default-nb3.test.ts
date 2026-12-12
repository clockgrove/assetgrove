/**
 * #991: `still`, `sheet` and `edit` default to Nano Banana 3, priced at its tiers; the routes they
 * replaced stay one `settings.routes` entry away.
 */
import "../fixtures/env.ts";
import { approve, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
import { resolveRoute } from "../../src/routes.ts";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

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
  const reservation: Record<string, number> = { still: 0.100128, sheet: 0.116928, edit: 0.100128 };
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
  const listed = [0.100128, "2026-12-09"];
  assert.deepEqual(at("still"), [NB3, "1024x1024 image", 0.0336, "1024x1024", ...listed]);
  assert.deepEqual(at("sheet"), [NB3, "1536x1024 image", 0.0504, "1536x1024", 0.116928, listed[1]]);
  assert.deepEqual(at("edit"), [NB3, "image", 0.0336, null, ...listed]);
  assert.deepEqual([pick("still")["quality"], pick("still")["references"]], [null, 0]);
});

test("a route setting still picks gpt-image-2 for still and sheet and Flux Kontext Pro for edit, each with its own prices, options and terms", () => {
  const gateway = "vercel-ai-gateway";
  const routes = {
    still: { provider: gateway, model: "openai/gpt-image-2" },
    sheet: { provider: gateway, model: "openai/gpt-image-2" },
    edit: { provider: gateway, model: "bfl/flux-kontext-pro" },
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
    [NB3, 24, 0.100128],
  );
  assert.ok(dry["forecastUsd"] <= dry["capUsd"], `forecast ${dry["forecastUsd"]}`);
});
