---
name: assetgrove-make
description: Use @clockgrove/assetgrove-make to add speech at run time to a Node game, speak dynamic dialogue or whole conversations, check that a line was spoken right, mix sounds into a scene, or generate and read pictures on demand while a Node program runs. For assets made ahead of time and reviewed into a project, use the assetgrove CLI skill.
license: MIT
---

# Make speech, pictures and sound at run time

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

`line.costUsd` is what it cost. Nothing is retried for you: on failure, show the words as text and let the game go on.

## What else it does

The paid ones take the same second argument as above: key, cap, signal and clock. The [README](https://github.com/clockgrove/assetgrove/blob/main/packages/assetgrove-make/README.md) has an example of each, with the voices, models and prices.

| The game needs | Use |
| --- | --- |
| The same character to sound the same every time | Save `line.value.cast` and spread it into each later speech request. |
| A whisper, a shout, another language | `delivery` and `language`, with `google/gemini-3.8-flash-tts`. Aura voices speak English and refuse `delivery`. |
| Several characters talking | `speakConversation`, up to 32 turns. Each clip has its speaker, words and times, for captions. |
| To be sure a name or number was said right | `checkSpeech` on the WAV, English and with a Vercel key. Play the line only on `pass`; else make it again once or show the text. |
| A picture | `make` with `kind: "image"`, a `size`, and `references` by role: `piece` for who or what it is, `style` for the look, `layout` for positions. |
| A picture sooner, while a player waits | On an OpenAI route through Vercel, `quality: "medium"` and `complexity: "low"`, with `outputFormat: "webp"` for a smaller file. Compare a few with the defaults first: fine detail can suffer. |
| To check what a picture shows | `readPicture`, with another model than the one that painted it. |
| An effect, ambience or music | `make` with `kind` `"sound-effect"`, `"ambience"` or `"music"`. |
| Lines, effects and beds as one clip | `mixScene`, which runs locally for free. |

`checkSpeech` and `readPicture` are paid too, so count them in the budget. Nobody reviews these results before a player sees them: keep players' own words out of `prompt` unless the game has checked them. For tests without a key or cost, pass a `provider` function that returns recorded answers.
