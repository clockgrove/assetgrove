import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadBible } from "../../src/bible.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { decodeImage, encodePng, parseHex, setPixel, type Raster } from "../../src/image/raster.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { loadPhotos, runTurnaround } from "../../src/turnaround.ts";
import type { Rgb } from "../../src/types.ts";
import { sheetOf, syntheticBibleMd, syntheticWorld } from "./synthetic.ts";

export function requested(prompt: string): Rgb {
  const hex = /uniform (#[a-f0-9]{6}) background/i.exec(prompt)?.[1];
  if (!hex) throw new Error("missing sheet ground");
  return parseHex(hex);
}

export function painted(prompt: string, sheet: Raster) {
  if (prompt.includes("Use a transparent background.")) return encodePng(sheet);
  const ground = requested(prompt);
  const data = sheet.data.slice();
  for (let i = 0; i < data.length; i += 4)
    if (data[i] === 245 && data[i + 1] === 243 && data[i + 2] === 238) data.set(ground, i);
  return encodePng({ ...sheet, data });
}

export function figures(ground: Rgb, pixel: (x: number, y: number) => Rgb) {
  return sheetOf((_, r) => {
    for (let y = 0; y < 96; y++)
      for (let x = 0; x < 96; x++)
        setPixel(r, x, y, [
          ...(x >= 20 && x < 76 && y >= 20 && y < 76 ? pixel(x - 20, y - 20) : ground),
          255,
        ]);
    return r;
  });
}

export async function generate(
  palette: string[],
  draw: (ground: Rgb) => Raster,
  fullColourPhoto?: Raster,
) {
  const w = await syntheticWorld();
  const doc = await loadBible(await syntheticBibleMd(w));
  await mkdir(w.runsDir);
  const photo = join(w.bibleDir, "refs/fern-sheet.png");
  if (fullColourPhoto) await writeFile(photo, encodePng(fullColourPhoto));
  const record = await runTurnaround({
    subject: "fern",
    photos: await loadPhotos([photo]),
    bible: { ...w.bible, palette, ...(fullColourPhoto && { colorRule: "full" }) },
    biblePath: doc.path,
    bibleSha256: doc.hash,
    profile: w.profile,
    routes: { ...defaultRoutes, turnaround: { ...defaultRoutes.turnaround!, nativeAlpha: false } },
    capUsd: 1,
    runDir: w.runsDir,
    candidates: 1,
    provider: new ScriptedProvider({
      vision: () => ({ text: "" }),
      image: ({ prompt }) => ({
        images: [{ mediaType: "image/png", bytes: encodePng(draw(requested(prompt))) }],
      }),
    }),
  });
  return {
    candidate: record.candidates[0]!,
    view: async (name: string) => decodeImage(await readFile(join(w.runsDir, "c1", name + ".png"))),
  };
}
