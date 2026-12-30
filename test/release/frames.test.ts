import assert from "node:assert/strict";
import { test } from "node:test";
import { withLayoutParameters } from "../../src/frames.ts";

test("a strip's provenance parameters gain frame and frameCount only when the kind left them out", () => {
  const layout = { width: 4, height: 5, count: 3 };
  assert.deepEqual(withLayoutParameters("fx:strip", { a: 1 }, layout), {
    a: 1,
    frame: { width: 4, height: 5 },
    frameCount: 3,
  });
  const own = { frame: { width: 4, height: 5 }, frameCount: 3, anchor: { x: 1, y: 4 } };
  assert.equal(withLayoutParameters("sprite-strip", own, layout), own);
  assert.throws(() =>
    withLayoutParameters("fx:strip", { frame: { width: 4, height: 5 }, frameCount: 2 }, layout),
  );
});
