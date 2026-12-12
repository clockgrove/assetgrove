/**
 * #991: `still`, `sheet` and `edit` default to Nano Banana 3, priced at its tiers; the routes they
 * replaced stay one `settings.routes` entry away.
 */
import "../fixtures/env.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
import { resolveRoute } from "../../src/routes.ts";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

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
  const prices = (await ok(["settings", "show"]))["prices"] as Doc[];
  const reservation = (route: string) =>
    prices.find((p) => p["route"] === route && p["provider"] === "vercel-ai-gateway")?.[
      "reservationUsd"
    ];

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
  const strip = await spec("strip", {
    kind: "sprite-strip",
    assetId: "fern",
    subject: "fern",
    animationFamily: "walk",
    frames: { count: 6 },
  });
  const planned = (d: Doc, op: string) => (d["jobs"] as Doc[]).filter((c) => c["operation"] === op);

  const staged = planned(await ok(["stage", ...still, "--dry-run"]), "still");
  const sheet = planned(await ok(["generate-sheet", ...strip, "--dry-run"]), "sheet");
  const runs = join(world.dir, "runs");
  const made = await ok([
    "stage",
    ...still,
    "--runs",
    runs,
    "--candidates",
    "1",
    "--provider-script",
    SCRIPT,
  ]);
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
      assert.equal(c["estimatedCostUsd"], reservation(op), op);
    }
  }
});

test("settings show prices each Nano Banana 3 default at its size tier, with its reservation and listing date", async () => {
  const prices = (await ok(["settings", "show"]))["prices"] as Doc[];
  const pick = (route: string) =>
    prices.find((p) => p["route"] === route && p["provider"] === "vercel-ai-gateway");
  assert.deepEqual(pick("still"), {
    route: "still",
    provider: "vercel-ai-gateway",
    model: NB3,
    unit: "1024x1024 image",
    usd: 0.0336,
    quality: null,
    size: "1024x1024",
    references: 0,
    reservationUsd: 0.560928,
    listedOn: "2026-12-09",
  });
  assert.deepEqual(
    [pick("sheet")?.["usd"], pick("sheet")?.["size"], pick("sheet")?.["reservationUsd"]],
    [0.0504, "1536x1024", 0.577728],
  );
  assert.deepEqual(
    [pick("edit")?.["unit"], pick("edit")?.["size"], pick("edit")?.["usd"]],
    ["image", null, 0.0336],
  );
});

test("a route setting still picks gpt-image-2 for still and sheet and Flux Kontext Pro for edit, each with its own prices, options and terms", () => {
  const providers = [{ id: "vercel-ai-gateway", adapter: gatewayAdapter }];
  const gateway = "vercel-ai-gateway";
  const routes = {
    still: { provider: gateway, model: "openai/gpt-image-2" },
    sheet: { provider: gateway, model: "openai/gpt-image-2", size: "1536x1024" },
    edit: { provider: gateway, model: "bfl/flux-kontext-pro" },
  };
  const at = (op: string) => resolveRoute({ roles: {}, routes }, op, providers);
  for (const [op, size, usd] of [
    ["still", "1024x1024", 0.48576],
    ["sheet", "1536x1024", 0.60576],
  ] as const) {
    const r = at(op);
    assert.equal(r.model, "openai/gpt-image-2");
    assert.equal(r.size, size);
    assert.equal(r.styleReferences, 4);
    assert.equal(Math.round(r.estimatedCostUsd * 1e6) / 1e6, usd);
    assert.equal(r.providerOptions?.["openai"]?.["quality"], "high");
    assert.equal(r.outputGrant?.license, "LicenseRef-openai-api");
  }
  const edit = at("edit");
  assert.equal(edit.model, "bfl/flux-kontext-pro");
  assert.equal(edit.estimatedCostUsd, 0.05);
  assert.equal(edit.supportsSeed, true);
  assert.equal(edit.outputGrant?.license, "LicenseRef-bfl-api");
  assert.equal(edit.inputShaped, undefined);
});
