/**
 * The `video` call kind (#821): one image-to-video call reserves the route's estimate and records
 * the first frame's hash; a budget under the estimate refuses before the provider is called.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { Budget, BudgetExceededError } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { defaultRoutes, VIDEO_OPERATION } from "../../src/routes.ts";
import type { Routes } from "../../src/routes.ts";
import type { LoadedReference } from "../../src/types.ts";

const ESTIMATE = 0.35;
const bytes = new Uint8Array([1, 2, 3, 4]);
const first: LoadedReference = {
  role: "first-frame",
  path: "frames/0.png",
  mediaType: "image/png",
  bytes,
  sha256: createHash("sha256").update(bytes).digest("hex"),
};

function caller(budgetUsd: number) {
  const provider = new ScriptedProvider({
    image: () => ({ images: [] }),
    vision: () => ({ text: "" }),
    video: () => ({ video: { mediaType: "video/mp4", bytes: new Uint8Array([9, 9]) } }),
  });
  const routes = { [VIDEO_OPERATION]: defaultRoutes[VIDEO_OPERATION] } as unknown as Routes;
  const budget = new Budget(budgetUsd);
  return { provider, budget, caller: new Caller({ provider, budget, routes }) };
}

test("a video call reserves the route's estimate and records its first frame", async () => {
  const { provider, budget, caller: c } = caller(1);
  const video = await c.video(VIDEO_OPERATION, "a walk cycle", { first }, { durationS: 5 });
  assert.equal(video.mediaType, "video/mp4");
  assert.equal(budget.spentUsd, ESTIMATE);
  const record = c.records[0]!;
  assert.equal(record.operation, VIDEO_OPERATION);
  assert.equal(record.model, "klingai/kling-v2.6-i2v");
  assert.deepEqual(record.parameters["frames"], {
    first: { role: "first-frame", path: "frames/0.png", sha256: first.sha256 },
  });
  assert.deepEqual(
    provider.calls.map((call) => call.kind),
    ["video"],
  );
});

test("a budget below the video estimate refuses before the provider is called", async () => {
  const { provider, caller: c } = caller(0.34);
  await assert.rejects(c.video(VIDEO_OPERATION, "a walk cycle", { first }), BudgetExceededError);
  assert.equal(provider.calls.length, 0);
});
