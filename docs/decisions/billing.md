# Billing and provider calls

## Billing separates where cost comes from and whether it can be looked up; core decides what is paid

A provider's billing declares `settle: "reported" | "declared"`, where a call's cost comes from. It also declares `reconcile: "lookup" | "unavailable"`, whether that cost can be looked up later. Every core adapter declares both ([settings.md](../settings.md#billing)).

- **`declared` settles at the route's estimate, the ceiling**, or at the adapter's lower estimate. `reported` settles at the reported cost.
- **`paid` is computed by core.** Except Codex Sound, providers are paid unless settings say `free` and its `baseURL` passes `isLoopback` (`src/settings.ts`). `createProvider` overwrites every billing's `paid`, so a pack cannot call itself free.
- **Holds above the ceiling.** A paid settle above its route's estimate appends a hold (`reason: "cap-broken"`) only when settled spend passes a confirmed cap (run, work item or daily); each is checked. After all lookups, reconcile judges the confirmed caps and reports corrections and any hold in `run.json`; within the caps it reports an overrun. Every hold records its reason (`cap-broken`, or `reconcile-gap` for a gap above the margin) and why; a `cap-broken` hold also records the cap it broke. Every later paid run exits 3 `spend_hold`, saying why, until a person acknowledges it.
- **`estimate` only lowers.** Core reserves the lower of a provider's `estimate(request, kind)` and the ceiling. An estimate above the ceiling exits 3 `cap_refused`, naming `routes.<operation>.estimatedCostUsd`.
- A billing missing either field, or naming another value, is refused when the provider is made.

## Skipping an unlimited key preserves the current limit

Without explicit acceptance, a proposed unlimited key leaves the provider’s limit alone. Both JSON and human output describe the limit in the file at confirmation, or say the provider stays undeclared if it has none. Paid calls still use that declaration.

## Concurrent provider calls: no pool cap without a measured rate

`runConcurrently` (`src/concurrent.ts`) starts every task at once, because no provider rate limit is measured. Set `limit` only for a measured cause, recorded here.

Reserve an optional group against the remaining run cap and append its paid slots together in one ledger write. Check the sum against earlier reservations so simultaneous runs cannot both claim the same balance. Scope the slots to the task that requested them. Consume journal answers and adopted jobs before admitting the remaining calls. Record a claim with its run and journal key before dispatch so only actual attempts reach reconciliation. Under the same directory lock on resume, release unclaimed slots at zero before checking limits. Leave interrupted claims charged. Retries reserve separately so they cannot consume another call’s allowance.

Spend bound: reservations never pass the cap. Settled spend can pass it only by the overruns of calls already in flight, and each overrun is a forecast defect.

## Cloudflare uses the catalog API through guarded fetch

`src/gateway/cloudflare.ts` sends `{model, input}` to the account's `/ai/run` endpoint. Cloudflare's Node SDK (`cloudflare` 7.5.0) puts the model in the path and sends raw input. Cloudflare's `agents/models/ai-sdk` (0.38.1) lacks both an injected guarded fetch and general video support. The adapter therefore writes the catalog requests here, uses Zod for structured responses and restricts credential-free downloads to [known hosts](../cloudflare.md#privacy-and-network).

Cloudflare's catalog ignores `cf-aig-zdr`. Under Unified Billing with Cloudflare-managed credentials, Jev and Lyria 4 support zero retention. Before each call to either, guarded fetch reads the default gateway settings. Only `result.zdr: true` permits dispatch. A failed check costs nothing. Every model call disables logging. A lookup could depend on a log that was never collected, so calls settle from reported cost or complete usage at catalog prices, falling back to estimates. Failed requests keep their provider IDs in the ledger.

Bria only removes backgrounds. To avoid charging for unintended edits, it accepts one image and the exact prompt `remove background`.

## OpenRouter requests are written here, vision runs on the AI SDK

The `openrouter` adapter sends vision through `@ai-sdk/openai-compatible`, a dependency. OpenRouter's chat completions are OpenAI-compatible, and the response body gives each call's `usage.cost`.

Its other requests are written here: images (`POST /images`), typed decisions (`POST /decisions`), speech (`POST /audio/speech`), and the free key and generation lookups. Each is one JSON request through the guarded `fetch`. Looked at:

- `@openrouter/sdk`, OpenRouter's official SDK, covers all of them but runs an install script (`postinstall`). Under pnpm 12, installing Assetgrove then stops with `ERR_PNPM_IGNORED_BUILDS` (`test/package.test.ts`).
- `@openrouter/ai-sdk-provider` covers chat and decisions, the latter on the alpha endpoint. It does not cover images, speech or the lookups, so it adds a dependency and leaves most requests written here.
- `@ai-sdk/openai-compatible` takes images only as the OpenAI images API shapes them. OpenRouter's `input_references`, `aspect_ratio` and `resolution` are not that shape, and its speech and lookups are outside the package.

Decisions go to the Decisions API, not to chat completions with a schema. The decider is a typed decision model there too, and its answer carries probabilities, confidence and cost.

Seed Audio is asked for raw PCM, its only lossless format (`wav` is refused). Core's encoder writes the WAV master from it, at the rate and channels the content type names.

## Cloudflare Luna

Use 100,000 input tokens per image for Luna. The $0.40 call ceiling covers 16 identity-cast pictures at $0.02 each plus prompt and output. At 8192 × 8192 that covers 65,536 patches at 1.5 tokens each plus framing, above the measured 1.2. The catalog gives two prices without a crossover. Reserve and estimate at long rates above the largest measured prompt (4,929 tokens) to avoid assuming a larger short tier. Settle at the reported cost when available.
