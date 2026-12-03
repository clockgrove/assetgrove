/**
 * The `tiles:sheet` kind: a tile sheet made elsewhere (bought or hand-drawn), imported by cell. Its
 * bytes are kept as given; the kind records the layout and the grid and checks them exactly.
 */
import type { AssetKind, ExtensionContext } from "@clockgrove/assetgrove/extension";
import { animationCheck } from "./animation.ts";
import { sheetGridCheck } from "./kind.ts";
import {
  LAYOUTS,
  NO_LAYOUT,
  autotileOf,
  emptyCells,
  gridFor,
  gridProblems,
  layoutNamed,
  layoutsFitting,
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
        terrains: z.strictObject({ lower: z.string().min(1), upper: z.string().min(1) }).optional(),
        grid: z
          .strictObject({
            cellWidth: z.number().int().min(1),
            cellHeight: z.number().int().min(1),
            margin: z.number().int().min(0).default(0),
            spacing: z.number().int().min(0).default(0),
          })
          .optional(),
        animations: z
          .array(
            z.strictObject({
              frames: z.array(z.string()).min(2),
              durationMs: z.number().positive(),
            }),
          )
          .optional(),
      })
      .optional(),
  });

  const sheetGridCheckOfOutput = sheetGridCheck(
    raster,
    ({ output }) => output.fields as unknown as Sheet,
  );

  const animationCheckOfOutput = animationCheck(
    context,
    ({ output }) => output.fields as unknown as Sheet,
  );

  return {
    kind: SHEET_KIND,
    operations: {},
    profileSchema: z.strictObject({}),
    specSchema,
    checks: [sheetGridCheckOfOutput, animationCheckOfOutput],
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
      const declared = parsed.data.fields?.layout;
      const layout = declared ?? NO_LAYOUT;
      const stated = parsed.data.fields?.grid;
      if (declared !== undefined && layoutNamed(declared) === undefined)
        throw invalidInput(
          `unknown layout "${declared}"; the layouts are ${LAYOUTS.map((l) => l.name).join(", ")}`,
        );
      const read = stated === undefined ? readGrid(image) : undefined;
      if (stated === undefined && read === undefined)
        throw invalidInput(
          "the grid cannot be read from the sheet (no gutters between its cells): state fields.grid { cellWidth, cellHeight, margin, spacing } in the spec",
        );
      const grid = gridFor(image, (stated ?? read)!);
      const fitting = declared === undefined ? layoutsFitting(grid.columns, grid.rows) : [];
      if (fitting.length > 0 || read !== undefined) {
        const shape = `${grid.columns} × ${grid.rows} cells of ${grid.cellWidth} × ${grid.cellHeight} px`;
        return {
          read: {
            ...(read !== undefined ? { grid: read } : {}),
            ...(fitting.length > 0 ? { layouts: fitting } : {}),
          },
          reason: `${read !== undefined ? `the grid was read from the sheet's gutters: ${shape}, margin ${grid.margin}, spacing ${grid.spacing}; confirm it by stating it as fields.grid in the spec` : `the sheet's grid is ${shape}`}${fitting.length > 0 ? `; it fits the layouts ${fitting.join(", ")}: confirm one by stating fields.layout in the spec (or none for no layout)` : ""}, then import again`,
        };
      }
      const problems = gridProblems({ layout, grid });
      if (problems.length > 0) throw invalidInput(`the grid is not sound: ${problems.join("; ")}`);
      const { terrains } = parsed.data.fields ?? {};
      const autotile = autotileOf(layout);
      const { threshold } = raster.resolveStyle(profile.style, []).alpha;
      const { animations } = parsed.data.fields ?? {};
      const animated = animations === undefined ? {} : { animations };
      return {
        output: {
          mediaType,
          extension,
          bytes,
          fields: {
            layout,
            grid,
            emptyCells: emptyCells(image, grid, threshold),
            ...(terrains !== undefined && { terrains }),
            ...(autotile !== undefined && { autotile }),
            ...animated,
          },
        },
        parameters: { layout, grid, ...animated },
      };
    },
  };
}
