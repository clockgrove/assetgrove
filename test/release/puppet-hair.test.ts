import { test } from "node:test";
import { setPixel } from "../../src/image/raster.ts";
import { isolated } from "../../src/puppet/cut.ts";
import { resolveStyle } from "../../src/style.ts";
import { checkHair, hair, picture } from "../fixtures/coat.ts";

test("flat and transparent lifts clean both excess tails on cream, brown and white hair", () => {
  for (const shade of ["#ffffff", "#fff1d4", "#99502d", undefined])
    for (const ground of ["#00ff00", "#ff00ff"])
      for (const transparent of [true, false]) {
        const side = picture(1, ground, () => [100, 100, 100], true);
        if (ground === "#ff00ff") setPixel(side, 200, 200, [0, 255, 0, 255]);
        const edit = hair(1, ground, transparent, shade);
        const clean = isolated(edit, side, resolveStyle(undefined), true, "body");
        checkHair(clean, 1, ground);
      }
});
