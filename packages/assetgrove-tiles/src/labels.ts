/**
 * Cell labels of a `tiles:sheet`: the kind of a cell, whether it is walkable, and whether it draws
 * above or below characters. The model proposes them from the image; a person confirms them.
 */
import { createHash } from "node:crypto";
import type {
  AssetKind,
  Caller,
  EnginePreset,
  ExtensionContext,
  LoadedReference,
} from "@clockgrove/assetgrove/extension";
import { parseCellAddress, sheetCells } from "./sheet.ts";
import type { SheetGrid } from "./sheet.ts";

export const LABELS_OPERATION = "tiles:labels";

export interface CellLabel {
  kind: string;
  walkable: boolean;
  draw: "above" | "below";
}

export interface CellLabels {
  grid: { cellWidth: number; cellHeight: number; margin: number; spacing: number };
  cells: Record<string, CellLabel>;
}

/** The grid statement a set of labels is held to. */
export function gridStatement(grid: SheetGrid): CellLabels["grid"] {
  const { cellWidth, cellHeight, margin, spacing } = grid;
  return { cellWidth, cellHeight, margin, spacing };
}

export function sheetReference(
  bytes: Uint8Array,
  mediaType: string,
  extension: string,
): LoadedReference {
  return {
    role: "sheet",
    path: `sheet.${extension}`,
    mediaType,
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

/** The addresses of the drawn cells, row by row. */
export function drawnCells(grid: SheetGrid, empty: readonly string[]): string[] {
  return sheetCells(grid)
    .map((cell) => cell.address)
    .filter((address) => !empty.includes(address));
}

export function labelsPrompt(
  grid: SheetGrid,
  drawn: readonly string[],
  tileKinds: readonly string[],
): string {
  return [
    "The image is a tile sheet cut into a grid of cells.",
    `Grid: ${grid.columns} columns × ${grid.rows} rows of ${grid.cellWidth} × ${grid.cellHeight} px, margin ${grid.margin} px, spacing ${grid.spacing} px.`,
    "A cell's address is r<row>c<column>, zero-based from the top left: r0c0 is the top left cell, r1c2 is row 1, column 2.",
    `Label these drawn cells: ${drawn.join(", ")}.`,
    `The allowed kinds (JSON): ${JSON.stringify(tileKinds)}.`,
    'For each cell give its kind, whether a character can walk on it (walkable), and whether it draws above or below characters (draw: "above" or "below").',
    'Reply with ONLY JSON, no other text: {"cells":{"r0c0":{"kind":"...","walkable":true,"draw":"below"}}}',
  ].join("\n");
}

/** The JSON object a reply holds, from its first `{` to its last `}`; undefined when none parses. */
function replyObject(text: string): unknown {
  try {
    return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  } catch {
    return undefined;
  }
}

/** The labels of a reply for the drawn cells with an allowed kind; every other entry is dropped. */
export function parseLabels(
  reply: string,
  drawn: readonly string[],
  tileKinds: readonly string[],
): Record<string, CellLabel> {
  const object = replyObject(reply) as { cells?: unknown } | undefined;
  const cells = object?.cells;
  const kept: Record<string, CellLabel> = {};
  if (typeof cells !== "object" || cells === null) return kept;
  for (const address of drawn) {
    const entry = (cells as Record<string, unknown>)[address] as Partial<CellLabel> | null;
    if (typeof entry !== "object" || entry === null) continue;
    const { kind, walkable, draw } = entry;
    if (typeof kind !== "string" || !tileKinds.includes(kind)) continue;
    if (typeof walkable !== "boolean" || (draw !== "above" && draw !== "below")) continue;
    kept[address] = { kind, walkable, draw };
  }
  return kept;
}

/** The shape of `CellLabels`, for a spec's `fields.cellLabels` and a labels file. */
export function cellLabelsSchema(
  z: ExtensionContext["z"],
): EnginePreset<CellLabels>["optionsSchema"] {
  return z.strictObject({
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
  });
}

function invalidInput(message: string): Error {
  return Object.assign(new Error(message), { code: "invalid_input" });
}

/**
 * Throws `invalid_input` unless `labels` (`what`, as the person stated them) were confirmed on
 * `grid`, name cells of it, skip `later` frames and give allowed kinds; `again` is how to propose
 * labels again once the cells moved.
 */
export function checkCellLabels(
  labels: CellLabels,
  grid: SheetGrid,
  later: readonly string[],
  tileKinds: readonly string[],
  { what, again }: { what: string; again: string },
): void {
  const held = gridStatement(grid);
  const moved = (Object.keys(held) as (keyof typeof held)[]).filter(
    (field) => labels.grid[field] !== held[field],
  );
  if (moved.length > 0)
    throw invalidInput(
      `${what} were confirmed on another grid (${moved.join(", ")} differ): the cells moved, so ${again}`,
    );
  for (const [address, { kind }] of Object.entries(labels.cells)) {
    if (parseCellAddress(address, grid) === undefined)
      throw invalidInput(`${what} names ${address}, which is not a cell of the grid`);
    if (later.includes(address))
      throw invalidInput(
        `${what} names ${address}, a later frame of an animated tile: label its first frame`,
      );
    if (!tileKinds.includes(kind))
      throw invalidInput(
        `${what} gives ${address} the kind "${kind}", which is not a tile kind of the project (${tileKinds.join(", ")})`,
      );
  }
}

/** One vision call labelling the `drawn` cells of the sheet; the labels and how many cells got one. */
export async function proposeCellLabels(
  call: Caller,
  output: { bytes: Uint8Array; mediaType: string; extension: string },
  grid: SheetGrid,
  drawn: readonly string[],
  tileKinds: readonly string[],
): Promise<CellLabels> {
  const reply = await call.vision(LABELS_OPERATION, labelsPrompt(grid, drawn, tileKinds), [
    sheetReference(output.bytes, output.mediaType, output.extension),
  ]);
  return { grid: gridStatement(grid), cells: parseLabels(reply, drawn, tileKinds) };
}

/** What a generated sheet's `proposeLabels` and `confirmLabels` do, for a sheet drawn on `fields.grid` whose every cell is drawn. */
export function generatedSheetLabels(
  z: ExtensionContext["z"],
): Pick<AssetKind, "proposeLabels" | "confirmLabels"> {
  const schema = cellLabelsSchema(z);
  const gridOf = (fields: Record<string, unknown>) => fields["grid"] as SheetGrid;
  return {
    async proposeLabels({ output, tileKinds }, call) {
      const grid = gridOf(output.fields);
      const drawn = drawnCells(grid, []);
      const labels = await proposeCellLabels(call, output, grid, drawn, tileKinds());
      return {
        labels,
        reason: `the model proposed labels for ${Object.keys(labels.cells).length} of ${drawn.length} drawn cells; confirm or correct them with pick --labels <this file>`,
      };
    },
    confirmLabels({ fields, labels, tileKinds }) {
      const parsed = schema.safeParse(labels);
      if (!parsed.success)
        throw invalidInput(
          `the labels file is invalid: ${parsed.error.issues
            .map((i) => `${i.path.join(".") || "(labels)"} ${i.message}`)
            .join("; ")}`,
        );
      checkCellLabels(parsed.data, gridOf(fields), [], tileKinds(), {
        what: "the labels file",
        again: "take the labels.json staged with this candidate",
      });
      return { cellLabels: parsed.data };
    },
  };
}
