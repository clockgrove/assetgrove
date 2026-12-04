import assert from "node:assert/strict";
import test from "node:test";
import {
  edgeHaloReasons,
  frameFringe,
  fringeShare,
  matteBackground,
} from "../../src/animation/halo.ts";
import { animationQa } from "../../src/animation/qa.ts";
import { DEFAULT_THRESHOLDS, thresholdsFor } from "../../src/animation/templates.ts";
import { encodePng } from "../../src/image/raster.ts";
import { resolveStyle } from "../../src/style.ts";
import { fringeCases, outlinedSprite } from "../fixtures/fringe.ts";

const thresholds = thresholdsFor(undefined);

test("the fringe measure decides every labelled fixture at the default", () => {
  for (const c of fringeCases()) {
    const background = matteBackground(c.transforms);
    assert.ok(background, `${c.name}: the matte's background is in its provenance`);
    const reasons = edgeHaloReasons([c.frame], thresholds, [background]);
    const halo = reasons.filter((r) => r.check === "edge-halo");
    const passed = halo.every((r) => r.passed);
    assert.equal(passed ? "pass" : "fail", c.label, `${c.name}: ${c.why}\n${halo[0]?.reason}`);
    if (!passed) {
      assert.match(
        halo[0]!.reason,
        /^frame 1: \d+ of \d+ edge pixels are closer to the matte's background #ece8e0 than to the figure's interior within 4 px \(\d+\.\d%, limit 8\.0%\)$/,
      );
    } else {
      assert.match(halo[0]!.reason, /closer to the matte's background #ece8e0.*\(limit 8\.0%\)$/);
    }
  }
});

test("the shares the default was set from: no passing fixture over 0%, the fringe at 21.7%", () => {
  const shares = Object.fromEntries(
    fringeCases().map((c) => [
      c.name,
      Number(fringeShare(frameFringe(c.frame, c.background)).toFixed(3)),
    ]),
  );
  assert.deepEqual(shares, {
    "pale-fringe": 0.217,
    "pale-clean": 0,
    "dark-soft": 0,
    "painterly-soft": 0,
  });
  assert.equal(DEFAULT_THRESHOLDS.edgeFringeShare, 0.08);
});

test("the 64-distance measure misses the pale fringe and rejects the painterly edge", () => {
  const byName = new Map(fringeCases().map((c) => [c.name, c]));
  const without = (name: string) =>
    edgeHaloReasons([byName.get(name)!.frame], thresholds).filter((r) => r.check === "edge-halo");
  assert.ok(without("pale-fringe").every((r) => r.passed));
  const painterly = without("painterly-soft");
  assert.equal(painterly[0]!.passed, false);
  assert.match(painterly[0]!.reason, /soft edge pixels carry a colour more than 64/);
});

test("the fringe check is exact: the same bytes give the same reasons", () => {
  for (const c of fringeCases()) {
    const background = matteBackground(c.transforms);
    const a = edgeHaloReasons([c.frame], thresholds, [background]);
    const copy = { ...c.frame, data: Uint8Array.from(c.frame.data) };
    const b = edgeHaloReasons([copy], thresholds, [background]);
    assert.deepEqual(a, b);
    assert.deepEqual(encodePng(copy), encodePng(c.frame));
  }
});

test("animation QA measures a frame with a known background by its fringe, any other the old way", () => {
  const byName = new Map(fringeCases().map((c) => [c.name, c]));
  const fringed = byName.get("pale-fringe")!;
  const painterly = byName.get("painterly-soft")!;
  const style = resolveStyle({ alpha: { mode: "soft" }, color: { rule: "full" } });
  const input = {
    frames: [painterly.frame, fringed.frame],
    frame: { width: fringed.frame.width, height: fringed.frame.height },
    anchor: { x: 28, y: 55 },
    family: "idle",
  };
  const known = animationQa({ ...input, backgrounds: ["#ece8e0", "#ece8e0"] }, {}, style);
  assert.deepEqual(
    known.reasons.filter((r) => r.check === "edge-halo").map((r) => [r.passed, r.frames]),
    [[false, [2]]],
  );
  const unknown = animationQa(input, {}, style);
  assert.deepEqual(
    unknown.reasons.filter((r) => r.check === "edge-halo").map((r) => [r.passed, r.frames]),
    [[false, [1]]],
  );
  // A profile's own limit applies.
  const relaxed = animationQa(
    { ...input, backgrounds: ["#ece8e0", "#ece8e0"] },
    { animation: { thresholds: { edgeFringeShare: 0.3 } } },
    style,
  );
  assert.ok(relaxed.reasons.filter((r) => r.check === "edge-halo").every((r) => r.passed));
  assert.equal(relaxed.thresholds.edgeFringeShare, 0.3);
});

test("a mix of matted and unmatted frames gets a passing reason per measure", () => {
  const clean = fringeCases().find((c) => c.name === "pale-clean")!;
  const reasons = edgeHaloReasons([clean.frame, clean.frame], thresholds, ["#ece8e0", undefined]);
  const halo = reasons.filter((r) => r.check === "edge-halo");
  assert.equal(halo.length, 2);
  assert.ok(halo.every((r) => r.passed));
  assert.match(halo[0]!.reason, /^every matted frame's edge/);
  assert.match(halo[1]!.reason, /^every other frame's soft edge/);
});

test("the matte's background is read from the last unmixing matte step", () => {
  assert.equal(
    matteBackground([
      { op: "slice" },
      { op: "matte", mode: "unmix", background: "#102030" },
      { op: "binarize", threshold: 128 },
    ]),
    "#102030",
  );
  assert.equal(
    matteBackground([{ op: "matte", mode: "source-alpha", background: "#ffffff" }]),
    undefined,
  );
  assert.equal(matteBackground([{ op: "slice" }]), undefined);
  assert.equal(matteBackground(undefined), undefined);
});

test("edgeFringeShare is validated as a share", () => {
  assert.throws(
    () => thresholdsFor({ animation: { thresholds: { edgeFringeShare: 1.5 } } }),
    /edgeFringeShare must be within 0\.\.1/,
  );
});

test("on a styled binary-alpha strip, as qa and fix-frame read it, a drawn outline is not a fringe", () => {
  // The 32 × 32 sprite as the style left it: the dark backdrop cut out, the outline kept (#779).
  const frame = outlinedSprite(1, [40, 40, 40]);
  for (let i = 0; i < frame.data.length; i += 4) {
    if (frame.data[i] === 40 && frame.data[i + 1] === 40) frame.data.fill(0, i, i + 4);
  }
  const input = {
    frames: [frame],
    frame: { width: 32, height: 32 },
    anchor: { x: 16, y: 31 },
    family: "idle",
    backgrounds: ["#282828"],
  };
  const halo = (mode: "binary" | "soft") =>
    animationQa(input, {}, resolveStyle({ alpha: { mode }, color: { rule: "full" } }))
      .reasons.filter((r) => r.check === "edge-halo" && !r.passed)
      .map((r) => r.reason);
  assert.deepEqual(halo("binary"), []);
  // Soft alpha keeps the matte's background and its measure.
  assert.match(halo("soft")[0] ?? "", /closer to the matte's background #282828/);
});
