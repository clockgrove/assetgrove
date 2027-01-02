import { decodePng, parseHex, type Raster } from "./image/raster.ts";
import type { Reason } from "./types.ts";

// Ignore small RGB fluctuations in a painted fill or in existing paper grain.
const TOLERANCE = 16;

export function lightingInks(bytes: Uint8Array, palette: string[]) {
  const flat = decodePng(bytes);
  const inks = palette.map((hex) => parseHex(hex));

  function measure({ data }: Raster) {
    let distance = 0;
    let added = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i]!,
        g = data[i + 1]!,
        b = data[i + 2]!;
      let nearest = Infinity;
      for (const ink of inks) {
        const d = (r - ink[0]) ** 2 + (g - ink[1]) ** 2 + (b - ink[2]) ** 2;
        nearest = Math.min(nearest, d);
        if (nearest <= TOLERANCE ** 2) break;
      }
      if (nearest <= TOLERANCE ** 2) continue;
      distance += Math.sqrt(nearest) - TOLERANCE;
      const change =
        (r - flat.data[i]!) ** 2 + (g - flat.data[i + 1]!) ** 2 + (b - flat.data[i + 2]!) ** 2;
      if (change > TOLERANCE ** 2) added++;
    }
    return { distance, added };
  }

  return {
    originalDistance: () => measure(flat).distance,
    compare(lit: Uint8Array) {
      const { distance, added } = measure(decodePng(lit));
      const reason: Reason = {
        check: "lighting-inks",
        passed: added === 0,
        source: "deterministic",
        reason: added
          ? `${added} changed pixels use shades outside the palette. Replace them with the listed inks.`
          : "No new shades outside the palette.",
      };
      return { distance, reason };
    },
  };
}
