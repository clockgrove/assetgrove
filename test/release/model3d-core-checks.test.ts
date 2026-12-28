import { character3dGenerator } from "../../src/model3d/generator.ts";
import { defaultRoutes } from "../../src/routes.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  boxAxes,
  coreModelChecks,
  coreModelSettings,
  MIN_BOUNDS_SHARE,
} from "../../src/model3d/core-checks.ts";
import type { CoreModelInput } from "../../src/model3d/core-checks.ts";
import { parseGlb, writeGlb } from "../../src/model3d/glb.ts";
import { qaPassed } from "../../src/model3d/qa.ts";
import type { SkeletonTemplate } from "../../src/model3d/rig/template.ts";
import { measure } from "../../src/model3d/scene.ts";
import { InputError } from "../../src/errors.ts";
import type { AssetSpec, Reason, TargetProfile } from "../../src/types.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";

const CLIPS = [{ name: "idle", durationS: 1, loopClosed: true }];
const BUDGETS = { triangles: 1000, textureMaxPx: 64, materials: 2, bones: 8, lods: 1 };

const profileOf = (model3d: Record<string, unknown> = {}) =>
  ({
    name: "t",
    model3d: { format: "glb", units: "m", budgets: BUDGETS, ...model3d },
  }) as unknown as TargetProfile;

const bytes = syntheticCharacter({ clips: CLIPS });
const glb = parseGlb(bytes);
const height = (() => {
  const b = measure(glb).bounds!;
  return b.max[1] - b.min[1];
})();
const jointNames = glb.json.skins![0]!.joints.map((n) => glb.json.nodes![n]!.name!);

const specOf = (extra: Record<string, unknown> = {}) =>
  ({
    kind: "character-3d",
    assetId: "a",
    gait: "quadruped",
    clips: ["idle"],
    heightM: height,
    ...extra,
  }) as unknown as AssetSpec;

const rigOf = (names: string[]) => ({
  templatePath: "rig/t.json",
  template: {
    joints: names.map((name, i) => ({
      name,
      parent: i === 0 ? null : names[i - 1],
      rest: [0, 0, 0],
    })),
    feet: [],
  } as unknown as SkeletonTemplate,
});

const run = (over: Partial<CoreModelInput> & { model3d?: Record<string, unknown> } = {}) => {
  const { model3d, ...rest } = over;
  return coreModelChecks({
    bytes,
    profile: profileOf(model3d),
    spec: specOf(),
    rig: rigOf(jointNames),
    ...rest,
  });
};

const find = (reasons: Reason[], check: string): Reason => {
  const found = reasons.find((r) => r.check === check);
  assert.ok(found, `no ${check} reason`);
  return found;
};

const failing = (reasons: Reason[]) => reasons.filter((r) => !r.passed).map((r) => r.check);

test("a passing model passes every check and QA, and gives the same answer twice", async () => {
  const reasons = await run();
  assert.deepEqual(
    reasons.map((r) => r.check),
    [
      "glb-container",
      "budget-triangles",
      "budget-textureMaxPx",
      "budget-materials",
      "budget-bones",
      "budget-lods",
      "bounds",
      "rig-template",
      "clip-idle",
    ],
  );
  assert.deepEqual(failing(reasons), []);
  assert.ok(reasons.every((r) => r.source === "deterministic"));
  assert.equal(qaPassed(reasons), true);
  assert.deepEqual(await run(), reasons);
});

test("bytes that are not a GLB, or a header with the wrong length, fail only the container", async () => {
  const text = new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0" } }));
  const short = await run({ bytes: text });
  assert.deepEqual(
    short.map((r) => [r.check, r.passed]),
    [["glb-container", false]],
  );
  assert.match(find(short, "glb-container").reason, /not a valid binary glTF/);

  const wrong = new Uint8Array(bytes);
  new DataView(wrong.buffer).setUint32(8, bytes.byteLength + 4, true);
  const reasons = await run({ bytes: wrong });
  assert.deepEqual(
    reasons.map((r) => [r.check, r.passed]),
    [["glb-container", false]],
  );
  assert.match(
    find(reasons, "glb-container").reason,
    new RegExp(`length of ${bytes.byteLength + 4} bytes, the file has ${bytes.byteLength}`),
  );
});

test("each budget over its limit fails alone, naming the field, the measured value and the limit", async () => {
  const cases: Array<{ key: string; bytes: Uint8Array; measured: number; limit: number }> = [
    {
      key: "triangles",
      bytes: syntheticCharacter({ clips: CLIPS, triangles: 3000 }),
      measured: 0,
      limit: 1000,
    },
    {
      key: "textureMaxPx",
      bytes: syntheticCharacter({ clips: CLIPS, textureSize: 128 }),
      measured: 128,
      limit: 64,
    },
    {
      key: "materials",
      bytes: syntheticCharacter({ clips: CLIPS, materials: 3 }),
      measured: 3,
      limit: 2,
    },
    {
      key: "bones",
      bytes: syntheticCharacter({ clips: CLIPS, joints: 9 }),
      measured: 9,
      limit: 8,
    },
  ];
  for (const c of cases) {
    const measures = measure(parseGlb(c.bytes)) as unknown as Record<string, number>;
    const measured = c.key === "triangles" ? measures[c.key]! : c.measured;
    assert.ok(measured > c.limit, `${c.key} fixture is over`);
    const reasons = await coreModelChecks({
      bytes: c.bytes,
      profile: profileOf(),
      spec: specOf({ heightM: undefined }),
    });
    assert.deepEqual(failing(reasons), [`budget-${c.key}`], c.key);
    assert.match(
      find(reasons, `budget-${c.key}`).reason,
      new RegExp(`${c.key} ${measured} over the budget of ${c.limit}`),
    );
  }

  const lod = parseGlb(bytes);
  lod.json.nodes![0]!.extensions = { MSFT_lod: { ids: [1, 2] } };
  const reasons = await run({ bytes: writeGlb(lod) });
  assert.deepEqual(failing(reasons), ["budget-lods"]);
  assert.match(find(reasons, "budget-lods").reason, /lods 3 over the budget of 1/);
});

test("a spec's tier and class replace the profile's budgets", async () => {
  const model3d = {
    tiers: { phone: { character: { triangles: 10 }, prop: { triangles: 100000 } } },
  };
  const character = await run({
    model3d,
    spec: specOf({ tier: "phone", tierClass: "character" }),
  });
  assert.deepEqual(failing(character), ["budget-triangles"]);
  assert.match(
    find(character, "budget-triangles").reason,
    /over the budget of 10 \(tier phone, class character\)/,
  );

  const prop = await run({ model3d, spec: specOf({ tier: "phone", tierClass: "prop" }) });
  assert.deepEqual(failing(prop), []);
  assert.match(find(prop, "budget-triangles").reason, /within 100000 \(tier phone, class prop\)/);

  assert.throws(
    () => coreModelSettings(profileOf(model3d), specOf({ tier: "console" })),
    (error: unknown) => error instanceof InputError && /"console"/.test(error.message),
  );
});

test("bounds are held to heightM at the profile's tolerance", async () => {
  const far = await run({ spec: specOf({ heightM: height * 2 }) });
  assert.deepEqual(failing(far), ["bounds"]);
  const text = find(far, "bounds").reason;
  assert.match(text, new RegExp(`height ${height} m`));
  assert.match(text, new RegExp(`heightM ${height * 2} m`));
  assert.match(text, /tolerance of .* m \(1%\)/);

  const wide = await run({
    spec: specOf({ heightM: height * 2 }),
    model3d: { boundsTolerance: 0.6 },
  });
  assert.deepEqual(failing(wide), []);
  assert.match(find(wide, "bounds").reason, /\(60%\)/);
});

test("a bounds box is checked on a prop-3d spec only, never on a character-3d spec", async () => {
  const box = { widthM: 1000, heightM: 1000, depthM: 1000 };
  const character = await run({ spec: specOf({ heightM: undefined, bounds: box }) });
  assert.deepEqual(
    character.filter((r) => r.check === "bounds"),
    [],
  );

  const prop = await run({
    spec: specOf({ kind: "prop-3d", heightM: undefined, bounds: box }),
  });
  assert.deepEqual(failing(prop), ["bounds"]);
});

test("a bounds box's shape floor holds at a fifth of a bound and fails just under it", async () => {
  const prop = (heightShare: number) => {
    const spec = specOf({ kind: "prop-3d", heightM: undefined });
    const axes = boxAxes(coreModelSettings(profileOf(), spec).forward);
    const b = measure(glb).bounds!;
    const extent = (axis: number) => b.max[axis]! - b.min[axis]!;
    const bounds = {
      widthM: extent(axes.width),
      heightM: height / heightShare,
      depthM: extent(axes.depth),
    };
    return run({ spec: specOf({ kind: "prop-3d", heightM: undefined, bounds }) });
  };
  const at = find(await prop(MIN_BOUNDS_SHARE), "bounds");
  assert.equal(at.passed, true, at.reason);

  // 19.97% rounds down, so the stated share is under the stated floor.
  const under = find(await prop(0.1997), "bounds");
  assert.equal(under.passed, false);
  assert.match(under.reason, /height .* is 19\.9% of its bound .*, under the shape floor of 20%$/);
});

test("the bones must match the rig template by name and in order", async () => {
  const renamed = await run({ rig: rigOf([jointNames[0]!, "elbow"]) });
  assert.deepEqual(failing(renamed), ["rig-template"]);
  const text = find(renamed, "rig-template").reason;
  assert.match(text, /missing elbow/);
  assert.match(text, /not in the template/);

  const reordered = await run({ rig: rigOf([...jointNames].reverse()) });
  assert.deepEqual(failing(reordered), ["rig-template"]);
  assert.match(
    find(reordered, "rig-template").reason,
    new RegExp(`bone 0 is "${jointNames[0]}", the template's is "${jointNames[1]}"`),
  );
});

test("each declared clip must be present by name with a duration above zero", async () => {
  const absent = await run({ spec: specOf({ clips: ["idle", "walk"] }) });
  assert.deepEqual(failing(absent), ["clip-walk"]);
  assert.match(find(absent, "clip-walk").reason, /no clip named "walk"/);

  const zero = await run({
    bytes: syntheticCharacter({ clips: [{ name: "idle", durationS: 0, loopClosed: true }] }),
  });
  assert.deepEqual(failing(zero), ["clip-idle"]);
  assert.match(find(zero, "clip-idle").reason, /"idle" lasts 0 ms/);

  const missing = await run({
    spec: specOf({ clips: ["idle", "walk"] }),
    missing: [{ family: "walk", why: "the library has no close clip" }],
  });
  assert.deepEqual(failing(missing), []);
  assert.match(
    find(missing, "clip-walk").reason,
    /^missing, not faked: the library has no close clip/,
  );

  const off = await run({ spec: specOf({ clips: ["idle", "walk"] }), clips: false });
  assert.deepEqual(
    off.filter((r) => r.check.startsWith("clip-")),
    [],
  );
});

test("character planning uses the generation budget across tiers", () => {
  const profile = profileOf({ tiers: { desktop: { triangles: 60000 } } });
  const spec = specOf({ tier: "desktop" });
  const jobs = character3dGenerator.planCandidate(spec, profile, defaultRoutes);
  assert.equal(jobs[0]?.model, "tripo/v3.1-20260211");
});
