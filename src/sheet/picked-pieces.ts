import { sourceRecord } from "../image/region.ts";
import { join, resolve } from "node:path";
import { InputError } from "../errors.ts";
import { sameFilePath } from "../handoff.ts";
import { createRaster, decodeImage, encodePng } from "../image/raster.ts";
import { checkPixelCount, imageSize } from "../image/size.ts";
import { loadAsset, locateAsset, selectVersion } from "../library/actions.ts";
import type { Card } from "../library/card.ts";
import { libraryConfig, readOwnCard, scanCards } from "../library/write.ts";
import { localAssetMark } from "../local-use.ts";
import { type LibraryOrigin, termsProblems } from "../origin.ts";
import { loadReference, sha256 } from "../request.ts";
import type { AssetSpec, LoadedReference, Size, TargetProfile } from "../types.ts";

function checkReference(assetId: string, card: Card) {
  const problems = termsProblems(card.data["origin"] as LibraryOrigin | undefined, ["reference"]);
  if (problems.length) throw new InputError(`${assetId}: ${problems[0]!.reason}`);
}

export async function pickedPieces(
  pieces: AssetSpec[],
  profile: TargetProfile,
  target: string,
  frame: Size,
  palettePath?: string,
  setScale = false,
) {
  const { root } = libraryConfig(profile, target);
  const cards = scanCards(root);
  const reads: Record<string, string> = {};
  const hashes: Record<string, string> = {};
  const sources = new Map<string, LoadedReference>();
  let { width, height } = frame;
  for (const { assetId, kind, subject } of pieces) {
    const matches = cards.filter((c) => c.id === assetId);
    const card = matches[0];
    if (!card || matches.length !== 1 || card.kind !== kind || card.subject !== subject)
      throw new InputError(`expected one picked still for ${assetId}`);
    const asset = await loadAsset(locateAsset(join(card.dir, assetId + ".md")));
    const version = selectVersion(asset.record);
    checkReference(assetId, asset.card);
    const source = await loadReference(asset.mediaPath, "picked piece", ".");
    if (source.local || localAssetMark(assetId))
      throw new InputError(`${assetId} is marked for local use only`);
    if (card.sha256 !== version.sha256 || sourceRecord(source).sha256 !== version.sha256)
      throw new InputError(`changed picked piece: ${assetId}`);
    const size = imageSize(source.bytes);
    if (!size || (!setScale && (size.width !== frame.width || size.height !== frame.height)))
      throw new InputError(`profile frame does not match picked piece: ${assetId}`);
    width = Math.max(width, size.width);
    height = Math.max(height, size.height);
    sources.set(assetId, source);
    reads["picked/" + assetId] = asset.mediaPath;
    hashes["picked/" + assetId] = version.sha256;
  }
  let palette: LoadedReference | undefined;
  if (palettePath !== undefined) {
    for (const { dir, id, resource } of cards) {
      if (resource === undefined || !sameFilePath(resolve(dir, resource), palettePath)) continue;
      const card = await readOwnCard(join(dir, id + ".md"), root, dir);
      if (!card) throw new InputError(`missing palette card: ${id}`);
      checkReference(id, card);
    }
    palette = await loadReference(palettePath, "palette only", ".");
    hashes["palette"] = sourceRecord(palette).sha256;
  }

  // Rebuild in request order, including when a repair combines gaps from different sheets.
  function identity(
    wanted: AssetSpec[],
    { columns, rows }: { columns: number; rows: number },
  ): LoadedReference {
    checkPixelCount({ width: columns * width, height: rows * height });
    const sheet = createRaster(columns * width, rows * height);
    for (const [i, piece] of wanted.entries()) {
      const pixels = decodeImage(sources.get(piece.assetId)!.bytes);
      const left = (i % columns) * width + Math.floor(width / 2) - Math.floor(pixels.width / 2),
        top = (Math.floor(i / columns) + 1) * height - pixels.height;
      for (let y = 0; y < pixels.height; y++)
        sheet.data.set(
          pixels.data.subarray(y * pixels.width * 4, (y + 1) * pixels.width * 4),
          ((top + y) * sheet.width + left) * 4,
        );
    }
    const bytes = encodePng(sheet);
    return {
      path: "picked-pieces.png",
      role: "piece identity only",
      mediaType: "image/png",
      bytes,
      sha256: sha256(bytes),
    };
  }
  return { identity, palette, reads, hashes };
}
export type PickedPieces = Awaited<ReturnType<typeof pickedPieces>>;
