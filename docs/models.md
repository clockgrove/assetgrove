# Models and routes

Routes, roles and overrides are in [settings.md](settings.md#roles-and-routes). For other gateways see [OpenRouter](openrouter.md) and [Cloudflare AI Gateway](cloudflare.md). Check the Vercel gateway's live list, `GET https://ai-gateway.vercel.sh/v1/models` (no key), before changing a route.

## Default routes

Set in `src/routes.ts`. The gateway serves the 2D operations and `video`, Tripo the 3D ones ([below](#3d-routes-tripo-not-the-gateway)), and Stability or ElevenLabs `audio` ([settings.md](settings.md#audio-routes)). The settings override any of them by role or operation. Each default carries the grant its provider's terms give: every gateway route here is a paid API route that gives ownership. The estimate is the most one call reserves. Image routes state every output option; calls check it ([design decision](decisions/stills.md#image-calls-state-every-output-option-and-check-the-report)).

| Operation                                             | Model                           | Estimate | Use                                                                                                                                                        |
| ----------------------------------------------------- | ------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `still`                                               | `google/gemini-nano-banana-3`   | $0.13    | Stills and key poses, with references; 1024x1024.                                                                                                          |
| `sheet`                                               | `google/gemini-nano-banana-3`   | $0.15    | A whole cycle as one sheet; 1536x1024.                                                                                                                     |
| `edit`                                                | `google/gemini-nano-banana-3`   | $0.13    | Each animation frame, as an edit of the key pose.                                                                                                          |
| `lookdev`                                             | `google/gemini-nano-banana-3`   | $0.11    | Repaints a 3D character's renders in its references' look ([look-dev.md](look-dev.md)); low thinking.                                                      |
| `turnaround`                                          | `google/gemini-nano-banana-3`   | $0.15    | Redraws a subject's photos as one 2K sheet ([turnaround.md](turnaround.md)); low thinking.                                                                 |
| `video`                                               | `klingai/kling-v2.6-i2v`        | $0.35    | A 5 s clip from the key pose, pro mode, for `generate-sheet --technique video` ([sheet-import.md](sheet-import.md#the-video-route)). Only frames are kept. |
| `compare`                                             | `anthropic/claude-opus-5.6`     | $0.02    | One comparison per [hour or weather version](library.md#picking-the-set). Override with `routes.compare`.                                                  |
| `vision`                                              | `google/gemini-3-flash`         | $0.032   | QA verdicts, grouping proposals (forecast below) and card summaries ([library.md](library.md#summaries)).                                                  |
| `puppet-facing`                                       | `google/gemini-decision-2`      | $0.001   | Read facing before generation.                                                                                                                             |
| `puppet-joints`                                       | `anthropic/claude-opus-5.6`     | $0.45    | Initial [puppet](puppet.md) joints. Parts and labels use $0.10, corrections and cast fits $0.15.                                                           |
| `puppet-paint`                                        | `openai/gpt-image-2.6-sunburst` | $0.1028  | High quality transparent 1536×1024 sheet with one reference.                                                                                               |
| `compiler`                                            | `google/gemini-3-flash`         | $0.02    | Prompt compilation for `plan`.                                                                                                                             |
| `material-qa`                                         | `google/gemini-3-flash`         | $0.02    | Lit material QA ([materials.md](materials.md)).                                                                                                            |
| `lookdev-locate`, `lookdev-markings`, `lookdev-groom` | `google/gemini-3-flash`         | $0.02    | Look-dev reads ([look-dev.md](look-dev.md)).                                                                                                               |
| `identity-cast`                                       | `openai/gpt-6.1-terra`          | $0.02    | The cast question, up to 16 images a call ([generation-knobs.md](generation-knobs.md#identity-lock-scoring)).                                              |
| `identity-check`                                      | `openai/gpt-6.1-terra`          | $0.02    | Checks an identity record's signature against its references.                                                                                              |

Only the grouping proposal's `vision` call is forecast otherwise: it caps output at 24,576 tokens, thinking included (`maxOutputTokens`), and reserves one input token per prompt byte, `imageTokens` per image, and the cap at the output price. These prices are the default `vision` route's `tokenPricing`, kept by a same-pair override. On any other `vision` route, the call sends no cap and is forecast at the route's estimate.

Every `decisions` operation defaults to `perplexity/pplx-decider-v1.2`, a typed decision model, at $0.001 a call. Its alternate for `identity` is `openai/gpt-6-luna-decisions`. For Flash, use `perplexity/pplx-decider-flash-v1.3`. When changing the decisions model, pick one that accepts images: some reject images under about 300 px a side, and `liquid/d1` takes no images.

| Operation                                  | Decides                                                                                                               |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `identity`                                 | Whether a candidate matches its identity lock ([generation-knobs.md](generation-knobs.md#identity-lock-scoring)).     |
| `prompt-policy`                            | Whether a request's prompt text asks to copy a protected name ([prompt-policy.md](prompt-policy.md#the-model-check)). |
| `brief-policy`                             | Whether a brief departs from a protected bible field ([generation-knobs.md](generation-knobs.md)).                    |
| `brief-clamp`, `ui-asset`, `style-verdict` | Plan and apply choices ([generation-knobs.md](generation-knobs.md)).                                                  |
| `reference-view`                           | Which view a 3D reference or turnaround photo shows.                                                                  |
| `model3d-facing`                           | Which way a generated 3D model faces ([characters-3d.md](characters-3d.md), [props-3d.md](props-3d.md)).              |
| `clip-map`                                 | Which library clip a requested 3D animation family is ([characters-3d.md](characters-3d.md)).                         |
| `lookdev-marking`                          | Whether an identity marking is `kept`, `drifted` or `missing` ([look-dev.md](look-dev.md)).                           |
| `bible-staleness`                          | Whether an asset made under another bible version should be redone ([library.md](library.md#staleness)).              |
| `motion-template`                          | Which motion template judges an animation family ([animation.md](animation.md#which-template)).                       |
| `flicker`, `holes`                         | Identity flicker between frames, and holes cut by background removal ([animation.md](animation.md)).                  |
| `fix-scale`                                | The scale `fix-frame` registers its edit at.                                                                          |
| `cutout`                                   | Whether `stage`'s background removal cut the subject or left background.                                              |
| `handedness`                               | Which side a one-sided feature is on in a filled facing ([animation.md](animation.md#filling-a-direction-set)).       |
| `sheet-blob`                               | What a blob on a contact sheet is ([sheet-import.md](sheet-import.md)).                                               |
| `map-flicker`                              | Whether a material map flickers between frames ([materials.md](materials.md)).                                        |
| `turnaround-subject`                       | Whether each turnaround view shows its subject alone ([turnaround.md](turnaround.md)).                                |

`--dry-run` prints a run's forecast from these estimates.

## Muse Video 2

For `generate-sheet --technique video`, set `"routes": { "video": { "provider": "vercel-ai-gateway", "model": "meta/muse-video-2.0" } }` in settings, using your gateway’s provider ID. A five-second 720p clip costs $0.40. Muse animates the first frame at the nearest [supported aspect ratio](https://vercel.com/changelog/muse-image-2-0-and-muse-video-2-0-now-available-on-ai-gateway). It cannot use a last frame. Assetgrove discards the sound.

Meta’s [geographic use policy](https://dev.meta.ai/legal/geographic-use-policy) excludes Illinois, Texas and its restricted territories. The [Meta Model API terms](https://dev.meta.ai/legal/terms-of-service) give you ownership of outputs and restrict making them available where the policy does not permit it. Both pages were read on December 31, 2026.

Whoever chooses the model is responsible for following its terms because Assetgrove neither checks anyone’s location nor blocks runs over these limits.

## Transparent backgrounds

On Vercel AI Gateway and direct OpenAI, cut-out stills, `generate-pieces`, the image route of `generate-sheet` and `turnaround` request transparency by default. Full-frame stills, edits and video calls leave this off. OpenRouter and Cloudflare have no image route that paints on transparency. Bria removes a background from an existing picture.

| Provider   | Model                         | Clear background  | References |
| ---------- | ----------------------------- | ----------------- | ---------: |
| Cloudflare | `bria/rmbg-3.0`               | No (removal only) |  Exactly 1 |
| Cloudflare | `google/nano-banana-3`        | No                |         14 |
| OpenRouter | `google/gemini-nano-banana-3` | No                |         14 |

## Gemini image models

On Vercel AI Gateway, Nano Banana 3 is the default for `still`, `sheet`, `edit`, and at low thinking `lookdev` and `turnaround`; others by role: `"roles": { "image": { "provider": "<gateway id>", "model": "google/gemini-3-pro-image" } }`. The route takes Google's grant and terms.

| Model                           | Estimate at 1K / 2K / 4K | Ratios       | Clear background | References |
| ------------------------------- | ------------------------ | ------------ | ---------------- | ---------: |
| `google/gemini-nano-banana-3`   | $0.13 / $0.15 / $0.21    | 1:8 to 8:1   | Yes              |         14 |
| `google/gemini-nano-banana-2.1` | $0.10 / $0.12 / $0.18    | 1:8 to 8:1   | No               |         14 |
| `google/gemini-3-pro-image`     | $0.23 / $0.23 / $0.34    | 9:16 to 21:9 | No               |         14 |

None takes a seed: `supportsSeed`, a seeded `plan`, a ratio the model lacks or a size above 4K exits 2 before any reservation. `size` sets ratio and tier, else `providerOptions` do, checked alike (ratio else 1:1, tier else 1K). A call reserves 1,120 tokens per reference, its tier's price and its 4,096-token `maxOutputTokens`; Nano Banana 3, thinking past it, 8,192 ([why](decisions/image-models.md#nano-banana-3-sends-4096-thinking-tokens-and-reserves-8192)).

## OpenAI image models

Use the name below on an `openai` role, or prefix it with `openai/` on Vercel. Both inherit OpenAI's grant and prices. Estimates are USD for 1024×1024 output alone, rounded up by token bound. Prompt bytes add $5 per million and each reference adds $0.0128.

| Model                    |    Low | Medium | High | Xhigh |  Max | Sizes    | Clear background | References |
| ------------------------ | -----: | -----: | ---: | ----: | ---: | -------- | ---------------- | ---------: |
| `gpt-image-2.5-flare`    | 0.0075 |  0.015 | 0.06 | 0.105 | 0.24 | Flexible | Yes              |         16 |
| `gpt-image-2.5-sunburst` | 0.0075 |  0.015 | 0.06 | 0.105 | 0.24 | Flexible | Yes              |         16 |
| `gpt-image-2.6-flare`    |  0.027 |  0.045 | 0.06 | 0.105 | 0.24 | Flexible | Yes              |         16 |
| `gpt-image-2.6-sunburst` |  0.027 |  0.045 | 0.06 | 0.105 | 0.24 | Flexible | Yes              |         16 |

Flexible sizes have edges divisible by 16 up to 3,840 px, a ratio from 1:3 to 3:1 and 655,360 to 8,294,400 pixels. The default is 1024×1024 (1536×1024 for sheets), high quality and PNG. Set `providerOptions.openai.quality` to change quality. Unknown values and `auto` reserve at max.

For a portrait drawn when a player meets a merchant, put this on the image role in developer settings (use the name of your Vercel provider).

```json
{
  "provider": "vercel",
  "model": "openai/gpt-image-2.6-sunburst",
  "providerOptions": {
    "openai": { "quality": "medium", "complexity": "low" }
  }
}
```

Lower `quality` spends fewer output tokens on fine detail and can shorten the wait. On GPT Image 2.6, `complexity` controls planning independently. Choose `low` for a simple subject, `medium` for more planning or `high` (the model default) for intricate layouts. The plan and call record include explicit choices.

Keep the default PNG for CLI stills and sheets. It preserves detail and transparency, and the CLI cannot decode WebP.

In [make()](../packages/assetgrove-make/README.md), set `quality`, `complexity` and `outputFormat` directly on the Vercel route. For a smaller download, try `outputFormat: "webp"`. JPEG can arrive faster than PNG but loses transparency. Both WebP and JPEG can lose fine detail.

## Direct routes (Anthropic and OpenAI)

The `anthropic` and `openai` adapters call each provider's own API through `@ai-sdk/anthropic` and `@ai-sdk/openai`. Their endpoints are fixed. Both are paid and report no usage to an ordinary key, so each call settles at what it reserved. Typed decisions use structured output (`decision.decisionSource: "structured-output"`). Each default grants the customer ownership (`LicenseRef-anthropic-api` or `LicenseRef-openai-api`, plan `api`).

| Adapter     | Roles                             | Model                    | Estimate             |
| ----------- | --------------------------------- | ------------------------ | -------------------- |
| `anthropic` | `compare`                         | `claude-opus-5-6`        | $0.02                |
| `anthropic` | `vision`, `planning`              | `claude-sonnet-5-5`      | $0.10                |
| `anthropic` | `decisions`                       | `claude-haiku-5-5`       | $0.01                |
| `openai`    | `image`, `edit`                   | `gpt-image-2.6-sunburst` | $0.31, `sheet` $0.34 |
| `openai`    | `vision`, `planning`, `decisions` | `gpt-6.1-terra`          | $0.02                |

Anthropic has no image models: with Anthropic alone, `image` and `edit` exit 2 `route_unavailable`.

Neither default decisions model has a cut in `policy/prompt-policy-cuts.json`, so a request with prompt text exits 2 `route_unavailable`. Record a measured cut in `promptPolicy.cuts`, or route `prompt-policy` alone to a measured route ([prompt-policy.md](prompt-policy.md#the-cut-per-route-and-the-middle-band)).

`pnpm test:real` (`test/real/routes.real.ts`) calls these routes when the keys are set.

## Local-only recipe

Everything 2D except `edit` runs offline on two loopback OpenAI-compatible servers:

- an image server: `/v1/images/generations` and `/v1/images/edits`;
- a chat server: `/v1/chat/completions` with image input and a JSON-schema `response_format`.

1. Start both on loopback, for example `http://127.0.0.1:8080/v1` and `http://127.0.0.1:8081/v1`.
2. Add them as `openai-compatible` providers with `"free": true`, which needs a loopback `baseURL`. A free provider writes no ledger entry and needs no declared limit.
3. Route `image` to the image server, and `vision`, `decisions` and `planning` to the chat server. The adapter has no default routes, so a role left out has no route. Give each role the `outputGrant` and `providerTerms` its model's licence gives.
4. Measure the chat model on the prompt policy's red-team set and record its cut in `promptPolicy.cuts` under `openai-compatible:<model>`. Without it, a request with prompt text exits 2 `route_unavailable`.
5. `stage` a `still`.

```jsonc
{
  "providers": {
    "images": {
      "adapter": "openai-compatible",
      "baseURL": "http://127.0.0.1:8080/v1",
      "free": true
    },
    "chat": { "adapter": "openai-compatible", "baseURL": "http://127.0.0.1:8081/v1", "free": true }
  },
  "roles": {
    "image": {
      "provider": "images",
      "model": "<model>",
      "outputGrant": {
        "license": "<SPDX or LicenseRef-*>",
        "plan": "local",
        "commercial": true,
        "relabel": true
      },
      "providerTerms": "<the model's licence>"
    }
    // "vision", "decisions" and "planning": the same, with "provider": "chat" and the chat model.
  }
}
```

A `sprite-strip` needs an `edit` route; without one it exits 2 `route_unavailable` before any reservation. Route `edit` to a loopback image server that takes reference images, or to a paid provider. `test/release/local-route.test.ts` runs this setup against a loopback fixture server.

## 3D routes (Tripo, not the gateway)

3D characters ([characters-3d.md](characters-3d.md)) call Tripo's API directly, with the key in the tripo entry's `keyEnv` (`TRIPO_API_KEY` by default). Their identity call goes through the `decisions` route. On paid credits Tripo's output is owned: `LicenseRef-tripo-paid`, plan `paid`. A call costs the task's `credits_consumed` × the entry's `usdPerCredit`; without it, the route estimate, marked `estimated`.

| Operation | Model                    | Calls                                            | Estimate       |
| --------- | ------------------------ | ------------------------------------------------ | -------------- |
| `model3d` | `tripo/v3.1-20260211`    | 500 to 20,000 triangles, low-poly, textured PBR  | $0.40          |
| `model3d` | `tripo/v3.5-20261108`    | Larger budgets or no limit, textured PBR         | $0.40          |
| `rig3d`   | `tripo/animate-rig`      | Biped `v3.0-20260909`, quadruped `v2.5-20260210` | $0.25          |
| `clips3d` | `tripo/animate-retarget` | One call per library clip                        | $0.10 per clip |

An explicit model in settings wins. `tripo/P2-20260801` takes 48 to 50,000 triangles and costs $1.10 a textured model. Tripo accepts up to 2,000,000 faces on v3.5 and 100,000 for rigging. Uploads use PNG or JPEG. Task files expire after seven days. Make the model again if they expire.

One candidate makes one `model3d`, one `model3d-facing`, one `rig3d`, one `clips3d` per needed clip and one `identity` call. A family that is not exactly a library key counts as a needed clip, and its `clip-map` decision is reserved once per request.

The `clips3d` route's `library` maps gait → family → `{ clip, loop }`:

- biped: `idle`, `walk`, `run`, `jump`, `turn`, `hurt`, `fall`, `climb`, `dive`, `slash`, `shoot` (`preset:<family>`);
- quadruped: only `walk` (`preset:quadruped:walk`). Tripo refuses other quadruped preset names.

The [rig and preset versions](decisions/characters-3d.md#tripo-rig-and-retarget-versions) must match. A quadruped `idle` is reported missing, not faked.

## Documented model declarations

A role or route may record a model's documented source and training-data claims in `modelDeclarations`. Each fact has a verbatim `statement` and the `evidence` that supports it:

```json
{
  "modelDeclarations": {
    "source": {
      "statement": "Derived from Example Base v2.",
      "evidence": "https://example.invalid/model-card#source"
    },
    "trainingData": {
      "statement": "Provider reports licensed and synthetic images.",
      "evidence": "https://example.invalid/model-card#training"
    }
  }
}
```

Each call's provenance records both facts: a supplied one as `status: "documented"`, a missing one as `status: "unknown"`. The record is a claim, not a verification. It grants no output rights and does not change the `outputGrant` or licence checks. A route that changes provider or model does not inherit another model's declarations; a same-model object replaces the default's whole.
