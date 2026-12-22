import { decodePng, encodePng, encodeReferencePng } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
import { sha256 } from "../request.ts";
import type { LoadedReference } from "../types.ts";

// Installed packs use the same helper for files they ship and inputs to model checks.
// Track only those buffers, so original user files and provider outputs stay byte-exact.
const encoded = new WeakSet<Uint8Array>();

export function encodeExtensionPng(raster: Raster): Uint8Array {
  const bytes = encodePng(raster);
  encoded.add(bytes);
  return bytes;
}

/** Restore the encoding journaled before adaptive filtering, including the candidate itself. */
export function extensionModelReference(ref: LoadedReference): LoadedReference {
  if (!encoded.has(ref.bytes)) return ref;
  const bytes = encodeReferencePng(decodePng(ref.bytes));
  return { ...ref, bytes, sha256: sha256(bytes) };
}
