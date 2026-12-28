/**
 * Route fields in settings routes: a settings route or role sets `size`,
 * `supportsSeed`, `forward`, `library` and `rigTypes`, each validated by the route field schema
 * and kept on override; a changed field enters the call key and the request digest only where it
 * differs from the default route of the route's own provider (the rule that route options enter a call's identity).
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { gatewayAdapter, stabilityAdapter, tripoAdapter } from "../../src/providers/adapter.ts";
import { ROUTE_FIELDS, defaultRoutes, resolveRoute } from "../../src/routes.ts";
import type { Route, Routes } from "../../src/routes.ts";
import { Journal, callKey, withRunScope } from "../../src/runs/journal.ts";
import { canonicalJson, jobOf, jobsOf, mergeJobs } from "../../src/runs/plan.ts";
import { SettingsError, loadSettings } from "../../src/settings.ts";
import type { LoadedReference } from "../../src/types.ts";

const providers = [
  { id: "tripo", adapter: tripoAdapter },
  { id: "gateway", adapter: gatewayAdapter },
];
type RouteSettings = Parameters<typeof resolveRoute>[0]["routes"];

function resolve(operation: string, entry?: RouteSettings[string]): Route {
  return resolveRoute(
    { routes: entry === undefined ? {} : { [operation]: entry }, roles: {} },
    operation,
    providers,
  );
}

const MODEL3D = { provider: "tripo", model: "tripo/v2.5-20250123" };

function settingsWith(routes: Record<string, unknown>): unknown {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-route-fields-")));
  const path = join(dir, "settings.json");
  writeFileSync(
    path,
    JSON.stringify({
      format: "assetgrove-settings/2",
      providers: { tripo: { adapter: "tripo" } },
      routes,
    }),
  );
  return loadSettings({
    env: { ASSETGROVE_CONFIG: path, HOME: dir },
    cwd: realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-route-fields-cwd-"))),
  });
}

test("every settable field of a core route is accepted in a settings route and kept on override", () => {
  const settings = settingsWith({
    model3d: { ...MODEL3D, forward: "+z" },
    still: {
      provider: "tripo",
      model: "tripo/v2.5-20250123",
      estimatedCostUsd: 1,
      size: "1536x1024",
      supportsSeed: true,
    },
    rig3d: {
      provider: "tripo",
      model: "tripo/animate-rig",
      rigTypes: { biped: "x" },
    },
    clips3d: {
      provider: "tripo",
      model: "tripo/animate-retarget-v2.5-20260210",
      library: { biped: { idle: { clip: "preset:idle", loop: true } } },
    },
  }) as { routes: RouteSettings };
  assert.equal(settings.routes["model3d"]?.forward, "+z");

  const model3d = resolve("model3d", { ...MODEL3D, forward: "+z" });
  assert.equal(model3d.forward, "+z", "the override's forward is kept");
  assert.deepEqual(model3d.providerOptions, defaultRoutes.model3d.providerOptions);
  assert.equal(model3d.outputGrant?.license, defaultRoutes.model3d.outputGrant?.license);
  assert.equal(resolve("model3d").forward, "+x", "no setting keeps the default");
  assert.equal(resolve("model3d", { ...MODEL3D }).forward, "+x", "an override without it keeps it");

  const rig = resolve("rig3d", settings.routes["rig3d"]);
  assert.deepEqual(rig.rigTypes, { biped: "x" }, "replaced whole, not merged");
  const clips = resolve("clips3d", settings.routes["clips3d"]);
  assert.deepEqual(clips.library, { biped: { idle: { clip: "preset:idle", loop: true } } });

  // A changed (provider, model) pair carries only the fields it sets.
  const other = resolve("model3d", { provider: "tripo", model: "tripo/v3", estimatedCostUsd: 1 });
  assert.equal(other.forward, undefined);
  const otherOwn = resolve("model3d", {
    provider: "tripo",
    model: "tripo/v3",
    estimatedCostUsd: 1,
    forward: "-x",
  });
  assert.equal(otherOwn.forward, "-x");

  const still = resolve("still", {
    provider: "gateway",
    model: "openai/gpt-image-2.6-sunburst",
    estimatedCostUsd: 1,
    size: "512x512",
    styleReferences: 2,
    nativeAlpha: true,
  });
  assert.equal(still.size, "512x512");
  assert.equal(still.nativeAlpha, true, "the override's nativeAlpha is kept");
  assert.equal(still.styleReferences, 2, "the override's styleReferences is kept");
  const edit = resolve("edit", {
    provider: "gateway",
    model: "bfl/flux-kontext-pro",
    estimatedCostUsd: 0.05,
    supportsSeed: false,
  });
  assert.equal(edit.supportsSeed, false, "the override's supportsSeed is kept");
  assert.equal(resolve("edit").supportsSeed, false, "no setting keeps the default");
  assert.deepEqual(ROUTE_FIELDS, [
    "size",
    "supportsSeed",
    "styleReferences",
    "forward",
    "library",
    "rigTypes",
    "nativeAlpha",
  ]);
});

test("each route field is validated by its schema, naming the field", () => {
  const refused = (entry: Record<string, unknown>, field: RegExp) =>
    assert.throws(
      () => settingsWith({ model3d: { ...MODEL3D, ...entry } }),
      (error: unknown) => {
        assert.ok(error instanceof SettingsError, String(error));
        assert.equal(error.code, "settings_invalid");
        assert.match(error.message, field);
        return true;
      },
    );
  refused({ forward: "+y" }, /forward/);
  refused({ size: "big" }, /size/);
  refused({ supportsSeed: "yes" }, /supportsSeed/);
  refused({ rigTypes: { biped: 3 } }, /rigTypes/);
  refused({ library: { biped: { idle: { clip: "preset:idle" } } } }, /library/);
  refused(
    { library: { biped: { idle: { clip: "preset:idle", loop: true, extra: 1 } } } },
    /library/,
  );
  refused({ keyedRouteOptions: { forward: "+z" } }, /keyedRouteOptions/);
});

test("a route on default fields keeps today's keys; a changed field gets a new key and digest", async () => {
  // Nothing keyed on any core default, on an override naming the defaults, or one restating them.
  for (const operation of ["model3d", "rig3d", "clips3d"]) {
    assert.equal(resolve(operation).keyedRouteOptions, undefined, operation);
    const d = defaultRoutes[operation]!;
    const restated = resolve(operation, {
      provider: "tripo",
      model: d.model,
      ...(d.forward !== undefined && { forward: d.forward }),
      ...(d.library !== undefined && { library: structuredClone(d.library) }),
      ...(d.rigTypes !== undefined && { rigTypes: { ...d.rigTypes } }),
    });
    assert.equal(restated.keyedRouteOptions, undefined, `${operation} restated`);
  }
  assert.equal(resolve("still").keyedRouteOptions, undefined);
  assert.equal(
    resolve("still", {
      provider: "gateway",
      model: "openai/gpt-image-2.6-sunburst",
      estimatedCostUsd: 1,
      size: "1024x1024",
    }).keyedRouteOptions,
    undefined,
  );

  const base = resolve("model3d");
  const turned = resolve("model3d", { ...MODEL3D, forward: "+z" });
  assert.deepEqual(turned.keyedRouteOptions, { forward: "+z" });
  assert.deepEqual(
    resolve("still", {
      provider: "gateway",
      model: "openai/gpt-image-2.6-sunburst",
      estimatedCostUsd: 1,
      size: "512x512",
    }).keyedRouteOptions,
    { size: "512x512" },
  );

  // The request digest's job: unchanged on the default, the changed field on the other.
  assert.equal(
    canonicalJson(jobOf("model3d", base)),
    canonicalJson({
      operation: "model3d",
      provider: "tripo",
      model: base.model,
      count: 1,
      estimatedCostUsd: base.estimatedCostUsd,
    }),
  );
  assert.deepEqual(jobOf("model3d", turned).routeOptions, { forward: "+z" });
  const planned = { operation: "model3d", model: base.model, estimatedCostUsd: 0.5 };
  assert.equal(jobsOf([planned], { model3d: base })[0]!.routeOptions, undefined);
  assert.deepEqual(jobsOf([planned], { model3d: turned })[0]!.routeOptions, { forward: "+z" });
  assert.equal(mergeJobs([jobOf("model3d", base), jobOf("model3d", turned)]).length, 2);

  // The call key: the default's is exactly the old field set; the changed field makes a new call.
  const bytes = encodePng(createRaster(1, 1));
  const reference: LoadedReference & { view: string } = {
    role: "turnaround",
    path: "front.png",
    mediaType: "image/png",
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    view: "front",
  };
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-route-fields-journal-")));
  const provider = new ScriptedProvider({
    image: () => ({ images: [] }),
    vision: () => ({ text: "" }),
    model: () => ({ handle: "h", glb: new Uint8Array([1, 2, 3]), costUsd: 0 }),
  });
  const call = (route: Route) =>
    withRunScope({ journal: new Journal(dir, "r-0000000000000000") }, () =>
      new Caller({
        provider,
        providerName: "tripo",
        budget: new Budget(1),
        routes: { model3d: route } as unknown as Routes,
      }).model3d("model3d", "a lantern", [reference]),
    );
  await call(base);
  await call(turned);
  assert.equal(provider.calls.length, 2, "the changed field made a new call");
  const fields = {
    operation: "model3d",
    provider: "tripo",
    model: base.model,
    prompt: "a lantern",
    referenceHashes: [reference.sha256],
  };
  const old = createHash("sha256")
    .update(canonicalJson({ ...fields, occurrence: undefined }))
    .digest("hex");
  const keys = readdirSync(join(dir, "calls"))
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.replace(/\.json$/, ""));
  assert.ok(keys.includes(old), "the default route keeps today's key byte for byte");
  assert.ok(keys.includes(callKey({ ...fields, routeOptions: { forward: "+z" } })));
  assert.equal(keys.length, 2);
});

test("a settings route naming an adapter's model route is keyed only on what it changes from that model route", () => {
  const adapter = {
    ...stabilityAdapter,
    modelRoutes: {
      "stable-audio-small": {
        model: "stable-audio-small",
        estimatedCostUsd: 0.01,
        supportsSeed: false,
        size: "512x512",
      },
    },
  };
  const audio = (entry: Record<string, unknown>) =>
    resolveRoute(
      {
        routes: {},
        roles: { audio: { provider: "stability", model: "stable-audio-small", ...entry } },
      } as never,
      "audio",
      [{ id: "stability", adapter }],
    );
  const plain = audio({});
  assert.equal(plain.size, "512x512");
  assert.equal(plain.supportsSeed, false);
  assert.equal(plain.keyedRouteOptions, undefined, "the model route's own fields are its defaults");
  assert.equal(
    audio({ size: "512x512" }).keyedRouteOptions,
    undefined,
    "restating them keys nothing",
  );
  assert.deepEqual(audio({ supportsSeed: true }).keyedRouteOptions, { supportsSeed: true });
});
