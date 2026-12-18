import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PREVIEW_MIN_PX } from "../../src/contact.ts";
import { imageSize } from "../../src/model3d/scene.ts";
import type { PickPreview } from "../../src/previews.ts";

/** Asserts a result lists previews, and each image one at least PREVIEW_MIN_PX on both edges. */
export function assertPhoneSized(previews: readonly PickPreview[] | undefined): void {
  assert.ok(previews && previews.length > 0, "a result lists previews");
  for (const p of previews.filter((p) => p.mediaType.startsWith("image/"))) {
    assert.ok((p.width ?? 0) >= PREVIEW_MIN_PX && (p.height ?? 0) >= PREVIEW_MIN_PX, p.path);
    assert.deepEqual(imageSize(readFileSync(p.path)), { width: p.width, height: p.height });
  }
}
