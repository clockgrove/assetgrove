---
name: assetgrove-make
description: Use @clockgrove/assetgrove-make to add speech at run time to a Node game, speak dynamic dialogue, or generate pictures and sounds on demand while a Node program runs. For assets made ahead of time and reviewed into a project, use the assetgrove CLI skill.
license: MIT
---

# Speak a line at run time

`assetgrove init` installs this guide. Install the library separately with `npm install @clockgrove/assetgrove-make` in a Node 26+ ESM project. Use Make when your program needs the result in memory. Use the Assetgrove CLI for a batch of lines that a person will pick and check into the game.

Run on a trusted server with `VERCEL_AI_GATEWAY_API_KEY` in its environment. Each call costs money. Keep the key out of game clients and enforce a total budget across calls.

```js
import { make } from "@clockgrove/assetgrove-make";
import { writeFile } from "node:fs/promises";

const line = await make({
  kind: "speech",
  prompt: "All aboard!",
  voice: { id: "thalia", settings: {} },
  route: { gateway: "vercel", model: "deepgram/aura-2", maxCostUsd: 0.05 },
}, {
  apiKey: process.env.VERCEL_AI_GATEWAY_API_KEY,
  capUsd: 0.05,
  signal: AbortSignal.timeout(30_000),
  now: () => new Date(),
});
if (!line.ok) throw new Error(line.error);
await writeFile("line.wav", line.value.bytes);
```
