/**
 * The qualification run for generated tile sheets (#691), which is also the pixel-art spike: does
 * any image route Assetgrove calls today draw a tile sheet that holds a grid and a palette?
 *
 * `node scripts/tile-sheet-qualify.ts run <model> <shape> <out-dir>` asks `<model>` for the fixed
 * briefs of `<shape>` (`objects` or `blob47`), one image each, puts every image through the
 * post-processing a kind would ship (a flat background made transparent for object tiles, fitted to
 * the grid, the pixel-art style: binary alpha, palette snap, crisp edges) and judges it with the
 * exact checks. It stops a shape once it has failed more sheets than the bar allows. It writes each
 * source image, fitted sheet and verdict to `<out-dir>`, never into the repository: the record is
 * this script, its briefs and the counts in docs/decisions.md.
 *
 * `node scripts/tile-sheet-qualify.ts judge <out-dir>` judges what a run wrote again, for free.
 *
 * Needs VERCEL_AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint the provider is
 * pointed at (a relay). The real checks' ledger (`ASSETGROVE_REAL_LEDGER`) counts every call.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { applyStyle } from "../src/image/apply-style.ts";
import { createRaster, decodeImage, encodePng, parseHex, toHex } from "../src/image/raster.ts";
import type { Raster } from "../src/image/raster.ts";
import { resampleTo } from "../src/image/resample.ts";
import type { LoadedReference } from "../src/types.ts";
import { sha256 } from "../src/request.ts";
import { defaultRoutes, GATEWAY_MODEL_ROUTES } from "../src/routes.ts";
import type { Routes } from "../src/routes.ts";
import { resolveStyle } from "../src/style.ts";
import {
  cellBox,
  emptyCells,
  sheetCells,
  sheetSize,
} from "../packages/assetgrove-tiles/src/sheet.ts";
import type { SheetGrid } from "../packages/assetgrove-tiles/src/sheet.ts";
import type { AssetKind, ExtensionContext } from "../src/extension/api.ts";
import { extensionContext, sampleBible, sampleProfile } from "../src/testing/index.ts";
import { realBudget } from "../test/real/budget.ts";

/** The pixel-art profile: 16 px cells, binary alpha, a made-up 16-colour palette, crisp edges. */
const CELL = 16;
const PALETTE = [
  "#1a1c2c",
  "#3b2f3f",
  "#6a4a3a",
  "#a5714b",
  "#e3b57a",
  "#f4f1e0",
  "#8a8f99",
  "#4a5260",
  "#2f5d3a",
  "#5c9a3c",
  "#a8d060",
  "#2a4f7f",
  "#4f8fc8",
  "#9fd4ec",
  "#b83a3a",
  "#e0a030",
];
const STYLE = resolveStyle(
  { alpha: { mode: "binary" }, color: { rule: "palette", palette: PALETTE }, edges: "crisp" },
  PALETTE,
);

/** The bar, fixed before the run: 6 of 8 sheets pass every check. */
const SHEETS = 8;
const PASSES_NEEDED = 6;
/** Measured upper bound of one image call at these sizes on the candidate routes. */
const IMAGE_ESTIMATE_USD = 0.08;

type Shape = "objects" | "blob47" | "objects9";

const OBJECT_BRIEFS = [
  "a wooden crate, a clay pot, a round bush, a grey rock, a tree stump, a wooden signpost",
  "a cooking pot, a kettle, a loaf of bread, a mug, a frying pan, a wooden spoon",
  "a hammer, a saw, a shovel, a watering can, a lantern, a coil of rope",
  "a red apple, a pear, a carrot, a mushroom, a bunch of grapes, a pumpkin",
  "a treasure chest, a key, a gold coin, a gem, a scroll, a potion bottle",
  "a wooden chair, a small table, a bed, a bookshelf, a barrel, a rug",
  "a fence post, a hay bale, a bucket, a wheelbarrow, a scarecrow, a beehive",
  "a candle, a book, an hourglass, a globe, a quill and ink pot, a telescope",
];

/** Three more objects per brief for `objects9`, the shipped kind's 3 × 3 shape at 1024x1024. */
const MORE_OBJECTS = [
  "a log, a mossy boulder, a flower bed",
  "a teapot, a bowl of soup, a cheese wheel",
  "a pickaxe, a toolbox, a ladder",
  "a lemon, a cabbage, a slice of watermelon",
  "a crown, a ring, a pouch of coins",
  "a lamp, a wardrobe, a cushion",
  "a trough, a milk can, a sack of grain",
  "a map, a compass, a magnifying glass",
];

const BLOB_BRIEFS: Array<[lower: string, upper: string]> = [
  ["dirt", "grass"],
  ["sand", "water"],
  ["grass", "stone path"],
  ["water", "sand"],
  ["dirt", "cobblestone"],
  ["grass", "snow"],
  ["stone floor", "moss"],
  ["sand", "rock"],
];

/** The object-tile grid: 3 × 2 cells, every one drawn, requested at 1536x1024. */
const OBJECT_GRID: SheetGrid = {
  cellWidth: CELL,
  cellHeight: CELL,
  columns: 3,
  rows: 2,
  margin: 0,
  spacing: 0,
};
const OBJECT_SIZE = "1536x1024";
/** A flat chroma background no palette colour is near. */
const BACKGROUND = "#ff00ff";

/**
 * The 47-tile blob: a tile of the upper terrain whose 8 neighbours each continue it or not, a
 * corner counting only when both its sides do. Bits N 1, NE 2, E 4, SE 8, S 16, SW 32, W 64,
 * NW 128; tile `i` is the `i`-th such mask in ascending order, at column `i % 7`, row
 * `floor(i / 7)` of a 7 × 7 grid whose last two cells are not part of the layout.
 */
const N = 1;
const NE = 2;
const E = 4;
const SE = 8;
const S = 16;
const SW = 32;
const W = 64;
const NW = 128;
const BLOB_MASKS: readonly number[] = Array.from({ length: 256 }, (_, m) => m).filter((m) => {
  const corner = (c: number, a: number, b: number) =>
    (m & c) === 0 || ((m & a) !== 0 && (m & b) !== 0);
  return corner(NE, N, E) && corner(SE, S, E) && corner(SW, S, W) && corner(NW, N, W);
});
const BLOB_GRID: SheetGrid = {
  cellWidth: CELL,
  cellHeight: CELL,
  columns: 7,
  rows: 7,
  margin: 0,
  spacing: 0,
};
const BLOB_SIZE = "1024x1024";
const LOWER = "#404040";
const UPPER = "#c0c0c0";

type Side = "north" | "east" | "south" | "west";
/** Each side's own bit, and its two ends in the order the side is read (left to right, top to bottom). */
const SIDE_BITS: Record<Side, { main: number; ends: [[number, number], [number, number]] }> = {
  north: {
    main: N,
    ends: [
      [W, NW],
      [E, NE],
    ],
  },
  south: {
    main: S,
    ends: [
      [W, SW],
      [E, SE],
    ],
  },
  west: {
    main: W,
    ends: [
      [N, NW],
      [S, SW],
    ],
  },
  east: {
    main: E,
    ends: [
      [N, NE],
      [S, SE],
    ],
  },
};

/**
 * A side's class: what the tile's edge along that side must look like. Without the side's
 * neighbour the strip is the terrain's border, open at an end whose neighbour continues it. With
 * it, each end is a border (that end's neighbour does not continue), an inner corner (it does but
 * the diagonal does not) or full.
 */
function blobClass(mask: number, side: Side): string {
  const { main, ends } = SIDE_BITS[side];
  const has = (bit: number) => (mask & bit) !== 0;
  if (!has(main)) return `${side}:edge:${ends.map(([e]) => (has(e) ? "open" : "end")).join("-")}`;
  return `${side}:inner:${ends
    .map(([e, d]) => (!has(e) ? "border" : has(d) ? "full" : "corner"))
    .join("-")}`;
}

function blobTemplate(side: number): Raster {
  const out = createRaster(BLOB_GRID.columns * side, BLOB_GRID.rows * side);
  const lower = [...parseHex(LOWER), 255] as const;
  const upper = [...parseHex(UPPER), 255] as const;
  const third = side / 3;
  BLOB_MASKS.forEach((mask, i) => {
    const cx = (i % 7) * side;
    const cy = Math.floor(i / 7) * side;
    // The 3 × 3 sub-cells: centre always upper, each side and corner as its bit says.
    const sub = [
      [NW, N, NE],
      [W, -1, E],
      [SW, S, SE],
    ];
    for (let y = 0; y < side; y++)
      for (let x = 0; x < side; x++) {
        const bit = sub[Math.min(2, Math.floor(y / third))]![Math.min(2, Math.floor(x / third))]!;
        const on = bit === -1 || (mask & bit) !== 0;
        out.data.set(on ? upper : lower, ((cy + y) * out.width + cx + x) * 4);
      }
  });
  return out;
}

function reference(role: string, path: string, bytes: Uint8Array): LoadedReference {
  return { role, path, mediaType: "image/png", bytes, sha256: sha256(bytes) };
}

function promptOf(shape: Shape, brief: number): string {
  const palette = `Palette, use only these colours: ${PALETTE.join(", ")}.`;
  if (shape === "objects")
    return [
      `A pixel-art sprite sheet of 6 game objects for a top-down 2D game: ${OBJECT_BRIEFS[brief]}.`,
      "Exactly 3 columns and 2 rows of equal square cells, one object centred in each cell, in that order from the top left. Each object sits wholly inside its cell with empty space around it; nothing crosses from one cell into another.",
      `A flat solid ${BACKGROUND} background everywhere that is not an object. No grid lines, no borders, no labels, no text, no shadows on the background.`,
      "Crisp pixel art with hard edges, each object drawn as if 16 × 16 pixels.",
      palette,
    ].join("\n");
  const [lower, upper] = BLOB_BRIEFS[brief]!;
  return [
    `A pixel-art autotile set of 47 square tiles in a 7 × 7 grid (the last two cells of the bottom row empty), as one image: ${upper} (the upper terrain) over ${lower} (the lower terrain), for a top-down 2D game. No gaps, no borders, no grid lines, no labels.`,
    `The reference image is the layout: in each tile, dark grey marks ${lower} and light grey marks ${upper}. Draw each tile with ${upper} exactly where the reference has light grey, so that tiles placed by their neighbours join seamlessly: every tile edge that meets the same kind of neighbour is drawn identically.`,
    "Crisp pixel art with hard edges, each tile drawn as if 16 × 16 pixels.",
    palette,
  ].join("\n");
}

/** The post-processing a kind would ship: fit the grid, centred, crisp; then the pixel-art style. */
function fit(source: Raster, grid: SheetGrid, shape: Shape): Raster {
  const image = shape === "objects" ? clearBackground(source) : source;
  const { width, height } = sheetSize(grid);
  const scale = Math.min(width / image.width, height / image.height);
  const fitted = resampleTo(
    image,
    scale,
    { x: (width - image.width * scale) / 2, y: (height - image.height * scale) / 2 },
    { width, height },
    "crisp",
  );
  return applyStyle(fitted, STYLE);
}

interface Verdict {
  passed: boolean;
  reasons: string[];
}

const opaque = (image: Raster, x: number, y: number) =>
  (image.data[(y * image.width + x) * 4 + 3] ?? 0) >= STYLE.alpha.threshold;

function judge(sheet: Raster, shape: Shape): Verdict {
  const grid = shape === "objects" ? OBJECT_GRID : BLOB_GRID;
  const reasons: string[] = [];
  // tiles:grid: the exact size, and no drawn cell empty.
  const { width, height } = sheetSize(grid);
  if (sheet.width !== width || sheet.height !== height)
    reasons.push(`size ${sheet.width} × ${sheet.height}, not ${width} × ${height}`);
  const drawn = sheetCells(grid).filter((_, i) => shape === "objects" || i < BLOB_MASKS.length);
  const empty = new Set(emptyCells(sheet, grid, STYLE.alpha.threshold));
  for (const cell of drawn)
    if (empty.has(cell.address)) reasons.push(`cell ${cell.address} is empty`);
  // Palette: every opaque pixel a palette colour.
  const allowed = new Set(PALETTE);
  let off = 0;
  for (let y = 0; y < sheet.height; y++)
    for (let x = 0; x < sheet.width; x++) {
      if (!opaque(sheet, x, y)) continue;
      const at = (y * sheet.width + x) * 4;
      if (!allowed.has(toHex([sheet.data[at]!, sheet.data[at + 1]!, sheet.data[at + 2]!]))) off++;
    }
  if (off > 0) reasons.push(`${off} opaque px off the palette`);
  if (shape === "objects") {
    for (const cell of drawn) {
      const box = cellBox(grid, cell);
      let ring = 0;
      let area = 0;
      for (let y = box.y; y < box.y + box.height; y++)
        for (let x = box.x; x < box.x + box.width; x++) {
          if (!opaque(sheet, x, y)) continue;
          area++;
          if (
            x === box.x ||
            y === box.y ||
            x === box.x + box.width - 1 ||
            y === box.y + box.height - 1
          )
            ring++;
        }
      if (ring > 0)
        reasons.push(`cell ${cell.address}: ${ring} px on its border ring (cut by the grid)`);
      if (area < 0.05 * box.width * box.height)
        reasons.push(`cell ${cell.address}: its object covers ${area} px, under 5% of the cell`);
    }
  } else {
    // Class uniformity: tiles whose side has the same neighbour pattern share that edge strip.
    const strips = new Map<string, Array<{ index: number; strip: string }>>();
    BLOB_MASKS.forEach((mask, index) => {
      const box = cellBox(grid, { column: index % 7, row: Math.floor(index / 7) });
      for (const side of ["north", "east", "south", "west"] as Side[]) {
        const px: string[] = [];
        for (let k = 0; k < CELL; k++) {
          const x = side === "west" ? box.x : side === "east" ? box.x + CELL - 1 : box.x + k;
          const y = side === "north" ? box.y : side === "south" ? box.y + CELL - 1 : box.y + k;
          const at = (y * sheet.width + x) * 4;
          px.push(Array.from(sheet.data.subarray(at, at + 4)).join(","));
        }
        const key = blobClass(mask, side);
        strips.set(key, [...(strips.get(key) ?? []), { index, strip: px.join(";") }]);
      }
    });
    let classes = 0;
    let off = 0;
    for (const [key, members] of strips) {
      if (members.length < 2) continue;
      classes++;
      const counts = new Map<string, number>();
      for (const m of members) counts.set(m.strip, (counts.get(m.strip) ?? 0) + 1);
      const best = Math.max(...counts.values());
      if (best < members.length) {
        off += members.length - best;
        reasons.push(`class ${key}: ${members.length - best} of ${members.length} tiles differ`);
      }
    }
    if (off > 0) reasons.unshift(`${off} edge strips off their class, over ${classes} classes`);
  }
  return { passed: reasons.length === 0, reasons };
}

function budgetFor() {
  const baseURL = process.env["AI_GATEWAY_BASE_URL"];
  return realBudget({
    providers: {
      "vercel-ai-gateway": {
        limit: { kind: "key-budget", usd: 8 },
        ...(baseURL !== undefined && baseURL !== "" && { baseURL }),
      },
    },
  });
}

async function run(model: string, shape: Shape, out: string): Promise<void> {
  const dir = join(out, model.replace("/", "__"), shape);
  await mkdir(dir, { recursive: true });
  const rb = budgetFor();
  const gateway = rb.provider("vercel-ai-gateway");
  const route = {
    ...GATEWAY_MODEL_ROUTES["openai/gpt-image-2"]!,
    model,
    size: shape === "objects" ? OBJECT_SIZE : BLOB_SIZE,
    estimatedCostUsd: IMAGE_ESTIMATE_USD,
  };
  const routes: Routes = {
    ...defaultRoutes,
    sheet: route,
    // The shipped kind's operation takes the `image` role's default, `still` (1024x1024).
    "tiles:objects": {
      ...GATEWAY_MODEL_ROUTES["openai/gpt-image-2"]!,
      model,
      estimatedCostUsd: IMAGE_ESTIMATE_USD,
    },
  };
  const { caller } = rb.caller(
    gateway,
    SHEETS * IMAGE_ESTIMATE_USD,
    `#691 ${model} ${shape}`,
    routes,
  );
  const references =
    shape === "blob47"
      ? [reference("layout", "blob-47-template.png", encodePng(blobTemplate(48)))]
      : [];
  let passes = 0;
  let fails = 0;
  for (let brief = 0; brief < SHEETS && fails <= SHEETS - PASSES_NEEDED; brief++) {
    const file = join(dir, `${brief}.source.png`);
    if (!existsSync(file)) {
      let bytes: Uint8Array;
      try {
        if (shape === "objects9") {
          const generated = await rb.cleared(`#691 ${model}`, () =>
            OBJECTS9.kind.generate({
              spec: objects9Spec(brief),
              specDir: out,
              bible: OBJECTS9.bible,
              bibleDir: out,
              profile: OBJECTS9.profile,
              call: caller,
              index: 0,
              seed: brief,
            }),
          );
          bytes = generated.output.bytes;
        } else {
          const image = await rb.cleared(`#691 ${model}`, () =>
            caller.image("sheet", promptOf(shape, brief), references),
          );
          bytes = image.bytes;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await writeFile(join(dir, `${brief}.error.txt`), `${message}\n`);
        console.log(`${model} ${shape} ${brief}: call failed: ${message}`);
        fails++;
        continue;
      }
      await writeFile(file, bytes);
    }
    const verdict = await judgeFile(file, shape, dir, brief);
    if (verdict.passed) passes++;
    else fails++;
  }
  console.log(
    `${model} ${shape}: ${passes} passed, ${fails} failed; budget left $${rb.budgetLeftUsd().toFixed(4)}`,
  );
}

/**
 * The shipped `tiles:objects` kind on the pixel-art profile, its bible carrying the palette. The
 * pack imports core by its package name, which only the pack resolves (run with
 * `--conditions=assetgrove-source`), so it is loaded by a path core's type check does not follow.
 */
const PACK_OBJECTS: string = "../packages/assetgrove-tiles/src/objects.ts";
const { tilesObjectsKind, clearBackground } = (await import(PACK_OBJECTS)) as {
  tilesObjectsKind: (context: ExtensionContext) => AssetKind;
  /** The flat background made transparent, as the kind does before fitting. */
  clearBackground: (image: Raster) => Raster;
};
const OBJECTS9 = {
  kind: tilesObjectsKind(extensionContext("tiles")),
  bible: sampleBible({
    palette: PALETTE,
    notes: ["Crisp pixel art with hard edges, each object drawn as if 16 × 16 pixels."],
  }),
  profile: sampleProfile({
    style: {
      alpha: { mode: "binary" },
      color: { rule: "palette", palette: PALETTE },
      edges: "crisp",
    },
    kinds: { "tiles:objects": { tileSize: CELL } },
  }),
};

function objects9Spec(brief: number) {
  return {
    kind: "tiles:objects",
    assetId: `qualify-${brief}`,
    fields: { objects: `${OBJECT_BRIEFS[brief]}, ${MORE_OBJECTS[brief]}`.split(", ") },
  };
}

/** The kind's own exact checks on its output: what `stage` filters by. */
async function judgeObjects9(file: string, brief: number): Promise<Verdict> {
  const output = {
    mediaType: "image/png",
    extension: "png",
    bytes: new Uint8Array(await readFile(file)),
    fields: {},
  };
  const reasons: string[] = [];
  for (const check of OBJECTS9.kind.checks ?? []) {
    if (check.mode !== "exact") continue;
    const input = {
      spec: objects9Spec(brief),
      profile: OBJECTS9.profile,
      bible: OBJECTS9.bible,
      output,
    };
    for (const r of await check.run!(input, undefined as never))
      if (!r.passed) reasons.push(`${r.check}: ${r.reason}`);
  }
  return { passed: reasons.length === 0, reasons };
}

async function judgeFile(file: string, shape: Shape, dir: string, brief: number): Promise<Verdict> {
  if (shape === "objects9") {
    const verdict = await judgeObjects9(file, brief);
    await writeFile(
      join(dir, `${brief}.verdict.json`),
      `${JSON.stringify({ brief, ...verdict }, null, 2)}\n`,
    );
    console.log(
      `${shape} ${brief}: ${verdict.passed ? "pass" : "fail"}${verdict.reasons.length ? ` (${verdict.reasons.slice(0, 4).join("; ")})` : ""}`,
    );
    return verdict;
  }
  const source = decodeImage(new Uint8Array(await readFile(file)));
  const sheet = fit(source, shape === "objects" ? OBJECT_GRID : BLOB_GRID, shape);
  await writeFile(join(dir, `${brief}.fitted.png`), encodePng(sheet));
  const verdict = judge(sheet, shape);
  const record = { brief, source: `${source.width}x${source.height}`, ...verdict };
  await writeFile(join(dir, `${brief}.verdict.json`), `${JSON.stringify(record, null, 2)}\n`);
  console.log(
    `${shape} ${brief}: ${verdict.passed ? "pass" : "fail"}${verdict.reasons.length ? ` (${verdict.reasons.slice(0, 4).join("; ")}${verdict.reasons.length > 4 ? "; …" : ""})` : ""}`,
  );
  return verdict;
}

async function judgeAll(out: string): Promise<void> {
  for (const model of await readdir(out))
    for (const shape of ["objects", "blob47", "objects9"] as Shape[]) {
      const dir = join(out, model, shape);
      if (!existsSync(dir)) continue;
      let passes = 0;
      let total = 0;
      for (const name of (await readdir(dir)).filter((n) => n.endsWith(".source.png")).sort()) {
        const brief = Number(name.split(".")[0]);
        total++;
        if ((await judgeFile(join(dir, name), shape, dir, brief)).passed) passes++;
      }
      const errors = (await readdir(dir)).filter((n) => n.endsWith(".error.txt")).length;
      console.log(
        `${model} ${shape}: ${passes} of ${total + errors} passed (${errors} failed calls)`,
      );
    }
}

const [command, ...args] = process.argv.slice(2);
if (command === "run" && args.length === 3 && ["objects", "blob47", "objects9"].includes(args[1]!))
  await run(args[0]!, args[1] as Shape, args[2]!);
else if (command === "judge" && args.length === 1) await judgeAll(args[0]!);
else if (command === "template" && args.length === 1)
  await writeFile(args[0]!, encodePng(blobTemplate(48)));
else {
  console.error(
    "usage: node scripts/tile-sheet-qualify.ts run <model> <objects|blob47|objects9> <out-dir> | judge <out-dir> | template <file.png>",
  );
  process.exitCode = 2;
}
