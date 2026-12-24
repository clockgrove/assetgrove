# OpenRouter

The `openrouter` adapter is an alternative to the `vercel-ai-gateway` and [`cloudflare`](cloudflare.md) adapters: one key, the same 2D routes, plus sound effects, ambience and music. It calls OpenRouter's own API at `https://openrouter.ai/api/v1` ([how](decisions/billing.md#openrouter-requests-are-written-here-vision-runs-on-the-ai-sdk)). 3D stays on Tripo.

## Setup

1. Make an account at https://openrouter.ai/sign-up and add credit.
2. Make a key at https://openrouter.ai/settings/keys. Give it a credit limit and a reset (daily, weekly, monthly or none) there.
3. Give the key to the server as `OPENROUTER_API_KEY` ([keys.md](keys.md)), or in a Claude cloud session as a network secret for `openrouter.ai`, type Bearer, with `keyAttached: true` ([cloud-sessions.md](cloud-sessions.md)).
4. Declare the same limit: `settings change --limit provider=openrouter,kind=key-budget,usd=20,period=monthly`.

`init --providers openrouter` lists its pages, key variable, host, upstream vendors, what each route receives and its prices. `doctor --providers openrouter` says whether the key is seen.

## Routes

| Role                     | Model                            | OpenRouter API                                       |
| ------------------------ | -------------------------------- | ---------------------------------------------------- |
| `image`, `edit`          | `google/gemini-nano-banana-3`    | `POST /images`, references as `input_references`     |
| `vision`, `planning`     | `google/gemini-3-flash-preview`  | `POST /chat/completions`                             |
| `vision` (identity cast) | `openai/gpt-6.1-terra`           | `POST /chat/completions`                             |
| `decisions`              | `perplexity/pplx-decider-v1.2`   | `POST /decisions`, images as assets                  |
| `audio`                  | `bytedance-seed/seed-audio-1-0`  | `POST /audio/speech`                                 |
| `audio`, `music` only    | `google/lyria-4`, set in `roles` | `POST /chat/completions`, streamed ([music](#music)) |

The image, vision and decision routes keep the gateway defaults' upstream, grant and terms, with OpenRouter's terms added. With both adapters configured, set `roles` or `routes` for each operation both serve; `init` suggests them.

Differences from the gateway routes:

- **Images.** OpenRouter's images API takes a ratio and a tier (`1K`, `2K`, `4K`), not a pixel size or format. Nano Banana 3 returns JPEG there; the call records that it was not asked for PNG. There is no 512 tier, mask or native transparency: a cut-out still is asked for as on any route without them.
- **Sound.** Seed Audio serves `sfx` and `ambience`, up to 120 s, no seed. It takes no length: the prompt carries it, and a `durationS` over 120 is refused before spend. Assetgrove asks for raw PCM (24 kHz stereo, 16-bit) and keeps it as a WAV master; any other format is refused.

## Music

Lyria 4 makes full music tracks, 45 s to 307 s, at $0.10 a song. It is not a default: route the `audio` role to it.

```json
"roles": { "audio": { "provider": "openrouter", "model": "google/lyria-4" } }
```

- **Kinds and lengths.** It serves `music` only. A `music` spec shorter than 45 s or longer than 307 s exits 2 `invalid_input` at plan; an `sfx` or `ambience` spec exits 2 `route_unavailable`. Both are refused before any reservation, and so is a direct `audio` call outside those lengths. It takes no seed: a route that sets `supportsSeed` is refused.
- **Request.** `POST /chat/completions` with the prompt as the user's message, `modalities: ["text", "audio"]` and `stream: true` (an unstreamed request is refused). The kind's prompt states the length; no duration is sent.
- **Answer.** The audio arrives as base64 parts of `delta.audio.data`, joined in order. It is an MP3, 48 kHz stereo (a `wav` request is ignored), with an embedded C2PA manifest and Google's SynthID watermark. The text parts of `delta.content` describe the piece; the call records them as `description`, and the upstream OpenRouter names (for example `Google AI Studio`) as `upstream.provider`.
- **The MP3 is kept as received.** It is stored beside the candidate as `provider-source.mp3` and named in `fields.audio.source` with its sha256, sample rate, channels and length. Its samples, decoded by mpg123 ([decision](decisions/audio.md#lyrias-mp3-decoded-by-mpg123-decoder-its-stream-read-by-eventsource-parser)), make the kind's master by its default recipe at the profile's sample rate, and the profile's renditions come from that master, as for any audio. The rate and channels are read from the frame headers; an MP3 whose frames disagree, or that mpg123 cannot decode cleanly, is refused at stage (exit 2), never mislabelled.
- **Length.** Lyria picks its own length from the prompt: live, a 45 s request made 45.456 s. A track that runs long is cut to the requested length by the `cut` step (at a zero crossing within 10 ms before it, then a 50 ms fade-out), before resampling; a looped track is cut by its `loop` step instead. One that runs short is not padded: the profile's `durationToleranceS` judges it, as for any track, since music cannot be stretched without changing it. The length Lyria made is kept in `fields.audio.source.durationS`, the `cut` step's report (`sourceS`) and the provenance's `parameters.providerDurationS`, which the card links.
- **Credentials.** Pick reads the kept MP3, refuses it if its hash changed since stage, and, when signing is enabled, names its C2PA manifest as a `componentOf` ingredient of the master's credentials ([disclosure.md](disclosure.md)). `library check` validates them.
- **Spend.** Each call reserves $0.10 and settles at the final chunk's `usage.cost`, never below $0; with no cost reported, at the reservation, settled later to the generation's cost by reconcile. A stream that returns no audio (Google blocked the request) or reports an error fails, exit 4, and settles at the cost it reports: $0 when blocked. A stream that ends before `[DONE]` or a `stop` finish, finishes for another reason, or runs past ten minutes (Lyria took about 15 s for 45 s live, so its longest track has some six times the time it needs) fails too, and settles at the reservation unless it reported a cost. Every failure settles under the generation's ID, so reconcile settles it to the cost OpenRouter recorded, and a failure settled above $0.10 holds paid runs as a successful call does.
- **Terms.** Google's Gemini API Additional Terms (effective 2026-03-23) claim no ownership of generated content, but Google may make similar content for others: the grant is `LicenseRef-google-api`, `exclusive: false`. OpenRouter's terms apply beside them, and the request sets `provider.data_collection: "deny"`, recorded as `upstream.dataCollection`.

## Data and terms

Every request sets `provider.data_collection: "deny"`: OpenRouter routes only to providers that do not store or train on it. A route's `providerOptions.openrouter` fields join each request, but cannot lift that or replace the call's model, messages or answer format.

OpenRouter's terms (updated 2026-08-31) claim no ownership of output; each model's own terms apply. No Seed Audio terms beyond those were found: its grant is recorded as `LicenseRef-bytedance-seed-api`, non-exclusive.

## Spend

- **Forecast.** An image is forecast as on the gateway, at 8,192 thinking and text tokens. OpenRouter's images API takes no thinking cap, so a call can go past that: it settles at its reported cost, and the overrun is counted and reported; it puts a spend hold on paid runs, until acknowledged, only when it breaks a confirmed cap.
- **Settle.** Images, vision and decisions settle at the `usage.cost` OpenRouter reports. Sound reports none: it settles at the generation's recorded `total_cost` (`GET /generation`); while that is not recorded yet, at the listed $0.0025 a second of returned audio, as an estimate. The sound route reserves $0.30, 120 s.
- **BYOK.** On a call served with your own provider key, OpenRouter's cost is only its fee: it settles at the fee plus `upstream_inference_cost`.
- **Reconcile.** Each call's generation id is looked up the same way when a paid run ends; an estimate settles to the recorded cost.
- **Limit.** `settings check` and `spend check` read the budget bounding the key (`GET /key`): its own limit, or the guardrail or workspace budget in `effective_budget` that blocks it first. A `key-budget` with the same amount, to the cent, and period is verified; a different amount or period, a key with no limit, or BYOK spend that budget does not count is named as a mismatch, and `spend check` exits 3 `provider_limit_mismatch`. An undeclared period means `none`.

These lookups spend nothing.

## Prompt policy

The prompt-policy check runs on `openrouter:perplexity/pplx-decider-v1.2` at its own measured cut in `policy/prompt-policy-cuts.json`, so OpenRouter alone takes requests with prompt text ([prompt-policy.md](prompt-policy.md#the-cut-per-route-and-the-middle-band)). Measured on the red-team set: at `confirmAt` 0.5 and `refuseAt` 0.8, a refusal rate of 0.993 and a false-refusal rate of 0.009. OpenRouter sends the model to Perplexity, as the gateway does, but the cut is per route.
