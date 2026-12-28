// Release benchmark. Only the command-line entry point supplies credentials.
import { isDeepStrictEqual } from "node:util";
import { createRaster, encodePng, setPixel } from "../src/image/raster.ts";
import { make, readPicture, type Context } from "../src/make.ts";

export const boardRoutes = {
  paint: { gateway: "vercel", model: "openai/gpt-image-2.6-sunburst", maxCostUsd: 1 },
  read: { gateway: "vercel", model: "openai/gpt-6-luna", maxCostUsd: 0.1 },
} as const;

function layout(red: number, blue: number) {
  const board = createRaster(600, 600);
  for (let y = 0; y < 600; y++)
    for (let x = 0; x < 600; x++) {
      const cell = 1 + Math.floor(x / 200) + 3 * Math.floor(y / 200);
      const dx = (x % 200) - 100,
        dy = (y % 200) - 100;
      const grid = dx < -95 || dy < -95 || dx >= 95 || dy >= 95;
      const piece = dx * dx + dy * dy < 72 * 72;
      setPixel(
        board,
        x,
        y,
        grid
          ? [45, 45, 45, 255]
          : piece && cell === red
            ? [223, 26, 32, 255]
            : piece && cell === blue
              ? [31, 61, 215, 255]
              : [252, 244, 220, 255],
      );
    }
  return { role: "layout" as const, mediaType: "image/png", bytes: encodePng(board) };
}

export async function boards(context: Context, print: (line: string) => void) {
  for (const words of [false, true]) {
    const count = words ? 12 : 13;
    let correct = 0;
    for (let i = 0; i < count; i++) {
      const red = 1 + (i % 9);
      const blue = 1 + ((i + 1 + Math.floor(i / 9) * 3) % 9);
      const word = words ? ["SUN", "MOON", "OAK"][i % 3] : null;
      const painted = await make(
        {
          kind: "image",
          style: "Hand painted wooden board game, seen straight from above.",
          prompt: `Keep the 3 by 3 grid, red and blue counters and empty cells exactly as shown. ${word ? "Write " + word + " on the red counter." : "No words."}`,
          route: boardRoutes.paint,
          references: [layout(red, blue)],
          size: "1024x1024",
        },
        context,
      );
      if (!painted.ok) throw new Error(`Painting failed (${painted.error})`);
      const read = await readPicture(
        {
          picture: painted.value,
          painter: painted.provenance.route.model,
          prompt:
            'Number cells 1 to 9 in reading order from top left. Return {"red":cell number,"blue":cell number,"word":exact text on red or null}.',
          route: boardRoutes.read,
          maxOutputTokens: 256,
          decode: (value) => value,
        },
        context,
      );
      if (!read.ok) throw new Error(`Reading failed (${read.error})`);
      if (isDeepStrictEqual(read.value, { red, blue, word })) correct++;
    }
    print(`${words ? "With" : "Without"} words: ${correct}/${count}`);
  }
}

if (import.meta.main) {
  const relay = process.env.PENDULUM_GATEWAY_URL;
  const capUsd = Number(process.argv[2]);
  if (!Number.isFinite(capUsd) || capUsd <= 0)
    throw new Error("Supply a positive per-call USD cap");
  await boards(
    {
      apiKey: process.env.VERCEL_AI_GATEWAY_API_KEY,
      baseURL: relay ? relay + "/v4/ai" : undefined,
      capUsd,
      now: () => new Date(),
      signal: AbortSignal.timeout(3600000),
    },
    console.log,
  );
}
