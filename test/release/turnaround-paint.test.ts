import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel, parseHex } from "../../src/image/raster.ts";
import { cut, picture, sheet } from "../fixtures/coat.ts";
import { figures, generate, requested } from "../fixtures/turnaround-ground.ts";

test("declared outlines, thin legs and cream on white retain every solid pixel", async () => {
  for (const [body, edge, width] of [
    ["#ffffff", "#fff1d4", 3],
    ["#466ea0", "#c82828", 3],
    ["#3c8c50", "#5a321e", 3],
    ["#fff1d4", "#1c1f1d", 2],
    ["#96643c", "#a5683e", 3],
    ["#fff1d4", "#6e6962", 3],
    ["#fff1d4", "#dcb7a2", 3],
    ["#646464", "#323296", 4],
    ["#5a6478", "#e6821e", 5],
    ["#5a6478", "#e6821e", 8],
    ["#fff1d4", "#6e8c3c", 5],
    ["#fff1d4", "#6e8c3c", 8],
  ] as const) {
    const paint = (x: number, y: number) => {
      if (width === 2 || width >= 5) return y < 36 ? body : x < width ? edge : undefined;
      const d = Math.min(x, y, 55 - x, 55 - y);
      if (body === "#ffffff") return d >= 2 && d <= 4 ? edge : body;
      return d < width ? edge : body;
    };
    const palette =
      edge === "#e6821e" ? ["#202020", "#f0f0f0", "#3c78c8", edge, "#508050"] : [body, edge];
    const { candidate, view } = await generate(palette, (bg) =>
      figures(bg, (x, y) => {
        const hex = paint(x, y);
        return hex ? parseHex(hex) : bg;
      }),
    );
    assert.ok(candidate.passed);
    assert.ok(requested(candidate.calls[0]!.prompt).every((c) => c === 0 || c === 255));
    const image = await view("front");
    for (let y = 0; y < 56; y++)
      for (let x = 0; x < 56; x++) {
        const hex = paint(x, y);
        if (hex) assert.deepEqual(getPixel(image, x + 4, y + 4), [...parseHex(hex), 255], hex);
      }
  }
});

test("a four-pixel declared blue outline sets a floor on a blue key", async () => {
  const { candidate, view } = await generate(
    ["#646464", "#323296", "#ff0000", "#00ff00", "#ff00ff", "#00ffff", "#ffff00"],
    (bg) => {
      assert.deepEqual(bg, [0, 0, 255]);
      return sheet(bg, (x, y) =>
        Math.min(x, y, 899 - x, 599 - y) < 4 ? [50, 50, 150] : [100, 100, 100],
      );
    },
  );
  assert.ok(candidate.passed);
  assert.deepEqual(getPixel(await view("front"), 5, 30), [50, 50, 150, 255]);
});

test("only flat eight-pixel squares beyond the allowance refuse a named view", async () => {
  for (const [excess, width, spread] of [
    [25, 8, 0],
    [26, 7, 0],
    [26, 8, 0],
    [26, 8, 23],
    [26, 8, 24],
    [26, 8, 25],
  ] as const) {
    const { candidate, view } = await generate(["#ffffff"], (bg) =>
      sheet(bg, (x, y) =>
        x < width && y >= 20 && y < 28
          ? [100, 100 + excess, x === 0 ? 100 - spread : 100]
          : [255, 255, 255],
      ),
    );
    const passed = excess === 25 || width < 8 || spread > 24;
    assert.equal(candidate.reasons.find((r) => r.check === "front:ground-overlap")?.passed, passed);
    assert.equal(candidate.passed, passed);
    if (!passed || excess === 25)
      assert.deepEqual(getPixel(await view("front"), 9, 26), [100, 100 + excess, 100, 255]);
  }
});

test("faint cream tint stops changing just beyond the scaled rim", () => {
  const tint = [230, 242, 191] as const;
  const { image, failed } = cut(
    picture(2, "#00ff00", (x, y) => (x < 17 && y < 100 ? tint : [255, 241, 212])),
    "#00ff00",
  );
  assert.deepEqual(failed, []);
  assert.deepEqual(getPixel(image, 19, 50), [255, 241, 212, 255]);
  assert.deepEqual(getPixel(image, 20, 50), [...tint, 255]);
});
