/**
 * What a loop preview MP4 is, as the Claude iPhone app needs it (#1079): H.264 (`avc1`), its index
 * (`moov`) before its media (`mdat`). Returns its frame count, the `stsz` sample count.
 */
import assert from "node:assert/strict";

export function mp4Frames(bytes: Uint8Array): number {
  const b = Buffer.from(bytes);
  assert.equal(b.toString("latin1", 4, 8), "ftyp");
  assert.ok(b.indexOf("moov") < b.indexOf("mdat"), "index first");
  assert.ok(b.includes("avc1"), "H.264");
  return b.readUInt32BE(b.indexOf("stsz") + 12);
}
