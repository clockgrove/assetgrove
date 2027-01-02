# Assetgrove Make

[![npm](https://img.shields.io/npm/v/@clockgrove/assetgrove-make)](https://www.npmjs.com/package/@clockgrove/assetgrove-make)
[![Downloads](https://img.shields.io/npm/dm/@clockgrove/assetgrove-make)](https://www.npmjs.com/package/@clockgrove/assetgrove-make)
[![CI](https://github.com/clockgrove/assetgrove/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/assetgrove/actions/workflows/ci.yml)
[![Node](https://img.shields.io/node/v/@clockgrove/assetgrove-make)](https://www.npmjs.com/package/@clockgrove/assetgrove-make)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/clockgrove/assetgrove/blob/main/LICENSE)

Make pictures, speech and sound from your own Node program while it runs, with a spend cap. Results come back in memory; your program checks, stores and shows them.

**Use this** when a server or tool needs a picture or a spoken line on demand. **Use [`@clockgrove/assetgrove`](https://github.com/clockgrove/assetgrove#readme) instead** to make a game's art ahead of time: it adds sprites, animation, 3D models, checks against your game's spec, picking by a person, and files in your repository. You don't need both; `assetgrove` already includes this code.

## Install

Use `npm install @clockgrove/assetgrove-make` in a Node 26 or later ESM program. No Git checkout, CLI, MCP server, PKI or 3D tools are required.

## Make one asset

```js
import { make, readPicture } from "@clockgrove/assetgrove-make";

const context = {
  apiKey: process.env.VERCEL_AI_GATEWAY_API_KEY,
  capUsd: 1,
  signal: AbortSignal.timeout(120_000),
  now: () => new Date(),
};
const result = await make({
  kind: "image",
  prompt: "A brass compass",
  style: "Ink contours on cream paper",
  size: "1024x1024",
  route: {
    gateway: "vercel",
    model: "openai/gpt-image-2.6-sunburst",
    maxCostUsd: 1,
  },
}, context);
```

On success, `result.value` has `bytes` and `mediaType`. Its `provenance` is on the result alongside `costUsd`. Pass ordered `references` with bytes, media type, optional label and role. Use `piece` for identity, `style` for rendering and `layout` to preserve positions. The prompt labels them in order.

For a portrait made during play, you can trade some detail for a shorter wait.

```js
const portrait = await make({
  kind: "image",
  prompt: "Portrait of the merchant the player just met, wearing a crimson scarf",
  route: {
    gateway: "vercel",
    model: "openai/gpt-image-2.6-sunburst",
    maxCostUsd: 1,
    quality: "medium",
    complexity: "low",
    outputFormat: "webp",
  },
}, context);
```

These optional route fields apply to OpenAI images on Vercel. Unsupported choices return `invalid` before submission.

- `quality` sets the detail budget. Lower tiers can finish sooner and reserve less. Choose `low`, `medium`, `high` (default), `xhigh`, `max` or `auto` (model chooses, reserves at max).
- `complexity` sets planning on GPT Image 2.6. Use `low` or `medium` to save time on simpler scenes. Omit it to leave planning to the model (currently `high`).
- `outputFormat` defaults to lossless `png`. For opaque pictures, `jpeg` can be faster. `webp` can shrink the download. Both compressed choices may lose fine detail.

References and read-back pictures travel as stored, stripped of private metadata with any source declaration restored. Supply images the container cleaner can read. Convert other inputs first. Reference provenance gives the original `sha256` and a `sentSha256` when the bytes changed.

For audio use `sound-effect`, `ambience` or `music` and optional `durationS`. Describe the desired length in the prompt for models that choose their own duration. For a new kind use `kind: { name: "jingle", output: "audio" }`. An output of `"custom"` lets a replacement provider supply another media type.

## Speak a line

Keep the route and voice from the cast together. Change only the prompt for the next line.

```js
const cast = {
  route: { gateway: "vercel", model: "deepgram/aura-2", maxCostUsd: 0.05 },
  voice: { id: "thalia", settings: { speed: 1.1 } },
};
const line = await make({ kind: "speech", prompt: "All aboard!", ...cast }, context);
```

The result is a WAV. The transcript is in `provenance.prompt`, with the route and voice alongside. Only stock IDs work. Omit style, references and extra options. Pass `settings: {}` for normal speed.

| Gateway | Model | Voice IDs | Speed | Maximum UTF-8 bytes | USD per million characters |
| --- | --- | --- | --- | ---: | ---: |
| vercel | [deepgram/aura-2](https://vercel.com/ai-gateway/models/deepgram/aura-2) | luna, thalia, orion, apollo | 0.25–4 | 4096 | 30 |
| openrouter | [deepgram/aura-2](https://openrouter.ai/deepgram/aura-2) | aura-2-luna-en, aura-2-thalia-en, aura-2-orion-en, aura-2-apollo-en | 1 | 2000 | 30 |
| cloudflare | [@cf/deepgram/aura-2-en](https://developers.cloudflare.com/workers-ai/models/aura-2-en/) | luna, thalia, orion, apollo | 1 | 2000 | 30 |

Make checks the UTF-8 byte count times the per-character price against the route bound before submitting. Budget for that upper bound even if the provider counts fewer characters.

### Delivery and language

For plain-language `delivery` such as "afraid", use Vercel [Gemini Flash TTS](https://vercel.com/ai-gateway/models/google/gemini-3.8-flash-tts) (`google/gemini-3.8-flash-tts`) with Kore, Puck, Zephyr or Charon, normal speed and up to 4096 transcript bytes. It reserves the declared maximum for token billing. Other routes return `unsupported: "delivery"` before submission.

Set `language` to a language tag for the text you supply. Gemini receives the tag and the listed Aura voices take English. Save `result.value.cast` from an audition and spread it into the next speech request. Its `auditionedLanguages` stay fixed. A new language sets `value.warning` to `not-auditioned-in-language`.

### Check a spoken line

Use the same Vercel context for an English WAV up to 30 seconds and 32 MiB.

```js
import { checkSpeech } from "@clockgrove/assetgrove-make";

if (line.ok) {
  const check = await checkSpeech({ wav: line.value.bytes, script: line.provenance.prompt }, context);
  if (check.ok) console.log(check.value.status, check.value.transcript, check.value.reason, check.costUsd);
}
```

Make sends **the script and a mono WAV** together to Gemini 3.8 Flash. The prompt in provenance also contains the script. Only `pass` confirms a match. The transcript can spell names differently. A `mismatch` includes a short `reason`. Indistinct speech and malformed or truncated answers give `unclear`. Silence returns `unclear` without a charge or provenance.

A replacement `context.provider` receives the same prompt and WAV. Return a request ID and JSON `text` with `heard` (transcript), `right` (true, false or null for unclear) and `why` (short mismatch reason, otherwise empty). Report truncation with `finishReason: "length"`. Missing costs are `"unknown"`.

The [reservation](https://github.com/clockgrove/assetgrove/blob/main/docs/speech-check.md#reservation) covers the prompt, script, audio and all 2048 output tokens including thinking. It also sets the replacement provider’s maximum.

### Conversations and timing

Import `speakConversation` from the same package. Supply up to 32 turns. Their route maxima together must fit the cap. With the built-in transport, all casts must use the same gateway because the context supplies one API key.

```js
const result = await speakConversation([
  { speaker: "Guide", cast: guide, prompt: "All aboard!", language: "en" },
  { speaker: "Guest", cast: guest, prompt: "Wait!", delivery: "shouted" },
], context);
```

Play the returned clips in order. Each includes speaker, words, provenance, offset and timing. Single speech results also include timing. Times are seconds from playback start, with exclusive ends. Replacement providers can return `speechMarks` with `unit` (word or phrase) and ordered `segments` containing words, start and end. These give `source: "provider"`. Stock routes have no word marks. Local alignment (`source: "aligned"`, `unit: "phrase"`) measures audible edges and splits segments when pauses match punctuation or line breaks.

## Routes and limits

- `vercel` uses AI Gateway image and language models. Pass `baseURL` for a relay.
- `openrouter` supports images, vision, Seed Audio and Lyria 4.
- `cloudflare` requires `accountId` alongside the token. Use `google/nano-banana-3`, `openai/gpt-6-luna`, `elevenlabs/eleven-text-to-sound-v3` or `google/lyria-4`. Lyria requires the default gateway's zero data retention setting.

Supply a conservative `maxCostUsd` for the entire request at current prices. The numbers here are examples. The call refuses a bound above `capUsd` or below a known route or adapter forecast. The cap controls admission. A provider can bill above an incorrect bound. Each concurrent call has its own cap. Account for aggregate spend in the caller.

`costUsd` is the reported charge, zero for preflight refusal, or `"unknown"` without a receipt. Check `result.ok` before using the value. On failure inspect `error` and cost. Cancellation stops waiting and signals the transport. A submitted request may still be billed. There is no automatic retry, model fallback, policy evaluation, QA or read-back.

## Read separately

```js
if (result.ok) {
  const answer = await readPicture({
    picture: result.value,
    painter: result.provenance.route.model,
    route: { gateway: "vercel", model: "openai/gpt-6-luna", maxCostUsd: 0.1 },
    prompt: "Give the number of compasses as a JSON number.",
    maxOutputTokens: 128,
    decode(value) {
      if (!Number.isInteger(value)) throw new Error("Expected an integer");
      return value;
    },
  }, { ...context, signal: AbortSignal.timeout(30_000) });
  const matches = answer.ok && answer.value === 1;
}
```

Set `reasoning` to `"minimal"`, `"low"`, `"medium"` or `"high"` to choose how long the reader thinks. Unset leaves the model's own level, which differs between gateways for the same model. Thinking counts toward `maxOutputTokens` and is billed. Reading `google/gemini-3-flash` at `"low"` is usually faster and cheaper than its default on `vercel`. At `"minimal"` it doesn't think at all and can return broken JSON.

The reader must differ from the painter. JSON null means nothing was found. Invalid JSON or a decoder exception gives an output error. The caller owns comparison, storage and review. No result counts as human approval.

## Privacy and compatibility

The library writes no files and logs no prompts, references or results. Keep provenance private. The AI mark uses only the source type on supported containers. Providers receive the request and apply their own retention policies.

For offline tests pass `context.provider(call, signal)` returning a promise for a recorded `{requestId, costUsd, media}` or `{requestId, costUsd, text}`. No key is needed. In 1.x the ESM functions, documented request and result fields, roles, provider callback, cost and cancellation semantics remain compatible. Model availability, prices, generated bytes and exact prompt phrasing can change.

## From source

Run `node scripts/build-make.ts` at the repository root after installing root dependencies. Pack from this package directory. The paid pre-release benchmark is `node scripts/boards.ts 1` with a gateway key and a per-call USD cap. It makes 25 image calls and 25 independent reads. Compare against 13/13 without words and 10/12 with words. For offline replay run `pnpm test test/release/boards.test.ts` instead.

## Mix a scene

```js
import { mixScene } from "@clockgrove/assetgrove-make";

const result = await mixScene(
  { parts: [{ id: "rain", file: "rain.wav", role: "bed", start: 0, direction: "above", name: "Rain" }] },
  new Map([["rain.wav", wavBytes]]),
  { loudness: { target: -23, tolerance: 1, truePeakCeiling: -1, encoderHeadroom: 1 } },
  { signal }
);
```

Each part accepts an optional `direction` of `front`, `back`, `above` or `below`, alone or with `pan` and `distanceM`. Front sounds the same as omitting the field.

See the [scene format](https://github.com/clockgrove/assetgrove/blob/main/docs/audio.md#scenes). Pass the profile's audio block. The promise returns outputs with marked bytes, transcript, missing fields and provenance. It rejects on cancellation or invalid input. No provider, logging or disk writes. Only AAC needs an absolute path to a trusted FFmpeg executable in the caller's options (`ffmpeg`). It pipes WAV to fragmented MP4 for encoding and AAC to WAV for decoding. Use streamable M4A or ADTS input. Missing FFmpeg raises an error with `requires: "ffmpeg"`.

## License

[MIT](https://github.com/clockgrove/assetgrove/blob/main/LICENSE). Two dependencies carry LGPL code as WebAssembly: `@audio/encode-mp3` (LAME, LGPL-2.0-or-later) and `mpg123-decoder` (mpg123, LGPL-2.1, though its package declares only MIT). Both are installed as separate packages, not built into this one. If you bundle your app, leave them external so they can be replaced.
