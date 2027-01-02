import assert from "node:assert/strict";
import { test } from "node:test";
import { figures, generate, requested } from "../fixtures/turnaround-ground.ts";

test("a green badge in a full-colour photo rules out a green turnaround background", async () => {
  // Green alone has no excess in this palette, so palette-only selection would choose it.
  const palette = ["#884444", "#444488", "#884488", "#888844", "#448888"];
  const photo = figures([255, 255, 255], (x, y) =>
    x < 8 && y >= 20 && y < 28 ? [0, 255, 0] : [128, 128, 128],
  );
  const { candidate } = await generate(
    palette,
    (ground) => figures(ground, () => [128, 128, 128]),
    photo,
  );
  assert.notDeepEqual(requested(candidate.calls[0]!.prompt), [0, 255, 0]);
});
