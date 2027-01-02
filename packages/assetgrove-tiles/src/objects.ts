/**
 * The `tiles:objects` kind: a generated sheet of nine unrelated object tiles on a 3 × 3 grid of
 * `kinds["tiles:objects"].tileSize` cells, layout `none`, every cell drawn. The model draws them on
 * a flat chroma background, which is made transparent before the sheet is fitted to its grid and
 * the profile's style is applied. The shape is the one the qualification run held to its grid
 * (docs/decisions/tiles.md#generated-tile-sheets-object-tiles-qualify-a-larger-autotile-layout-does-not).
 */
import type {
  AssetKind,
  AssetSpec,
  ExtensionContext,
  KindCheck,
  KindCheckInput,
  Reason,
  TargetProfile,
} from "@clockgrove/assetgrove/extension";
import { LABELS_OPERATION, generatedSheetLabels } from "./labels.ts";
import { sheetGridCheck, sheetPaletteCheck } from "./kind.ts";
import { NO_LAYOUT, cellBox, sheetCells, sheetSize } from "./sheet.ts";
import type { Pixels, Sheet, SheetGrid } from "./sheet.ts";

export const OBJECTS_KIND = "tiles:objects";
export const OBJECTS_OPERATION = "tiles:objects";
export const IN_CELL_CHECK = "tiles:in-cell";

/** The qualified shape: 9 objects, 3 columns by 3 rows. */
export const OBJECTS_COLUMNS = 3;
export const OBJECTS_ROWS = 3;
export const OBJECTS_COUNT = OBJECTS_COLUMNS * OBJECTS_ROWS;
/** The flat background the model is asked for; no palette colour should be near it. */
export const OBJECTS_BACKGROUND = "#ff00ff";
/** Pixels within this RGB distance of the sheet's border colour are background. */
export const BACKGROUND_TOLERANCE = 64;
/** The least share of its cell an object covers, so a speck is not an object. */
export const MIN_COVER = 0.05;

function invalidInput(message: string): Error {
  return Object.assign(new Error(message), { code: "invalid_input" });
}

/** The 3 × 3 grid of `tileSize` square cells, no margin and no spacing. */
export const objectsGrid = (tileSize: number): SheetGrid => ({
  cellWidth: tileSize,
  cellHeight: tileSize,
  columns: OBJECTS_COLUMNS,
  rows: OBJECTS_ROWS,
  margin: 0,
  spacing: 0,
});

/** The prompt for `objects` in cell order, with the bible’s palette guidance; `notes` are the bible's style notes. */
export function objectsPrompt(
  objects: readonly string[],
  palette: string,
  notes: readonly string[] = [],
): string {
  return [
    `A sprite sheet of ${objects.length} game objects for a top-down 2D game: ${objects.join(", ")}.`,
    `Exactly ${OBJECTS_COLUMNS} columns and ${OBJECTS_ROWS} rows of equal square cells, one object centred in each cell, in that order from the top left. Each object sits wholly inside its cell with empty space around it; nothing crosses from one cell into another.`,
    `A flat solid ${OBJECTS_BACKGROUND} background everywhere that is not an object. No grid lines, no borders, no labels, no text, no shadows on the background.`,
    ...(palette.length > 0 ? [palette] : []),
    ...notes.map((n) => `Style note: ${n}`),
  ].join("\n");
}

/** A copy of `image` whose pixels near its border's median colour are transparent. */
export function clearBackground(image: Pixels): Pixels {
  const { width, height, data } = image;
  const border: number[][] = [[], [], []];
  const push = (x: number, y: number) => {
    const at = (y * width + x) * 4;
    for (let c = 0; c < 3; c++) border[c]!.push(data[at + c]!);
  };
  for (let x = 0; x < width; x++) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    push(0, y);
    push(width - 1, y);
  }
  const bg = border.map((values) => values.sort((a, b) => a - b)[values.length >> 1]!);
  const out = new Uint8Array(data);
  for (let i = 0; i < out.length; i += 4) {
    const d = Math.hypot(out[i]! - bg[0]!, out[i + 1]! - bg[1]!, out[i + 2]! - bg[2]!);
    if (d <= BACKGROUND_TOLERANCE) out[i + 3] = 0;
  }
  return { width, height, data: out };
}

/**
 * What keeps each object from sitting inside its cell: a pixel at or above `threshold` on the
 * cell's outermost ring (the grid cuts the object), or an object under `MIN_COVER` of the cell.
 */
export function inCellProblems(image: Pixels, grid: SheetGrid, threshold: number): string[] {
  const problems: string[] = [];
  for (const cell of sheetCells(grid)) {
    const { x, y, width, height } = cellBox(grid, cell);
    let ring = 0;
    let area = 0;
    for (let py = y; py < y + height; py++)
      for (let px = x; px < x + width; px++) {
        if ((image.data[(py * image.width + px) * 4 + 3] ?? 0) < threshold) continue;
        area++;
        if (px === x || py === y || px === x + width - 1 || py === y + height - 1) ring++;
      }
    if (ring > 0)
      problems.push(
        `cell ${cell.address}: ${ring} px on the cell's edge, so the grid cuts its object`,
      );
    if (area < MIN_COVER * width * height)
      problems.push(
        `cell ${cell.address}: its object covers ${area} px, under ${MIN_COVER * 100}% of the cell`,
      );
  }
  return problems;
}

export function tilesObjectsKind(context: ExtensionContext): AssetKind {
  const { z, raster } = context;
  const profileSchema = z.strictObject({ tileSize: z.number().int().positive() });
  const specSchema = z.looseObject({
    kind: z.string(),
    fields: z.looseObject({
      objects: z.array(z.string().trim().min(1)).length(OBJECTS_COUNT),
    }),
  });

  function tileSizeOf(profile: TargetProfile): number {
    const block = profile.kinds?.[OBJECTS_KIND];
    if (block === undefined)
      throw invalidInput(`the target profile has no kinds["${OBJECTS_KIND}"] block (tileSize)`);
    const own = Object.fromEntries(
      Object.entries(block).filter(([field]) => field !== "values" && field !== "layout"),
    );
    const parsed = profileSchema.safeParse(own);
    if (!parsed.success)
      throw invalidInput(
        `kinds["${OBJECTS_KIND}"] is invalid: ${parsed.error.issues
          .map((i) => `${i.path.join(".") || "(block)"} ${i.message}`)
          .join("; ")}`,
      );
    return parsed.data.tileSize;
  }

  function objectsOf(spec: AssetSpec): string[] {
    const parsed = specSchema.safeParse(spec);
    if (!parsed.success)
      throw invalidInput(
        `a ${OBJECTS_KIND} spec names its ${OBJECTS_COUNT} objects, in cell order, as fields.objects`,
      );
    return parsed.data.fields.objects;
  }

  const sheetOf = (profile: TargetProfile): Sheet => ({
    layout: NO_LAYOUT,
    grid: objectsGrid(tileSizeOf(profile)),
  });

  const inCellCheck: KindCheck = {
    name: IN_CELL_CHECK,
    mode: "exact",
    source: "deterministic",
    run({ profile, bible, output }: KindCheckInput): Reason[] {
      const { grid } = sheetOf(profile);
      const base = { check: IN_CELL_CHECK, source: "deterministic" } as const;
      const image = raster.decode(output.bytes);
      const { width, height } = sheetSize(grid);
      if (image.width !== width || image.height !== height)
        return [
          {
            ...base,
            passed: true,
            reason: `skipped: the sheet is not ${width} × ${height}, which tiles:grid reports`,
          },
        ];
      const { threshold } = raster.resolveStyle(profile.style, bible.palette).alpha;
      const problems = inCellProblems(image, grid, threshold);
      if (problems.length === 0)
        return [{ ...base, passed: true, reason: "each object sits inside its own cell" }];
      return problems.map((reason) => ({ ...base, passed: false, reason }));
    },
  };

  return {
    kind: OBJECTS_KIND,
    operations: { [OBJECTS_OPERATION]: "image", [LABELS_OPERATION]: "vision" },
    profileSchema,
    specSchema,
    checks: [
      sheetGridCheck(
        raster,
        ({ profile }) => sheetOf(profile),
        () => true,
      ),
      sheetPaletteCheck(raster),
      inCellCheck,
    ],
    planCandidate(spec, profile, routes) {
      tileSizeOf(profile);
      objectsOf(spec);
      return [OBJECTS_OPERATION, LABELS_OPERATION].map((operation) => {
        const route = routes[operation];
        if (route === undefined) throw invalidInput(`no route for the ${operation} operation`);
        return { operation, model: route.model, estimatedCostUsd: route.estimatedCostUsd };
      });
    },
    ...generatedSheetLabels(z),
    async generate(ctx) {
      const sheet = sheetOf(ctx.profile);
      const objects = objectsOf(ctx.spec);
      const style = raster.resolveStyle(ctx.profile.style, ctx.bible.palette);
      const { width, height } = sheetSize(sheet.grid);
      const prompt = context.prompt.withNote(
        objectsPrompt(
          objects,
          ctx.bible.palette.length ? context.prompt.paletteLine(ctx.bible, style.color) : "",
          context.prompt.styleNotes(ctx.spec, ctx.bible),
        ),
        ctx.note,
      );
      const image = await ctx.call.image(OBJECTS_OPERATION, prompt, [], ctx.seed);
      const source = clearBackground(raster.decode(image.bytes));
      const scale = Math.min(width / source.width, height / source.height);
      const fitted = raster.scale(
        source,
        scale,
        { x: (width - source.width * scale) / 2, y: (height - source.height * scale) / 2 },
        { width, height },
        style.edges,
      );
      const fields = { ...sheet, objects };
      return {
        output: {
          mediaType: "image/png",
          extension: "png",
          bytes: raster.encodePng(raster.applyStyle(fitted, style)),
          fields,
        },
        qa: { passed: true, reasons: [] },
        prompt,
        parameters: fields,
      };
    },
  };
}
