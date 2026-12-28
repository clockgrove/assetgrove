import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { parseGlb } from "../../src/model3d/glb.ts";
import { appendAnimation } from "../../src/model3d/scene.ts";
import { sha256 } from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TripoProvider } from "../../src/gateway/tripo.ts";
import { realBudget, skipWithout } from "./budget.ts";

const skip = skipWithout("TRIPO_API_KEY");

test("tripo accepts the key and reports a balance", { skip }, async () => {
  const rb = realBudget();
  const tripo = rb.provider("tripo");
  const balance = await (tripo.provider as TripoProvider).balance();
  assert.equal(typeof balance, "number");
});

// A synthetic front view in a T pose, with separate legs and a contrasting face.
function biped() {
  const raster = createRaster(512, 512);
  for (let y = 0; y < 512; y++)
    for (let x = 0; x < 512; x++) {
      const dx = Math.abs(x - 256);
      const head = dx < 52 && y >= 32 && y < 138;
      const suit =
        (dx < 60 && y >= 138 && y < 300) ||
        (dx < 212 && y >= 150 && y < 188) ||
        (dx > 12 && dx < 58 && y >= 300 && y < 478);
      const eye = head && dx >= 16 && dx < 32 && y > 72 && y < 90;
      setPixel(
        raster,
        x,
        y,
        eye
          ? [16, 28, 40, 255]
          : head
            ? [245, 160, 60, 255]
            : suit
              ? [35, 92, 166, 255]
              : [255, 255, 255, 255],
      );
    }
  const bytes = encodePng(raster);
  return {
    role: "turnaround",
    path: "robot.png",
    view: "front",
    bytes,
    mediaType: "image/png",
    sha256: sha256(bytes),
  };
}

test("Tripo low-poly biped takes idle and walk under one dollar", {
  skip:
    skip ||
    (process.env["VERCEL_AI_GATEWAY_API_KEY"]
      ? "Run the paid Tripo check without the gateway key"
      : false),
}, async (t) => {
  const rb = realBudget(),
    what = "Tripo biped";
  const { caller, budget } = rb.caller(rb.provider("tripo"), 0.95, what, defaultRoutes, 1);
  await rb.cleared(what, async () => {
    const model = await caller.model3d("model3d", "robot", [biped()], undefined, 10000);
    t.diagnostic(`the model consumed ${model.credits} credits`);
    const rig = await caller.rig3d("rig3d", model.handle, "biped");
    const base = parseGlb(rig.glb);
    const joints = base.json.skins?.[0]?.joints;
    assert.ok(joints?.length);
    for (const joint of joints) assert.ok(base.json.nodes?.[joint]?.name);
    for (const clip of ["preset:idle", "preset:walk"]) {
      const result = await caller.clips3d("clips3d", rig.handle, [clip]);
      const index = result.animations?.[clip];
      assert.ok(index !== undefined);
      appendAnimation(base, parseGlb(result.glb), index);
    }
    assert.ok(budget.spentUsd <= 1);
  });
});
