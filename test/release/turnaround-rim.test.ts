import assert from "node:assert/strict";
import { test } from "node:test";
import { cut, hair, checkHair } from "../fixtures/coat.ts";

test("cream, brown and white hair stays within both excess tails at every scale", () => {
  for (const scale of [0.5, 1, 2])
    for (const shade of ["#ffffff", "#fff1d4", "#99502d", undefined])
      for (const ground of ["#00ff00", "#ff00ff"]) {
        const { failed, image } = cut(hair(scale, ground, false, shade), ground);
        assert.deepEqual(failed, []);
        checkHair(image, scale, ground);
      }
});
