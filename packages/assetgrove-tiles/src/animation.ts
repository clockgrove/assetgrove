/**
 * The `tiles:animation` check: each animated tile a `tiles:sheet` declares has frames that are
 * cells of the grid, of one size, and a loop that closes without a visible jump.
 */
import type {
  ExtensionContext,
  KindCheck,
  KindCheckInput,
  Reason,
} from "@clockgrove/assetgrove/extension";
import { animationProblems, cellBox, parseCellAddress, sheetSize } from "./sheet.ts";
import type { Sheet } from "./sheet.ts";

export const ANIMATION_CHECK = "tiles:animation";

export function animationCheck(
  context: ExtensionContext,
  sheetOf: (input: KindCheckInput) => Sheet,
): KindCheck {
  const { raster, qa } = context;
  return {
    name: ANIMATION_CHECK,
    mode: "exact",
    source: "deterministic",
    run(input: KindCheckInput): Reason[] {
      const { profile, bible, output } = input;
      const sheet = sheetOf(input);
      const { grid } = sheet;
      const animations = sheet.animations ?? [];
      if (animations.length === 0) return [];
      const base = { check: ANIMATION_CHECK, source: "deterministic" } as const;
      const { threshold } = raster.resolveStyle(profile.style, bible.palette).alpha;
      const image = raster.decode(output.bytes);
      const { width, height } = sheetSize(grid);
      const sized = image.width === width && image.height === height;
      const problems = animationProblems(sheet);
      return animations.map(({ frames, durationMs }, i): Reason => {
        const named = frames.join(", ");
        const found = [...problems[i]!];
        if (!sized)
          found.push(`the sheet is ${image.width} × ${image.height}, not ${width} × ${height}`);
        if (found.length > 0)
          return { ...base, passed: false, reason: `frames ${named}: ${found.join("; ")}` };
        const crops = frames.map((address) =>
          raster.crop(image, cellBox(grid, parseCellAddress(address, grid)!)),
        );
        const { seam, bound, closes } = qa.loopSeam(crops, threshold, profile);
        const measure = `seam ${seam.toFixed(3)} against a bound of ${bound.toFixed(3)}`;
        return closes
          ? {
              ...base,
              passed: true,
              reason: `frames ${named} are ${grid.cellWidth} × ${grid.cellHeight} px at ${durationMs} ms each, and the loop closes: ${measure}`,
            }
          : {
              ...base,
              passed: false,
              reason: `frames ${named}: the last frame jumps back to the first, ${measure}`,
            };
      });
    },
  };
}
