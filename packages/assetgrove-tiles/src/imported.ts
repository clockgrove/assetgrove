/**
 * The `tiles:sheet` kind: a tile sheet made elsewhere (bought or hand-drawn), imported by cell. Its
 * bytes are kept as given; the kind records the layout and the grid and checks them exactly.
 */
import type { AssetKind, ExtensionContext } from "@clockgrove/assetgrove/extension";
import { animationCheck } from "./animation.ts";
import { sheetGridCheck } from "./kind.ts";
import {
  LABELS_OPERATION,
  drawnCells,
  gridStatement,
  labelsPrompt,
  parseLabels,
  sheetReference,
} from "./labels.ts";
import type { CellLabels } from "./labels.ts";
import {
  LAYOUTS,
  NO_LAYOUT,
  autotileOf,
  emptyCells,
  gridFor,
  gridProblems,
  layoutNamed,
  layoutsFitting,
  parseCellAddress,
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
        cellLabels: z
          .strictObject({
            grid: z.strictObject({
              cellWidth: z.number().int().min(1),
              cellHeight: z.number().int().min(1),
              margin: z.number().int().min(0),
              spacing: z.number().int().min(0),
            }),
            cells: z.record(
              z.string(),
              z.strictObject({
                kind: z.string(),
                walkable: z.boolean(),
                draw: z.enum(["above", "below"]),
              }),
            ),
          })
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
    operations: { [LABELS_OPERATION]: "vision" },
    profileSchema: z.strictObject({}),
    specSchema,
    checks: [sheetGridCheckOfOutput, animationCheckOfOutput],
    planCandidate() {
      throw invalidInput(NOT_GENERATED);
    },
    async generate() {
      throw invalidInput(NOT_GENERATED);
    },
    planProposal(_spec, _profile, routes) {
      const route = routes[LABELS_OPERATION];
      if (route === undefined) throw invalidInput(`no route for the ${LABELS_OPERATION} operation`);
      return [
        {
          operation: LABELS_OPERATION,
          model: route.model,
          estimatedCostUsd: route.estimatedCostUsd,
        },
      ];
    },
    async proposeImport({ output, tileKinds: projectKinds }, call) {
      const tileKinds = projectKinds();
      const {
        grid,
        emptyCells: empty,
        animations,
      } = output.fields as unknown as Sheet & {
        emptyCells: string[];
      };
      // An animated tile's later frames are no tiles of their own, so only its first is labelled.
      const later = (animations ?? []).flatMap((a) => a.frames.slice(1));
      const drawn = drawnCells(grid, [...empty, ...later]);
      const reply = await call.vision(LABELS_OPERATION, labelsPrompt(grid, drawn, tileKinds), [
        sheetReference(output.bytes, output.mediaType, output.extension),
      ]);
      const cells = parseLabels(reply, drawn, tileKinds);
      const proposed = Object.keys(cells).length;
      const labels: CellLabels = { grid: gridStatement(grid), cells };
      return {
        read: { cellLabels: labels },
        reason: `the model proposed labels for ${proposed} of ${drawn.length} drawn cells; confirm them by stating read.cellLabels as fields.cellLabels in the spec, then import again`,
      };
    },
    importMedia({ spec, profile, bytes, mediaType, extension, tileKinds: projectKinds }) {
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
      const labels = parsed.data.fields?.cellLabels;
      if (labels !== undefined) {
        const held = gridStatement(grid);
        const moved = (Object.keys(held) as (keyof typeof held)[]).filter(
          (field) => labels.grid[field] !== held[field],
        );
        if (moved.length > 0)
          throw invalidInput(
            `fields.cellLabels were confirmed on another grid (${moved.join(", ")} differ): the cells moved, so propose the labels again with --propose-labels`,
          );
        const tileKinds = projectKinds();
        const later = (parsed.data.fields?.animations ?? []).flatMap((a) => a.frames.slice(1));
        for (const [address, { kind }] of Object.entries(labels.cells)) {
          if (parseCellAddress(address, grid) === undefined)
            throw invalidInput(
              `fields.cellLabels names ${address}, which is not a cell of the grid`,
            );
          if (later.includes(address))
            throw invalidInput(
              `fields.cellLabels names ${address}, a later frame of an animated tile: label its first frame`,
            );
          if (!tileKinds.includes(kind))
            throw invalidInput(
              `fields.cellLabels gives ${address} the kind "${kind}", which is not a tile kind of the project (${tileKinds.join(", ")})`,
            );
        }
      }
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
            ...(labels !== undefined && { cellLabels: labels }),
          },
        },
        parameters: { layout, grid, ...animated },
      };
    },
  };
}
