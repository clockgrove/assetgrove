/**
 * The `tiles:sheet` kind: a tile sheet made elsewhere (bought or hand-drawn), imported by cell. Its
 * bytes are kept as given; the kind records the layout and the grid and checks them exactly.
 */
import type { AssetKind, ExtensionContext } from "@clockgrove/assetgrove/extension";
import { sheetGridCheck } from "./kind.ts";
import {
  LAYOUTS,
  NO_LAYOUT,
  emptyCells,
  gridFor,
  gridProblems,
  layoutNamed,
  readGrid,
} from "./sheet.ts";
import type { Sheet } from "./sheet.ts";

export const SHEET_KIND = "tiles:sheet";

function invalidInput(message: string): Error {
  return Object.assign(new Error(message), { code: "invalid_input" });
}

const NOT_GENERATED = `a ${SHEET_KIND} is imported, not generated: assetgrove import --spec <spec.json> --sheet <file>`;

export function tilesSheetKind(context: ExtensionContext): AssetKind {
  const { z, raster } = context;
  const specSchema = z.looseObject({
    kind: z.string(),
    assetId: z.string().min(1),
    fields: z
      .looseObject({
        layout: z.string().optional(),
        grid: z
          .strictObject({
            cellWidth: z.number().int().min(1),
            cellHeight: z.number().int().min(1),
            margin: z.number().int().min(0).default(0),
            spacing: z.number().int().min(0).default(0),
          })
          .optional(),
      })
      .optional(),
  });

  const sheetGridCheckOfOutput = sheetGridCheck(
    raster,
    ({ output }) => output.fields as unknown as Sheet,
  );

  return {
    kind: SHEET_KIND,
    operations: {},
    profileSchema: z.strictObject({}),
    specSchema,
    checks: [sheetGridCheckOfOutput],
    planCandidate() {
      throw invalidInput(NOT_GENERATED);
    },
    async generate() {
      throw invalidInput(NOT_GENERATED);
    },
    importMedia({ spec, profile, bytes, mediaType, extension }) {
      const parsed = specSchema.safeParse(spec);
      if (!parsed.success)
        throw invalidInput(
          `a ${SHEET_KIND} spec is invalid: ${parsed.error.issues
            .map((i) => `${i.path.join(".") || "(spec)"} ${i.message}`)
            .join("; ")}`,
        );
      let image;
      try {
        image = raster.decode(bytes);
      } catch (error) {
        throw invalidInput(
          `the sheet is not a readable image: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const layout = parsed.data.fields?.layout ?? NO_LAYOUT;
      const stated = parsed.data.fields?.grid;
      if (stated === undefined) {
        if (layoutNamed(layout) === undefined)
          throw invalidInput(
            `unknown layout "${layout}"; the layouts are ${LAYOUTS.map((l) => l.name).join(", ")}`,
          );
        const read = readGrid(image);
        if (read === undefined)
          throw invalidInput(
            "the grid cannot be read from the sheet (no gutters between its cells): state fields.grid { cellWidth, cellHeight, margin, spacing } in the spec",
          );
        const grid = gridFor(image, read);
        return {
          read: { grid: read },
          reason: `the grid was read from the sheet's gutters: ${grid.columns} × ${grid.rows} cells of ${read.cellWidth} × ${read.cellHeight} px, margin ${read.margin}, spacing ${read.spacing}; confirm it by stating it as fields.grid in the spec, then import again`,
        };
      }
      const grid = gridFor(image, stated);
      const problems = gridProblems({ layout, grid });
      if (problems.length > 0) throw invalidInput(`the grid is not sound: ${problems.join("; ")}`);
      const { threshold } = raster.resolveStyle(profile.style, []).alpha;
      return {
        output: {
          mediaType,
          extension,
          bytes,
          fields: { layout, grid, emptyCells: emptyCells(image, grid, threshold) },
        },
        parameters: { layout, grid },
      };
    },
  };
}
