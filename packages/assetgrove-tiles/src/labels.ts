/**
 * Cell labels of a `tiles:sheet`: the kind of a cell, whether it is walkable, and whether it draws
 * above or below characters. The model proposes them from the image; a person confirms them.
 */
import { createHash } from "node:crypto";
import type { LoadedReference } from "@clockgrove/assetgrove/extension";
import { sheetCells } from "./sheet.ts";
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
