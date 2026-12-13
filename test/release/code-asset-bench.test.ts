import { test } from "node:test";
import assert from "node:assert/strict";
import { type BenchCandidate, deliveredMetadata } from "../../scripts/code-asset-bench.ts";
import { encodePng } from "../../src/image/raster.ts";

/** A 48x48 sprite with a transparent border, as both paths deliver `mushroom`. */
function sprite48(): Uint8Array {
  const data = new Uint8Array(48 * 48 * 4);
  for (let y = 8; y < 40; y++)
    for (let x = 8; x < 40; x++) data.set([200, 30, 30, 255], (y * 48 + x) * 4);
  return encodePng({ width: 48, height: 48, data });
}

function candidate(arm: string, returned: string): BenchCandidate {
  return {
    subject: "mushroom",
    kind: "sprite",
    arm,
    file: `mushroom-${arm}.png`,
    delivered: true,
    calls: [],
    retries: 0,
    call: {
      operation: arm === "nb3" ? "still" : `code-asset-${arm}`,
      model: "m",
      settings: {},
      references: 0,
      costUsd: 0,
      ms: 0,
      requestId: "r",
      output: {
        requested: { outputFormat: "png", background: "transparent" },
        returned: { size: returned, transparent: true, outputFormat: "png" },
      },
    },
    checks: { "output-settings": { passed: true, detail: "" } },
    passed: true,
  } as unknown as BenchCandidate;
}

test("the judge reads every arm's delivered 48x48 file, not nb3's 1024x1024 provider return", () => {
  const bytes = sprite48();
  const nb3 = deliveredMetadata(candidate("nb3", "1024x1024"), bytes);
  const code = deliveredMetadata(candidate("neon-low", "48x48"), bytes);
  const delivered = "asked 48x48, png, transparent; delivered file 48x48, png, transparent";
  assert.ok(nb3.startsWith(delivered), nb3);
  assert.ok(code.startsWith(delivered), code);
  assert.ok(nb3.includes("the provider returned 1024x1024 before the path fitted it to the file"));
  assert.ok(!code.includes("provider returned"), code);
  // Apart from naming the provider's return, both arms read the same.
  assert.equal(
    nb3.replace("; the provider returned 1024x1024 before the path fitted it to the file", ""),
    code,
  );
});
