import type { Point, Size, Transform } from "../types.ts";
import type { ImportedFrame } from "./import.ts";

interface FrameChange {
  frame: number;
  scale: number;
  move: Point;
  fitScale?: Point;
}

export interface FrameChanges {
  frames: FrameChange[];
  route?: "stage-source";
}

/** Registration's scale already includes per-figure normalization. A placement that
 * simply restores the crop to its position in the source cell moves nothing. */
export function frameChanges(
  frames: ImportedFrame[],
  registrations: Transform[][],
  edges: string,
  preview = false,
): FrameChanges {
  const changes: FrameChange[] = [];
  for (const [i, source] of frames.entries()) {
    const transforms = registrations[i] as Transform[];
    const scale = (transforms.find((t) => t.op === "scale")?.["factor"] as number) ?? 1;
    const move = {
      x: source.cell.box.x - source.box.x,
      y: source.cell.box.y - source.box.y,
    };
    for (const transform of transforms) {
      if (transform.op !== "place") continue;
      const offset = transform["offset"] as Point;
      move.x += offset.x;
      move.y += offset.y;
    }
    const fit = preview && source.transforms.find((t) => t.op === "fit-art");
    let fitScale: Point | undefined;
    if (fit) {
      const from = fit["from"] as Size;
      const to = fit["to"] as Size;
      if (from.width !== to.width || from.height !== to.height)
        fitScale = { x: to.width / from.width, y: to.height / from.height };
    }
    if (scale !== 1 || move.x || move.y || fitScale)
      changes.push({ frame: source.id, scale, move, ...(fitScale && { fitScale }) });
  }
  const fractional = changes.some(
    ({ scale, fitScale }) =>
      !Number.isInteger(scale) ||
      (fitScale && (!Number.isInteger(fitScale.x) || !Number.isInteger(fitScale.y))),
  );
  return {
    frames: changes,
    ...(edges === "crisp" && fractional && { route: "stage-source" as const }),
  };
}

export function formatChanges(label: string, changes?: FrameChanges): string[] {
  if (!changes?.frames.length) return [];
  const lines = changes.frames.map(
    ({ frame, scale, move, fitScale }) =>
      `  ${label} frame ${frame}: ${fitScale ? `art fit scale ${fitScale.x} × ${fitScale.y}, ` : ""}scale ${scale}, moved (${move.x}, ${move.y}) px`,
  );
  if (changes.route)
    lines.push(
      `  Fractional scaling can change crisp edges. Use ${changes.route} for finished strips or grids to keep their pixels.`,
    );
  return lines;
}
