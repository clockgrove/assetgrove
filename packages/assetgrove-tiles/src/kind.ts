/**
 * The `tiles:terrain` kind: a terrain tile set between two named terrains, made as one sheet image
 * in an autotile layout (`corner-16` by default, a 4 × 4 grid of `kinds["tiles:terrain"].tileSize`
 * cells), checked exactly for its grid, its seam classes and each cell's corners. The model paints
 * each terrain's seamless texture; the pack composes the cells from the two (src/compose.ts).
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
  StyleBible,
  TargetProfile,
} from "@clockgrove/assetgrove/extension";
import { COMPOSE_VERSION, TRANSITIONS, composeSheet, composedGrid } from "./compose.ts";
import type { Composition, Transition } from "./compose.ts";
import { CORNER_NAMES, CORNER_SHARE, classMismatches, readCorners } from "./corner16.ts";
import { LABELS_OPERATION, generatedSheetLabels } from "./labels.ts";
import {
  BLOB47_LAYOUT,
  CORNER16_2X2_LAYOUT,
  CORNER16_LAYOUT,
  SIDE16_LAYOUT,
  autotileOf,
  cellBox,
  emptyCells,
  layoutNamed,
  parseCellAddress,
  sheetSize,
} from "./sheet.ts";
import type { Pixels, Sheet } from "./sheet.ts";

export const TILES_KIND = "tiles:terrain";
export const TEXTURE_OPERATION = "tiles:texture";
export const COMPOSE_STEP = "tiles:compose";
export const SEAMS_OPERATION = "tiles:seams";
export const GRID_CHECK = "tiles:grid";
export const CLASS_UNIFORMITY_CHECK = "tiles:class-uniformity";
export const CORNERS_CHECK = "tiles:corners";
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

/** The autotile layouts a `tiles:terrain` set is composed in; the first is the default. */
export const TERRAIN_LAYOUTS = [
  CORNER16_LAYOUT,
  BLOB47_LAYOUT,
  SIDE16_LAYOUT,
  CORNER16_2X2_LAYOUT,
] as const;

/** The sha256 of an image's pixels as core's transform steps record it (`pixelHash`). */
export const pixelHash = (image: Pixels): string =>
  createHash("sha256")
    .update(`rgba8 ${image.width}x${image.height}\n`)
    .update(image.data)
    .digest("hex");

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

export function tilesTerrainKind(context: ExtensionContext): AssetKind {
  const { z, raster } = context;
  const profileSchema = z.strictObject({ tileSize: z.number().int().positive() });
  const specSchema = z.looseObject({
    kind: z.string(),
    fields: z.looseObject({
      terrains: z.strictObject({ lower: z.string().min(1), upper: z.string().min(1) }),
      layout: z.enum(TERRAIN_LAYOUTS).optional(),
      transition: z.enum(TRANSITIONS).optional(),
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

  /** The spec's terrains, layout and transition, the last two defaulted. */
  function setOf(spec: AssetSpec): { terrains: Terrains; layout: string; transition: Transition } {
    const parsed = specSchema.safeParse(spec);
    if (!parsed.success)
      throw invalidInput(
        `a ${TILES_KIND} spec names its two terrains as fields.terrains { lower, upper }, and optionally fields.layout (${TERRAIN_LAYOUTS.join(", ")}) and fields.transition (${TRANSITIONS.join(", ")})`,
      );
    const { terrains, layout = CORNER16_LAYOUT, transition = "hard" } = parsed.data.fields;
    return { terrains, layout, transition };
  }
  const terrainsOf = (spec: AssetSpec): Terrains => setOf(spec).terrains;

  /** The sheet the kind makes for `spec` at the profile's tile size. */
  const sheetOf = (spec: AssetSpec, tileSize: number): Sheet => {
    const { layout } = setOf(spec);
    return { layout, grid: composedGrid(layout, tileSize) };
  };

  /** The reason a corner-16 check passes with on a set of another layout. */
  const otherLayout = (check: string, layout: string): Reason[] => [
    {
      check,
      source: "deterministic",
      passed: true,
      reason: `skipped: the set's layout is ${layout}, and ${check} judges the ${CORNER16_LAYOUT} table`,
    },
  ];

  const styleOf = (profile: TargetProfile, bible: StyleBible) =>
    raster.resolveStyle(profile.style, bible.palette);

  const gridCheck = sheetGridCheck(raster, ({ spec, profile }) =>
    sheetOf(spec, tilesProfileOf(profile).tileSize),
  );

  const classUniformityCheck: KindCheck = {
    name: CLASS_UNIFORMITY_CHECK,
    mode: "exact",
    source: "deterministic",
    run({ spec, profile, bible, output }: KindCheckInput): Reason[] {
      const { layout, grid } = sheetOf(spec, tilesProfileOf(profile).tileSize);
      if (layout !== CORNER16_LAYOUT) return otherLayout(CLASS_UNIFORMITY_CHECK, layout);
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
    run({ spec, profile, output }: KindCheckInput): Reason[] {
      const { layout, grid } = sheetOf(spec, tilesProfileOf(profile).tileSize);
      if (layout !== CORNER16_LAYOUT) return otherLayout(CORNERS_CHECK, layout);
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
      const { layout, grid } = sheetOf(spec, tileSize);
      const { lower, upper } = terrainsOf(spec);
      const atlas = raster.decode(output.bytes);
      // Each pure tile (all lower, then all upper, where the layout has one) repeated 2 × 2, side by side.
      const pure = [0, 1].flatMap((terrain) => {
        const tile = autotileOf(layout)?.tiles.find(
          (t) => t.terrain === terrain && Object.values(t.peering).every((bit) => bit === terrain),
        );
        return tile === undefined ? [] : [{ name: terrain === 0 ? lower : upper, cell: tile.cell }];
      });
      const wrap = raster.create(2 * pure.length * tileSize, 2 * tileSize);
      pure.forEach(({ cell }, n) => {
        const tile = raster.crop(atlas, cellBox(grid, parseCellAddress(cell, grid)!));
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
        `The first image is a ${layout} terrain tile set between ${lower} (lower) and ${upper} (upper): ${grid.columns * grid.rows} tiles of ${tileSize}px in a ${grid.columns} × ${grid.rows} grid. The second shows ${pure.map(({ name }) => `the pure ${name} tile`).join(" and ")}, ${pure.length > 1 ? "each " : ""}repeated 2 × 2.`,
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
      [TEXTURE_OPERATION]: "image",
      [SEAMS_OPERATION]: "decisions",
      [LABELS_OPERATION]: "vision",
    },
    profileSchema,
    specSchema,
    checks: [
      gridCheck,
      classUniformityCheck,
      cornersCheck,
      sheetPaletteCheck(raster),
      seamQualityCheck,
    ],
    planCandidate(spec, profile, routes) {
      tilesProfileOf(profile);
      terrainsOf(spec);
      const plan = (operation: string) => {
        const route = routes[operation];
        if (route === undefined) throw invalidInput(`no route for the ${operation} operation`);
        return { operation, model: route.model, estimatedCostUsd: route.estimatedCostUsd };
      };
      // Two texture calls, the lower terrain's then the upper's.
      return [
        plan(TEXTURE_OPERATION),
        plan(TEXTURE_OPERATION),
        plan(SEAMS_OPERATION),
        plan(LABELS_OPERATION),
      ];
    },
    ...generatedSheetLabels(z),
    async generate(ctx) {
      const { tileSize } = tilesProfileOf(ctx.profile);
      const { terrains, layout, transition } = setOf(ctx.spec);
      const style = styleOf(ctx.profile, ctx.bible);
      const sheet = sheetOf(ctx.spec, tileSize);
      /** One terrain's texture: one call, the image scaled to cover `tileSize` square, centred. */
      const texture = async (terrain: string) => {
        const prompt = context.prompt.withNote(
          [
            `A seamless, tileable texture of ${terrain} seen from above, for a ${tileSize}px game tile: ${terrain} fills the whole square image, edge to edge, and its left edge continues its right edge and its top edge its bottom edge, so copies placed side by side show no seam.`,
            "No objects, no border, no frame, no shading toward the edges, no text.",
            `Palette, use only these colours: ${ctx.bible.palette.join(", ")}.`,
            ...context.prompt.styleNotes(ctx.spec, ctx.bible).map((n) => `Style note: ${n}`),
          ].join("\n"),
          ctx.note,
        );
        const image = await ctx.call.image(TEXTURE_OPERATION, prompt, [], ctx.seed);
        const source = raster.decode(image.bytes);
        const scale = Math.max(tileSize / source.width, tileSize / source.height);
        const fitted = raster.scale(
          source,
          scale,
          { x: (tileSize - source.width * scale) / 2, y: (tileSize - source.height * scale) / 2 },
          { width: tileSize, height: tileSize },
          style.edges,
        );
        return { prompt, fitted };
      };
      const textures = await context.qa.concurrentCalls([
        () => texture(terrains.lower),
        () => texture(terrains.upper),
      ]);
      const [lower, upper] = textures as [(typeof textures)[0], (typeof textures)[0]];
      const composition: Composition = { layout, transition, seed: ctx.seed };
      const atlas = raster.applyStyle(composeSheet(lower.fitted, upper.fitted, composition), style);
      const autotile = autotileOf(layout);
      return {
        output: {
          mediaType: "image/png",
          extension: "png",
          bytes: raster.encodePng(atlas),
          fields: { ...sheet, terrains, autotile },
        },
        qa: { passed: true, reasons: [] },
        prompt: `${lower.prompt}\n\n${upper.prompt}`,
        parameters: { ...sheet, terrains, transition },
        // The record to compose the sheet again: the two textures (written beside the candidate),
        // every composition parameter and the style applied after it.
        steps: [
          {
            op: COMPOSE_STEP,
            params: {
              ...composition,
              tileSize,
              grid: sheet.grid,
              masks: { mode: autotile!.mode, rows: layoutNamed(layout)!.autotile!.rows },
              textures: { lower: "lower.png", upper: "upper.png" },
              style,
            },
            engine: { name: "@clockgrove/assetgrove-tiles compose", version: COMPOSE_VERSION },
            inputs: [pixelHash(lower.fitted), pixelHash(upper.fitted)],
            outputs: [pixelHash(atlas)],
          },
        ],
        artifacts: [
          { name: "lower.png", bytes: raster.encodePng(lower.fitted) },
          { name: "upper.png", bytes: raster.encodePng(upper.fitted) },
        ],
      };
    },
  };
}
