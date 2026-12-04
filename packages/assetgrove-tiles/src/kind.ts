/**
 * The `tiles:terrain` kind: a corner-16 terrain tile set between two named terrains, made as one
 * sheet image (a 4 × 4 grid of `kinds["tiles:terrain"].tileSize` cells, `output.fields.layout`
 * `corner-16`), checked exactly for its grid, its seam classes and each cell's corners.
 */
import { createHash } from "node:crypto";
import type {
  AssetKind,
  AssetSpec,
  ExtensionContext,
  KindCheck,
  KindCheckInput,
  LoadedReference,
  Reason,
  StabilityEntry,
  StyleBible,
  TargetProfile,
} from "@clockgrove/assetgrove/extension";
import {
  CORNER16_TABLE,
  CORNER_NAMES,
  CORNER_SHARE,
  classMismatches,
  corner16Grid,
  readCorners,
  templateAtlas,
} from "./corner16.ts";
import { LABELS_OPERATION, generatedSheetLabels } from "./labels.ts";
import { CORNER16_LAYOUT, autotileOf, cellBox, emptyCells, sheetSize } from "./sheet.ts";
import type { Pixels, Sheet } from "./sheet.ts";

export const TILES_KIND = "tiles:terrain";
export const ATLAS_OPERATION = "tiles:atlas";
export const SEAMS_OPERATION = "tiles:seams";
export const GRID_CHECK = "tiles:grid";
export const CLASS_UNIFORMITY_CHECK = "tiles:class-uniformity";
export const CORNERS_CHECK = "tiles:corners";
/**
 * Whether the `tiles:atlas` route's model draws a corner-16 sheet in table order. A declaration
 * only: it carries no reasons, and its stability entries decide whether the kind generates at all.
 */
export const CORNER16_ORDER_CHECK = "tiles:corner16-order";
export const SEAM_QUALITY_CHECK = "tiles:seam-quality";
export const PALETTE_CHECK = "tiles:palette";

/** The profile's `kinds["tiles:terrain"]` block, without `values` and `layout`. */
export interface TilesProfile {
  tileSize: number;
}

/** The two terrains a set joins, from the spec's `fields.terrains`. */
export interface Terrains {
  lower: string;
  upper: string;
}

/** The flat greys the template reference draws the lower and the upper terrain in. */
export const TEMPLATE_LOWER = [0x40, 0x40, 0x40, 255] as const;
export const TEMPLATE_UPPER = [0xc0, 0xc0, 0xc0, 255] as const;

/** An error core maps to exit 2 `invalid_input` by its own code. */
function invalidInput(message: string): Error {
  return Object.assign(new Error(message), { code: "invalid_input" });
}

/** A `size` square texture of one colour. */
export function flatTexture(size: number, rgba: readonly number[]): Pixels {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { width: size, height: size, data };
}

function reference(role: string, path: string, bytes: Uint8Array): LoadedReference {
  return {
    role,
    path,
    mediaType: "image/png",
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

/**
 * The `tiles:grid` check: the sheet is the size its grid says, and no cell is empty where the
 * layout's autotile table needs one (an empty cell elsewhere, an optional one included, is kept, and
 * said so). `sheetOf` gives the sheet the output is held to.
 */
export function sheetGridCheck(
  raster: ExtensionContext["raster"],
  sheetOf: (input: KindCheckInput) => Sheet,
  /** True where every cell must be drawn whatever the layout's table says (`tiles:objects`). */
  everyCellDrawn: (layout: string) => boolean = () => false,
): KindCheck {
  return {
    name: GRID_CHECK,
    mode: "exact",
    source: "deterministic",
    run(input: KindCheckInput): Reason[] {
      const { profile, bible, output } = input;
      const { layout, grid } = sheetOf(input);
      const { threshold } = raster.resolveStyle(profile.style, bible.palette).alpha;
      const image = raster.decode(output.bytes);
      const base = { check: GRID_CHECK, source: "deterministic" } as const;
      const { width, height } = sheetSize(grid);
      const shape = `${grid.columns} × ${grid.rows} cells of ${grid.cellWidth} × ${grid.cellHeight} px`;
      if (image.width !== width || image.height !== height)
        return [
          {
            ...base,
            passed: false,
            reason: `the sheet is ${image.width} × ${image.height}, not ${width} × ${height} (${shape})`,
          },
        ];
      const empty = emptyCells(image, grid, threshold);
      if (empty.length === 0)
        return [
          {
            ...base,
            passed: true,
            reason: `the sheet is ${shape} (${width} × ${height}), no cell empty`,
          },
        ];
      const needed = new Set(
        autotileOf(layout)
          ?.tiles.filter((tile) => tile.optional !== true)
          .map((tile) => tile.cell),
      );
      const missing = everyCellDrawn(layout)
        ? empty
        : empty.filter((address) => needed.has(address));
      if (missing.length === 0)
        return [
          {
            ...base,
            passed: true,
            reason: `the sheet is ${shape} (${width} × ${height}); cells ${empty.join(", ")} are empty and kept as empty`,
          },
        ];
      return missing.map((address) => ({
        ...base,
        passed: false,
        reason: `cell ${address} is empty: no pixel at alpha ${threshold} or above`,
      }));
    },
  };
}

/**
 * The `tiles:palette` check: under a palette colour rule, every pixel at or above the alpha
 * threshold is one of the palette's colours (the profile's, else the bible's). Under the full
 * colour rule, or with no palette to hold it to, it passes as `skipped:`.
 */
export function sheetPaletteCheck(raster: ExtensionContext["raster"]): KindCheck {
  return {
    name: PALETTE_CHECK,
    mode: "exact",
    source: "deterministic",
    run({ profile, bible, output }: KindCheckInput): Reason[] {
      const base = { check: PALETTE_CHECK, source: "deterministic" } as const;
      const rule = profile.style?.color?.rule ?? "full";
      const palette = profile.style?.color?.palette ?? bible.palette;
      if (rule !== "palette" || palette.length === 0)
        return [
          {
            ...base,
            passed: true,
            reason:
              rule !== "palette"
                ? `skipped: the profile's colour rule is "${rule}", not palette`
                : "skipped: neither the profile nor the bible gives a palette",
          },
        ];
      const { threshold } = raster.resolveStyle(profile.style, palette).alpha;
      const allowed = new Set(palette.map((c) => c.trim().toLowerCase()));
      const image = raster.decode(output.bytes);
      const off = new Map<string, number>();
      for (let i = 0; i < image.data.length; i += 4) {
        if ((image.data[i + 3] ?? 0) < threshold) continue;
        const hex = raster.toHex([image.data[i]!, image.data[i + 1]!, image.data[i + 2]!]);
        if (!allowed.has(hex)) off.set(hex, (off.get(hex) ?? 0) + 1);
      }
      if (off.size === 0)
        return [
          {
            ...base,
            passed: true,
            reason: `every pixel at alpha ${threshold} or above is one of the ${allowed.size} palette colours`,
          },
        ];
      const pixels = [...off.values()].reduce((a, b) => a + b, 0);
      return [
        {
          ...base,
          passed: false,
          reason: `${pixels} px in ${off.size} colours are off the palette, for example ${[...off.keys()].slice(0, 3).join(", ")}`,
        },
      ];
    },
  };
}

export function tilesTerrainKind(
  context: ExtensionContext,
  stability: StabilityEntry[] = [],
): AssetKind {
  const { z, raster } = context;
  const profileSchema = z.strictObject({ tileSize: z.number().int().positive() });
  const specSchema = z.looseObject({
    kind: z.string(),
    fields: z.looseObject({
      terrains: z.strictObject({ lower: z.string().min(1), upper: z.string().min(1) }),
    }),
  });

  /** The kind's block of the profile, validated; its `values` and `layout` are core's. */
  function tilesProfileOf(profile: TargetProfile): TilesProfile {
    const block = profile.kinds?.[TILES_KIND];
    if (block === undefined)
      throw invalidInput(`the target profile has no kinds["${TILES_KIND}"] block (tileSize)`);
    const own = Object.fromEntries(
      Object.entries(block).filter(([field]) => field !== "values" && field !== "layout"),
    );
    const parsed = profileSchema.safeParse(own);
    if (!parsed.success)
      throw invalidInput(
        `kinds["${TILES_KIND}"] is invalid: ${parsed.error.issues
          .map((i) => `${i.path.join(".") || "(block)"} ${i.message}`)
          .join("; ")}`,
      );
    return parsed.data;
  }

  function terrainsOf(spec: AssetSpec): Terrains {
    const parsed = specSchema.safeParse(spec);
    if (!parsed.success)
      throw invalidInput(
        `a ${TILES_KIND} spec names its two terrains as fields.terrains { lower, upper }`,
      );
    return parsed.data.fields.terrains;
  }

  /** The sheet the kind makes at the profile's tile size. */
  const sheetOf = (tileSize: number): Sheet => ({
    layout: CORNER16_LAYOUT,
    grid: corner16Grid(tileSize),
  });

  const styleOf = (profile: TargetProfile, bible: StyleBible) =>
    raster.resolveStyle(profile.style, bible.palette);

  const gridCheck = sheetGridCheck(raster, ({ profile }) =>
    sheetOf(tilesProfileOf(profile).tileSize),
  );

  const classUniformityCheck: KindCheck = {
    name: CLASS_UNIFORMITY_CHECK,
    mode: "exact",
    source: "deterministic",
    run({ profile, bible, output }: KindCheckInput): Reason[] {
      const { grid } = sheetOf(tilesProfileOf(profile).tileSize);
      const base = { check: CLASS_UNIFORMITY_CHECK, source: "deterministic" } as const;
      const { rule } = styleOf(profile, bible).color;
      if (rule !== "palette")
        return [
          {
            ...base,
            passed: true,
            reason: `skipped: the profile's colour rule is "${rule}", not palette-indexed, so edge strips are not compared exactly`,
          },
        ];
      const image = raster.decode(output.bytes);
      const { width, height } = sheetSize(grid);
      if (image.width !== width || image.height !== height)
        return [
          {
            ...base,
            passed: true,
            reason: `skipped: the sheet is not ${width} × ${height} (${grid.columns} × ${grid.rows} cells of ${grid.cellWidth} × ${grid.cellHeight} px), which ${GRID_CHECK} reports`,
          },
        ];
      const mismatches = classMismatches(image, grid);
      if (mismatches.length === 0)
        return [
          {
            ...base,
            passed: true,
            reason: "every tile's edge strip matches its (side, corner-label pair) class",
          },
        ];
      return mismatches.map(({ index, address, side, pair, pixels }) => ({
        ...base,
        passed: false,
        reason: `cell ${address} (tile ${index}): its ${side} strip differs from its class (${side}, ${pair}) in ${pixels} px`,
      }));
    },
  };

  /**
   * Each cell's corners against its corner-16 table entry, the two terrains read from the sheet.
   * Exact and under every colour rule: a corner is read by nearest colour, not compared byte for
   * byte.
   */
  const cornersCheck: KindCheck = {
    name: CORNERS_CHECK,
    mode: "exact",
    source: "deterministic",
    run({ profile, output }: KindCheckInput): Reason[] {
      const { grid } = sheetOf(tilesProfileOf(profile).tileSize);
      const base = { check: CORNERS_CHECK, source: "deterministic" } as const;
      const image = raster.decode(output.bytes);
      const { width, height } = sheetSize(grid);
      if (image.width !== width || image.height !== height)
        return [
          {
            ...base,
            passed: true,
            reason: `skipped: the sheet is not ${width} × ${height} (${grid.columns} × ${grid.rows} cells of ${grid.cellWidth} × ${grid.cellHeight} px), which ${GRID_CHECK} reports`,
          },
        ];
      const wrong = readCorners(image, grid).filter((cell) => !cell.matches);
      if (wrong.length === 0)
        return [
          {
            ...base,
            passed: true,
            reason: `every cell's corners are its corner-16 table entry's (U upper, L lower, each read at a share of ${CORNER_SHARE} or more)`,
          },
        ];
      const list = (labels: Record<string, string>) =>
        CORNER_NAMES.map((c) => `${c.toUpperCase()} ${labels[c]}`).join(", ");
      return wrong.map(({ index, address, expected, found }) => ({
        ...base,
        passed: false,
        reason: `cell ${address} (tile ${index}): corners expected ${list({ ...expected })}; found ${list(found)} (U upper, L lower, ? mixed, - empty)`,
      }));
    },
  };

  const seamQualityCheck: KindCheck = {
    name: SEAM_QUALITY_CHECK,
    mode: "model",
    operation: SEAMS_OPERATION,
    version: "1",
    source: "decision",
    async run({ spec, profile, output }, call): Promise<Reason[]> {
      const { tileSize } = tilesProfileOf(profile);
      const { grid } = sheetOf(tileSize);
      const { lower, upper } = terrainsOf(spec);
      const atlas = raster.decode(output.bytes);
      // Each pure tile (0, all lower; 15, all upper) repeated 2 × 2, side by side.
      const wrap = raster.create(4 * tileSize, 2 * tileSize);
      [0, 15].forEach((index, n) => {
        const tile = raster.crop(atlas, cellBox(grid, CORNER16_TABLE[index]!));
        for (let y = 0; y < 2 * tileSize; y++)
          for (let x = 0; x < 2 * tileSize; x++)
            raster.setPixel(
              wrap,
              n * 2 * tileSize + x,
              y,
              raster.getPixel(tile, x % tileSize, y % tileSize),
            );
      });
      const { result } = await call.decide(
        SEAMS_OPERATION,
        `The first image is a corner-16 terrain tile set between ${lower} (lower) and ${upper} (upper): 16 tiles of ${tileSize}px in a 4 × 4 grid. The second shows the pure ${lower} tile and the pure ${upper} tile, each repeated 2 × 2.`,
        [
          reference("atlas", "atlas.png", output.bytes),
          reference("wrap", "wrap.png", raster.encodePng(wrap)),
        ],
        {
          type: "boolean",
          instructions: `Placed by their corner labels, does each seam between neighbouring tiles look continuous, and does each pure tile wrap with itself without a visible edge?`,
          whenTrue: "the seams look continuous and each pure tile wraps",
          whenFalse: "a seam or a pure tile's wrap shows a visible break",
        },
      );
      const answer = result.answer;
      const passed = answer.type === "boolean" && answer.probability >= 0.5;
      return [
        {
          check: SEAM_QUALITY_CHECK,
          passed,
          reason: passed
            ? "the seams look continuous and each pure tile wraps with itself"
            : "a seam or a pure tile's wrap shows a visible break",
          source: "decision",
        },
      ];
    },
  };

  return {
    kind: TILES_KIND,
    operations: {
      [ATLAS_OPERATION]: "image",
      [SEAMS_OPERATION]: "decisions",
      [LABELS_OPERATION]: "vision",
    },
    profileSchema,
    specSchema,
    checks: [
      gridCheck,
      classUniformityCheck,
      cornersCheck,
      seamQualityCheck,
      { name: CORNER16_ORDER_CHECK, mode: "model", version: "1", operation: ATLAS_OPERATION },
    ],
    stability,
    refuseGeneration(_spec, _profile, routes) {
      const model = routes[ATLAS_OPERATION]?.model;
      if (model === undefined) return;
      const measured = [
        ...stability,
        ...((context.settings as { terrainStability?: StabilityEntry[] }).terrainStability ?? []),
      ];
      if (
        measured.some(
          (e) =>
            e.checkId === CORNER16_ORDER_CHECK &&
            e.version === "1" &&
            e.model === model &&
            context.qa.qualifies(e),
        )
      )
        return;
      throw Object.assign(
        new Error(
          `${TILES_KIND} generation is refused on ${model} (operation ${ATLAS_OPERATION}): no image route draws a corner-16 sheet in table order yet (docs/decisions.md, #787), so every candidate would fail ${CORNERS_CHECK} and the spend would buy nothing. A terrain set comes another way: import a bought or hand-drawn corner-16 sheet as tiles:sheet (assetgrove import --spec, fields.layout "corner-16"); render one from 3D (docs/rendered-sprites.md) and import it so; or generate tiles:objects. Generation comes back on a route once a qualifying stability entry for ${CORNER16_ORDER_CHECK} on its model ships with the pack or is listed in the pack settings' terrainStability.`,
        ),
        { code: "route_unavailable" },
      );
    },
    planCandidate(spec, profile, routes) {
      tilesProfileOf(profile);
      terrainsOf(spec);
      const plan = (operation: string) => {
        const route = routes[operation];
        if (route === undefined) throw invalidInput(`no route for the ${operation} operation`);
        return { operation, model: route.model, estimatedCostUsd: route.estimatedCostUsd };
      };
      return [plan(ATLAS_OPERATION), plan(SEAMS_OPERATION), plan(LABELS_OPERATION)];
    },
    ...generatedSheetLabels(z),
    async generate(ctx) {
      const { tileSize } = tilesProfileOf(ctx.profile);
      const terrains = terrainsOf(ctx.spec);
      const style = styleOf(ctx.profile, ctx.bible);
      const sheet = sheetOf(tileSize);
      const { width, height } = sheetSize(sheet.grid);
      const template = templateAtlas(
        flatTexture(tileSize, TEMPLATE_LOWER),
        flatTexture(tileSize, TEMPLATE_UPPER),
      );
      const prompt = context.prompt.withNote(
        [
          `A corner-16 terrain tile set between ${terrains.lower} (the lower terrain) and ${terrains.upper} (the upper terrain), as one ${width} × ${height} image: 16 square tiles of ${tileSize}px in a 4 × 4 grid, no gaps, no borders.`,
          `The reference image is the layout: dark grey marks ${terrains.lower}, light grey marks ${terrains.upper}. Each tile's four corners are ${terrains.lower} or ${terrains.upper} as the reference shows, so tiles placed by their corners join seamlessly.`,
          `Tile 0 (top left) is all ${terrains.lower} and tile 15 (bottom right) all ${terrains.upper}; each must tile seamlessly with itself.`,
          `Palette, use only these colours: ${ctx.bible.palette.join(", ")}.`,
          ...context.prompt.styleNotes(ctx.spec, ctx.bible).map((n) => `Style note: ${n}`),
        ].join("\n"),
        ctx.note,
      );
      const image = await ctx.call.image(
        ATLAS_OPERATION,
        prompt,
        [reference("layout", "corner-16-template.png", raster.encodePng(template))],
        ctx.seed,
      );
      const source = raster.decode(image.bytes);
      const scale = Math.min(width / source.width, height / source.height);
      const fitted = raster.scale(
        source,
        scale,
        { x: (width - source.width * scale) / 2, y: (height - source.height * scale) / 2 },
        { width, height },
        style.edges,
      );
      const atlas = raster.applyStyle(fitted, style);
      return {
        output: {
          mediaType: "image/png",
          extension: "png",
          bytes: raster.encodePng(atlas),
          fields: { ...sheet, terrains, autotile: autotileOf(CORNER16_LAYOUT) },
        },
        qa: { passed: true, reasons: [] },
        prompt,
        parameters: { ...sheet, terrains },
      };
    },
  };
}
