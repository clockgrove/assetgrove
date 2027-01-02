import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRaster, encodePng, parseHex, type Raster } from "../image/raster.ts";
import { resampleTo } from "../image/resample.ts";
import type { Rgb, Size, TargetProfile } from "../types.ts";

export const PIECE_REVIEW = "piece-review.html";

type Display = NonNullable<TargetProfile["pieceDisplay"]>;
type Piece = { id: string; pixels: Raster };

function composite({ id, pixels }: Piece, ground: Rgb) {
  const image = createRaster(pixels.width, pixels.height);
  const source = pixels.data;
  for (let i = 0; i < source.length; i += 4) {
    const alpha = source[i + 3]! / 255;
    for (let c = 0; c < 3; c++)
      image.data[i + c] = Math.round(source[i + c]! * alpha + ground[c]! * (1 - alpha));
    image.data[i + 3] = 255;
  }
  return { id, image, source };
}

type Tile = ReturnType<typeof composite>;

// Ignore shared transparent padding so an isolated small but bright mark still counts.
function similar(a: Tile, b: Tile | Rgb) {
  const other = "image" in b ? b : undefined;
  const left = a.image.data;
  const right = "image" in b ? b.image.data : b;
  let difference = 0;
  let occupied = 0;
  for (let i = 0; i < left.length; i += 4) {
    if (!a.source[i + 3] && !other?.source[i + 3]) continue;
    occupied++;
    const j = other ? i : 0;
    difference += Math.max(
      Math.abs(left[i]! - right[j]!),
      Math.abs(left[i + 1]! - right[j + 1]!),
      Math.abs(left[i + 2]! - right[j + 2]!),
    );
  }
  return difference <= 24 * occupied;
}

export function checkGround(pieces: Piece[], ground: Display["grounds"][number]) {
  const rgb = parseHex(ground.color);
  const tiles = pieces.map((piece) => composite(piece, rgb));
  const pairs: [string, string][] = [];
  const faint: string[] = [];
  for (const [i, tile] of tiles.entries()) {
    if (similar(tile, rgb)) faint.push(tile.id);
    for (let j = i + 1; j < tiles.length; j++) {
      const next = tiles[j]!;
      if (similar(tile, next)) pairs.push([tile.id, next.id]);
    }
  }
  return { tiles, report: { ...ground, pairs, faint } };
}

export async function reviewPieces(
  runDir: string,
  pieces: Piece[],
  display: Display,
  edges: "antialiased" | "crisp",
  frame: Size,
  heights?: ReadonlyMap<string, number>,
  differences: Record<string, string[]> = {},
) {
  const scale = display.minEdge / Math.max(frame.width, frame.height);
  const width = Math.max(1, Math.round(frame.width * scale));
  const height = Math.max(1, Math.round(frame.height * scale));
  const scaled = display.grounds.length
    ? pieces.map(({ id, pixels }) => {
        const offset = {
          x: (width - pixels.width * scale) / 2,
          y: (height - frame.height * scale) / 2 + (frame.height - pixels.height) * scale,
        };
        return { id, pixels: resampleTo(pixels, scale, offset, { width, height }, edges) };
      })
    : [];
  // Inventory slugs, ground names and colours have restricted alphabets at input.
  const html = [
    '<html><head><meta charset="utf-8"/><title>Scene pieces</title></head><body>',
    `<h1>Scene pieces at ${display.minEdge} px</h1><p>View at 100% zoom. Follow a piece name for provenance.</p>`,
  ];
  if (Object.keys(differences).length) {
    html.push('<h2>Differences from descriptions</h2><div style="display:flex;flex-wrap:wrap">');
    for (const { id } of pieces) {
      const notes = differences[id];
      if (!notes) continue;
      const text = notes.join(" · ").replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`);
      html.push(
        `<figure><img alt="${id}" src="pieces/${id}/${id}.png"/><figcaption><a href="pieces/${id}/run.json">${id}</a> — ${text}</figcaption></figure>`,
      );
    }
    html.push("</div>");
  }
  if (heights) {
    const max = Math.max(...heights.values());
    html.push(
      '<h2>Set heights</h2><div style="overflow-x:auto"><div style="display:flex;align-items:flex-end;gap:12px;width:max-content;background:#ddd;border-bottom:2px solid">',
    );
    for (const { id, pixels } of pieces) {
      const height = heights.get(id)!;
      const png = Buffer.from(encodePng(pixels)).toString("base64");
      html.push(
        `<a href="pieces/${id}/run.json" title="${id} (${height})"><img alt="${id}" style="display:block;height:${256 * (height / max)}px" src="data:image/png;base64,${png}"/></a>`,
      );
    }
    html.push("</div></div>");
  }
  const grounds = display.grounds.map((ground) => {
    const { tiles, report } = checkGround(scaled, ground);
    html.push(`<h2>${ground.name} (${ground.color})</h2><div style="display:flex;flex-wrap:wrap">`);
    for (const { id, image } of tiles) {
      const png = Buffer.from(encodePng(image)).toString("base64");
      html.push(
        `<figure style="margin:8px;text-align:center"><div style="padding:12px;background:${ground.color}"><img alt="${id}" src="data:image/png;base64,${png}"/></div><figcaption><a href="pieces/${id}/run.json">${id}</a></figcaption></figure>`,
      );
    }
    html.push(
      `</div><p>Faint: ${report.faint.join(", ") || "none"}</p>`,
      `<p>Similar pairs: ${report.pairs.map((pair) => pair.join(" / ")).join(", ") || "none"}</p>`,
    );
    return report;
  });
  const review = join(runDir, PIECE_REVIEW);
  await writeFile(review, [...html, "</body></html>"].join("\n"));
  return { review, minEdge: display.minEdge, grounds };
}
