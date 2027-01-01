import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel, parseHex } from "../../src/image/raster.ts";
import { figures, generate, requested } from "../fixtures/turnaround-ground.ts";

test("declared outlines, thin legs and cream on white retain every solid pixel", async () => {
  for (const [body, edge, width] of [
    ["#ffffff", "#fff1d4", 3],
    ["#466ea0", "#c82828", 3],
    ["#3c8c50", "#5a321e", 3],
    ["#fff1d4", "#1c1f1d", 3],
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
      if (width >= 5) return y < 36 ? body : x < width ? edge : undefined;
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

test("a wide undeclared tint and an open near-ground marking refuse the named view", async () => {
  for (const open of [false, true]) {
    const { candidate, view } = await generate(["#fff1d4"], (bg) =>
      figures(bg, (x, y) =>
        x >= 20 && x < 25 && y >= 20 && y < (open ? 56 : 25)
          ? open
            ? [20, 254, 17]
            : [128, 248, 106]
          : [255, 241, 212],
      ),
    );
    assert.equal(candidate.reasons.find((r) => r.check === "front:ground-overlap")?.passed, false);
    assert.equal(candidate.passed, false);
    if (!open) assert.deepEqual(getPixel(await view("front"), 26, 26), [128, 248, 106, 255]);
  }
});

test("a four-pixel declared blue outline sets a floor on a blue key", async () => {
  const { candidate, view } = await generate(
    ["#646464", "#323296", "#ff0000", "#00ff00", "#ff00ff", "#00ffff", "#ffff00"],
    (bg) => {
      assert.deepEqual(bg, [0, 0, 255]);
      return figures(bg, (x, y) =>
        Math.min(x, y, 55 - x, 55 - y) < 4 ? [50, 50, 150] : [100, 100, 100],
      );
    },
  );
  assert.ok(candidate.passed);
  assert.deepEqual(getPixel(await view("front"), 5, 30), [50, 50, 150, 255]);
});

test("the tenth-span allowance and five-pixel patch boundary protect solid paint", async () => {
  for (const [excess, width] of [
    [25, 5],
    [26, 4],
    [26, 5],
  ] as const) {
    const { candidate, view } = await generate(["#ffffff"], (bg) =>
      figures(bg, (x, y) =>
        x >= 20 && x < 20 + width && y >= 20 && y < 25 ? [100, 100 + excess, 100] : [255, 255, 255],
      ),
    );
    assert.equal(candidate.passed, excess === 25 || width === 4);
    if (width === 5)
      assert.deepEqual(getPixel(await view("front"), 26, 26), [100, 100 + excess, 100, 255]);
  }
});
