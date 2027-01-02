import { createRaster, decodeImage, decodePng, encodePng } from "../image/raster.ts";
import { resampleTo } from "../image/resample.ts";
import { rasterSize } from "../image/size.ts";
import { sha256 } from "../request.ts";
import type { AssetSpec, LoadedReference } from "../types.ts";
import { blit, contactSheet } from "./import.ts";

interface Selected {
  differences: string[];
  differentObject?: boolean;
  cut: { png: Uint8Array };
}

export interface StateLink {
  own?: number;
  sibling?: number;
}

export function stateLinks(
  pieces: AssetSpec[],
  wanted: AssetSpec[],
  earlier: ReadonlyMap<string, Pick<Selected, "differences" | "differentObject">>,
  repair: boolean,
): StateLink[] {
  return wanted.map((piece) => {
    const siblings = pieces.filter(
      (p) => p.subject === piece.subject && p !== piece && earlier.has(p.assetId),
    );
    const sibling =
      siblings.find((p) => !earlier.get(p.assetId)!.differences.length) ??
      (repair ? undefined : siblings[0]);
    const original = repair && earlier.get(piece.assetId);
    return {
      ...(original && !(sibling && original.differentObject) && { own: pieces.indexOf(piece) + 1 }),
      ...(sibling && { sibling: pieces.indexOf(sibling) + 1 }),
    };
  });
}

export function linkedIds(links: StateLink[]) {
  return new Set(
    links.flatMap(({ own, sibling }) => [own, sibling].filter((id) => id !== undefined)),
  );
}

// Use the same inventory numbers as recognition, even when a drawing moved cells.
export function statePicture(
  pieces: AssetSpec[],
  selected: ReadonlyMap<string, Selected>,
  ids: Set<number>,
  style?: LoadedReference,
): LoadedReference {
  const cuts = [...ids].map((id) => selected.get(pieces[id - 1]!.assetId)!.cut.png);
  // Share the pixel budget across cuts before decoding a potentially large inventory.
  const limit = Math.floor(4096 / Math.sqrt(cuts.length));
  const sizes = cuts.map((png) => rasterSize(png)!);
  const size = {
    width: Math.min(limit, Math.max(40, ...sizes.map((s) => s.width))),
    height: Math.min(limit, Math.max(...sizes.map((s) => s.height))),
  };
  const frames = cuts.map((png) => {
    const image = decodePng(png);
    if (image.width === size.width && image.height === size.height) return image;
    const scale = Math.min(1, size.width / image.width, size.height / image.height);
    return resampleTo(
      image,
      scale,
      {
        x: Math.floor((size.width - image.width * scale) / 2),
        y: Math.floor((size.height - image.height * scale) / 2),
      },
      size,
      "antialiased",
    );
  });
  const states = contactSheet(frames, [...ids], size);
  let picture = states;
  if (style) {
    const sheet = decodeImage(style.bytes);
    picture = createRaster(Math.max(sheet.width, states.width), sheet.height + states.height);
    blit(picture, sheet, 0, 0);
    blit(picture, states, 0, sheet.height);
  }
  const bytes = encodePng(picture);
  return {
    bytes,
    mediaType: "image/png",
    path: "selected-states",
    role: style ? "piece sheet and states" : "piece states",
    sha256: sha256(bytes),
  };
}
