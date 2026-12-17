# Developer settings

Developer settings are one per-user file outside every project. Only this file sets providers, routes, grants and caps above the defaults. Shared files and request inputs never do.

`assetgrove settings path|show|check` prints the file's location, the loaded values and the adapter-aware checks.

## Location

1. `$ASSETGROVE_CONFIG`: an absolute path to a file that exists.
2. Otherwise `<configHome>/assetgrove/settings.json`. configHome is `$XDG_CONFIG_HOME` or `~/.config`, and `%APPDATA%` on Windows.

`configDir` is the directory that holds the file. With no file, every default applies and there are no providers.

## Schema

The file is JSON with `"format": "assetgrove-settings/2"` (format lines: [target-profile.md](target-profile.md)). Every object is strict: an unknown field is refused. Only a pack's `extensionSettings` block and a pack adapter's `providers.<id>` entry take fields core does not define ([Pack settings](#pack-settings)).

```jsonc
{
  "format": "assetgrove-settings/2",
  "caps": { "runUsd": 5, "dailyUsd": 10, "workItemUsd": 5 },
  "providers": {
    "vercel-ai-gateway": {
      "limit": { "kind": "key-budget", "usd": 20, "period": "monthly" },
    },
  },
}
```

- `stateDir`: absolute directory for run state, outside every project. Default: `<stateHome>/assetgrove` (`$XDG_STATE_HOME` or `~/.local/state`; `%LOCALAPPDATA%` on Windows).
- `headless.operator`: present, the mode is headless, run by this operator. Default: attended.
- `delegation`: `by`, `scopes` (`pick`, `spend`, `command`), `note`. See [Delegation](#delegation).
- `caps`: `runUsd`, `dailyUsd`, `workItemUsd`. See [Caps and ledger](#caps-and-ledger). Default: 5 / 10 / 5.
- `providers.<id>`: `adapter` (default: the id), `keyEnv` (the variable that holds the key), `keyAttached`, `baseURL`, `free`, `usdPerCredit`, `limit`. An entry may hold only `limit`. See [Providers](#providers).
- `providers.<id>.limit`: `kind` (`key-budget`, `team-budget`, `project-hard-limit`, `workspace-limit`, `prepaid`, or `unlimited` with `acceptUnlimited: true`), `usd`, `period`.
- `roles.<role>`: a route for every operation of the role. See [Roles and routes](#roles-and-routes). Default: the adapters' default routes.
- `routes.<operation>`: a route for one operation; overrides its role. Default: the role.
- `extensions`: packages whose code may run, resolved from the project. Only this field loads code ([extensions.md](extensions.md)).
- `extensionSettings`: each listed pack's settings, by package name. See [Pack settings](#pack-settings).
- `environment.allow`: refused variables allowed for their values. See [Environment](#environment).
- `audio.loudness`: `target`, `tolerance`, `truePeakCeiling`, `encoderHeadroom`, used where the target profile has no `audio.loudness` ([target-profile.md](target-profile.md#audio)).
- `audio.ffmpeg`: absolute path of FFmpeg, run under approval. It runs as the tool `audio:ffmpeg` for an `aac` rendition ([audio.md](audio.md#aac-through-ffmpeg)) and as `video:ffmpeg` to decode a video route's clip ([sheet-import.md](sheet-import.md#the-video-route)).
- `reconcile`: `marginUsd`, `marginPct`, `pendingMaxAgeHours`. See [Reconcile](#reconcile). Default: 0 / 0 / 24.
- `spend.acknowledgedHolds`: ids of spend holds a person has looked at.
- `keyGuard.acknowledgedBlobs`: Git blob ids a person has checked hold no live key. See [Tracked keys](#tracked-keys).
- `commands.approved`: approved commands, matched by `hash`; `kind`, `argv`, `cwd` and `note` are for the reader. Headless settings honour no other approval, except a `command` delegation.
- `promptPolicy`: `allow`: allow terms. `cuts`: measured cuts by `<adapter>:<model>` ([prompt-policy.md](prompt-policy.md#the-cut-per-route-and-the-middle-band)).
- `contentCredentials`: `certificate`, `privateKey`. See [Content credentials](#content-credentials). Default: a development certificate.
- `storage`: `store` and `repositories` ([storage.md](storage.md)). Default: no store; every repository not public.
- `search`: see [Search](#search).
- `confirmedBy.<path>`: who confirmed a written field: `method`, `at`, `client`.

### Search

Present, `search` defaults to `embedder: "local"`, `model: "siglip2-base"`, `candidates: true`, `nearMatch: true` and `folders: []`. The local store is always `<stateDir>/search`.

- `embedder`: `local`, `scripted` (tests) or `route` (hosted, below).
- `folders`: absolute folders whose images are indexed beside the library.
- `store.uri`: a shared remote store, `s3://`, `gs://` or `az://`.
- `store.options`: only `endpoint` (https, no user name, password or query) and `region`.
- `store.credentialsEnv` (required): the variables that hold the credentials. `s3://` takes `accessKeyId`, `secretAccessKey` and optional `sessionToken`; `gs://` takes `serviceAccountKey` (the key JSON); `az://` takes `accountName` and `accountKey`.
- `store.writer`: `true` on the one machine that builds the shared index. Default `false`, read-only here.

The store gets only the named credentials, never ones found on the machine. A named variable that is unset exits 2 `settings_invalid`.

**Hosted embeddings** (`embedder: "route"`) go through the `embeddings` role (or `routes.embed`), whose adapter needs the `embed` capability. On the gateway only a Google multimodal model, such as `google/gemini-embedding-2`, qualifies. The provider receives every indexed image and every query, and `search index` and `find` become paid requests ([search commands](../packages/assetgrove-search/skills/assetgrove-search/references/commands.md)). `find --outliers` is paid under every embedder, for its `style-outlier` decisions. An index built by another embedder exits 2 `embedder_changed` until `search index --rebuild`.

## Content credentials

Hand-off signs a C2PA manifest into every PNG, JPEG and WebP it writes ([disclosure.md](disclosure.md#content-credentials)). The key and certificate come only from `contentCredentials`:

- `certificate`: a PEM chain, signer first.
- `privateKey`: a PEM PKCS#8 key, ECDSA P-256 or P-384, Ed25519 or RSA.

Both are absolute paths outside every project. Without them, Assetgrove signs with a development CA it creates once under `<stateDir>/content-credentials/` (`chain.pem`, `signer.key`, `ca.pem`), and the disclosure summary says so. Readers report that signature valid but untrusted.

## Refusals

Loading refuses with exit 2 `settings_invalid` when:

- the file, `configDir`, `stateDir` (set or default) or a `contentCredentials` path is inside a project;
- any field is named `apiKey`, `key`, `token` or `secret`, in any case (ids such as a provider called `key` are fine);
- a `baseURL` carries a user name, password or query, or is neither https nor http on a loopback host (`localhost`, `127.0.0.0/8`, `[::1]`);
- `free` is set without a loopback `baseURL`;
- a role or route names a provider not in `providers`;
- an `extensionSettings` block names a package `extensions` does not list.

A project is a directory that holds `.git`, below the account's home and never `$HOME` itself. It is found at or above the cwd, `--target` or an input file's real directory. A linked worktree's main checkout and siblings, and a submodule's superproject, count too. Paths compare by real path, case-insensitively on Windows and macOS.

Building the run context also exits 2 `settings_invalid` for:

- an unknown `adapter` (`extension_unavailable` for an unknown `<ext>:<id>`);
- a `baseURL` on an adapter with a fixed endpoint;
- pack blocks or options that fail the pack's schemas ([Pack settings](#pack-settings)).

## Providers

The key is read from `keyEnv`, else the adapter's default variable, and passed to the SDK with the `baseURL`, so `*_BASE_URL` variables never apply. With `keyAttached: true` (gateway only, without `keyEnv`) no key is read or sent; the platform attaches it ([cloud-sessions.md](cloud-sessions.md)).

| Adapter             | Key variable         | `baseURL`                                       | Cost                                                                  |
| ------------------- | -------------------- | ----------------------------------------------- | --------------------------------------------------------------------- |
| `vercel-ai-gateway` | `VERCEL_AI_GATEWAY_API_KEY` | optional relay; default `https://ai-gateway.vercel.sh/v4/ai` | reported by the gateway                                    |
| `anthropic`         | `ANTHROPIC_API_KEY`  | refused (api.anthropic.com)                     | the route estimate                                                    |
| `openai`            | `OPENAI_API_KEY`     | refused (api.openai.com)                        | the route estimate                                                    |
| `tripo`             | `TRIPO_API_KEY`      | refused (api.tripo3d.ai)                        | credits × `usdPerCredit`; without it, the route estimate              |
| `stability`         | `STABILITY_API_KEY`  | refused (api.stability.ai)                      | 8 credits a generation × `usdPerCredit` (default $0.01)               |
| `elevenlabs`        | `ELEVENLABS_API_KEY` | refused (api.elevenlabs.io)                     | $0.12 a minute of requested duration (30 s when none)                 |
| `gemini`            | `GEMINI_API_KEY`     | refused (generativelanguage.googleapis.com)     | $0.10 a song, reserved and settled as reported; a blocked request settles at $0 |
| `openai-compatible` | `keyEnv`, if the server takes a key | required                         | the route estimate; free with `free` on a loopback `baseURL`          |
| `scripted`          | none                 | refused                                         | the test stand-in; free unless its script sets `paid: true`           |

### Audio routes

The `audio` role (capability `audio`) serves audio calls ([extensions.md](extensions.md#audio-calls)). With more than one audio adapter configured, set `roles.audio`.

| Model                     | Route                                                                      | Default of   | Price                       |
| ------------------------- | -------------------------------------------------------------------------- | ------------ | --------------------------- |
| `stable-audio-2.5`        | Synchronous, 1 to 190 s, with a seed.                                      | `stability`  | 8 credits a generation      |
| `stable-audio-3.0`        | A job journaled at submit, up to 380 s, kept 24 h. A resumed run collects the same job. | none: route provider `stability` to this model; it keeps its terms and estimate | 8 credits a generation |
| `eleven_text_to_sound_v3` | Synchronous, 0.5 to 30 s, no seed.                                         | `elevenlabs` | $0.12 a minute requested    |
| `lyria-4`                 | Synchronous, music only, 45 to 307 s, 48 kHz 16-bit stereo WAV, no seed.   | `gemini`     | $0.10 a song                |

- **ElevenLabs.** Install its optional peer SDK, `@elevenlabs/elevenlabs-js`. Its tier is read at `doctor`, plan and each call: a free tier is refused, as is a sample rate it lacks. `providerOptions.elevenlabs.sampleRate` takes 8000, 16000, 22050, 24000, 32000, 44100 or 48000 (default 44100); 44100 and 48000 need Pro or above. A refusal at plan exits 2 `route_unavailable`. Each call records the tier as its grant's `plan` (`exclusive: false`).
- **Gemini (Lyria 4).** Install its optional peer SDK, `@google/genai` 3.10.0. Terms: Gemini API Additional Terms, effective 2026-03-23, grant `LicenseRef-google-gemini-api`, plan `paid`, `exclusive: false`. A profile whose `audio.sampleRate` is not 48000, or an `sfx` or `ambience` spec, exits 2 `route_unavailable` at plan; a duration outside 45 to 307 s exits 2 `invalid_input` at plan. A request Google blocks settles at $0 and exits 4. The training opt-out is recorded with source `provider terms`. When the WAV carries its embedded C2PA manifest, the provider's original is kept beside the candidate as the artifact `provider-source.wav` ([disclosure.md](disclosure.md)).
- **Format.** Every route is asked for WAV; any other result is refused at intake.
- **Training opt-out.** No vendor's opt-out can be read through its API. Declare it on the route or role: `"trainingOptOut": { "optedOut": true, "since": "2026-11-20" }`. Each call records it as declared by the developer, except on Lyria 4, whose opt-out comes from the provider's terms.
- **Refused routes** exit 2 `route_unavailable`, naming the reason:
  - a CC BY-NC model (an `NC` licence, MusicGen, AudioGen);
  - open-weight Stable Audio on any adapter but `stability`;
  - `elevenlabs/*` through the AI Gateway;
  - Eleven Music (`music_v1`, `eleven_music…`);
  - Suno and Udio (no public API).

### Billing

Every adapter's billing declares:

- **`settle`**: `reported` takes the cost the provider reports (none reported: what was reserved, `costSource: "estimate"`); `declared` takes what was reserved.
- **`reconcile`**: `lookup` (the adapter provides `callCost` by request ID) or `unavailable`. See [Reconcile](#reconcile).

Among core adapters, `settle` is `reported` for the gateway, Tripo, Stability and scripted, else `declared`. `reconcile` is `lookup` for the gateway and Tripo. `settings check` reports both per provider.

**Core decides what is paid.** A provider is paid unless its entry says `free` and its `baseURL` is loopback. An adapter cannot declare itself free. The scripted adapter is the exception: its script's `paid` decides.

**The route's estimate is the ceiling.** Each call reserves its route's `estimatedCostUsd` first. An adapter's `estimate(request)` may lower the reservation. An estimate above the ceiling refuses the call (exit 3 `cap_refused`), naming the route and `routes.<operation>.estimatedCostUsd`.

**A settle above the ceiling holds.** A call that costs more than its route's estimate settles at its cost and appends a spend hold with `reason: "settle-above-ceiling"`. Likewise when reconcile finds it later. A failed call keeps its reservation, unless its provider looks up a cost of zero.

### Default route prices

`init` and `settings show` list each default route's price (`prices`) with no settings file or key: [prices.md](prices.md).

## Roles and routes

| Role                          | Operations                                                                                                                                                                                                                                                                                                                 | Capability          |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `image`                       | `still`, `sheet`                                                                                                                                                                                                                                                                                                           | image               |
| `edit`                        | `edit`, `lookdev`, `turnaround`, `fix`                                                                                                                                                                                                                                                                                     | edit                |
| `vision`                      | `vision`, `lookdev-locate`, `lookdev-groom`, `lookdev-markings`, `identity-cast`, `identity-check`, `material-qa`                                                                                                                                                                                                          | vision              |
| `decisions`                   | `identity`, `flicker`, `holes`, `fix-scale`, `prompt-policy`, `brief-policy`, `reference-view`, `model3d-facing`, `lookdev-marking`, `bible-staleness`, `motion-template`, `style-outlier`, `cutout`, `landmark`, `handedness`, `sheet-blob`, `style-verdict`, `brief-clamp`, `ui-asset`, `map-flicker`, `clip-map`, `turnaround-subject` | decide              |
| `planning`                    | `compiler`                                                                                                                                                                                                                                                                                                                 | vision              |
| `model3d`, `rig3d`, `clips3d` | the operation of the same name                                                                                                                                                                                                                                                                                             | model, rig, animate |
| `embeddings`                  | `embed`                                                                                                                                                                                                                                                                                                                    | embed               |
| `audio`                       | `audio`                                                                                                                                                                                                                                                                                                                    | audio               |
| `video`                       | `video` ([sheet-import.md](sheet-import.md#the-video-route))                                                                                                                                                                                                                                                               | video               |

An operation's route is `routes.<operation>`, else `roles.<role>`, else the default route of the one configured provider that has one:

- `vercel-ai-gateway`: every 2D operation, and `video` (a queued job a resumed run collects).
- `openai`: the `image`, `edit`, `vision`, `decisions` and `planning` roles.
- `anthropic`: the `vision`, `decisions` and `planning` roles.
- `tripo`: `model3d`, `rig3d`, `clips3d`.
- `stability`, `elevenlabs`, `gemini`: `audio`.
- `openai-compatible`: none.
- `scripted`: all but `embed`, only where no other configured provider has a default.

No adapter routes `embed`; set `roles.embeddings`. The models are in [models.md](models.md#default-routes).

Two or more configured providers with a default for one operation, and neither field set: reading that route exits 2 `settings_invalid`, naming the providers and field. `init --providers` returns the entries (`suggestedRoles`, `suggestedRoutes`): Anthropic before the gateway needs `roles.vision`, `roles.decisions` and `roles.planning`; the gateway beside Tripo, nothing. A route whose provider lacks the role's capability exits 2 `route_unavailable` before any reservation.

**Kind operations.** A kind declares its operations with their roles ([extensions.md](extensions.md#operations-and-roles)). A pack's operation, such as `"pixel:still": "image"`, routes by `routes["pixel:still"]`, else its role. Else it takes the default of its role's core operation: `still` for `image`, `identity` for `decisions`, `compiler` for `planning`. A `routes` entry for an operation a loaded pack does not declare exits 2 `settings_invalid`.

### A route entry

- `provider`, `model`: required.
- `estimatedCostUsd`: the most one call can cost, reserved before each call.
- `outputGrant`: `license`, `plan`, `commercial` and `relabel` (required), `attribution`, `exclusive` ([Provider output grants](decisions.md#provider-output-grants)). Every call needs one, vision calls included. Without one, output stages but `pick` and `write-families` exit 7 `license_refused`.
- `providerTerms`, `providerTermsAsOf`: the terms text and the date (`YYYY-MM-DD`) it was read, recorded on each call.
- `providerOptions`: by provider name, each a plain object the adapter receives with every call, such as `{"tripo": {"pbr": false}}`.
- `trainingOptOut`: `{ optedOut, since }`, recorded on each call ([Audio routes](#audio-routes)).
- `modelDeclarations`: documented `source` and `trainingData` claims ([models.md](models.md#documented-model-declarations)).
- The [Route options](#route-options).

**Grants belong to the (provider, model) pair.** An override that names its provider's default model keeps the default's grant, terms, estimate, provider options and route options. Each field it sets replaces the default's whole. New `providerTerms` without `providerTermsAsOf` drop the default's date. An override that changes the provider or the model takes nothing from the default and must set `estimatedCostUsd`, unless its provider is `free` or scripted. The exception is a model the adapter lists among its model routes, such as `stable-audio-3.0`: it takes that model route as its default.

Provider and route options that differ from the default enter the call's journal key and request digest: a changed option makes a new call and spend confirmation; after `plan`, `apply` exits 2 `plan_changed`.

Every call records its route as `<providerId>:<operation>:<model>`. `init` lists each operation's provider, host, upstream vendor, terms and `retention` (`local` for loopback or scripted). Recorded terms are not a licence.

The `prompt-policy` operation runs only on a route with a measured cut: an entry for its `<adapter>:<model>` in `policy/prompt-policy-cuts.json` or in `promptPolicy.cuts`. A settings cut is `{"confirmAt", "refuseAt", "refusalRate", "falseRefusalRate"}`, each 0..1. Its refusal rate is at least 0.9 and its false-refusal rate at most 0.1. It wins over the package's entry. On an unmeasured route, a request with prompt text exits 2 `route_unavailable` at the plan step. Route `prompt-policy` alone with `routes.prompt-policy` to keep another decisions model for the rest ([prompt-policy.md](prompt-policy.md#the-cut-per-route-and-the-middle-band)).

A local-only setup is in [models.md](models.md#local-only-recipe).

### Route options

- `size`: the image size asked for (`still`, `sheet`, `lookdev`, `turnaround`). `<width>x<height>`, e.g. `"1536x1024"`. Core default: `sheet` 1536x1024, `edit` none, else 1024x1024.
- `supportsSeed`: whether a seed is sent and recorded. `true` or `false`. Core default: `true` on the Stable Audio models, `false` on Lyria 4.
- `forward`: the axis the `model3d` route's models face. Assetgrove turns each to the profile's `model3d.forward`. `"+x"`, `"-x"`, `"+z"` or `"-z"`; unset means `"+z"`. Core default: `"+x"` (Tripo).
- `library`: the `clips3d` route's animation library, by gait then family. `{ "<gait>": { "<family>": { "clip": "…", "loop": true } } }`. Core default: Tripo's presets.
- `styleReferences`: style reference images per call ([style-references.md](style-references.md)). Integer 0 to 16. Core default: 4 on `still` and `sheet`, else 0.
- `rigTypes`: the `rig3d` route's rig type per gait; an unlisted gait uses its own name. `{ "<gait>": "<rig type>" }`. Core default: `biped`, `quadruped`.
- `nativeAlpha`: cut-out stills keep the model's transparency ([why](decisions.md#stage-keeps-nano-banana-3s-own-transparency-1013-2026-12-12)). Core default: `true` on Nano Banana 3.

### Former image routes

Gateway: [#991](decisions.md#nano-banana-3-is-the-default-for-still-sheet-and-edit-991-2026-12-11), [#1020](decisions.md#nano-banana-3-at-low-thinking-is-the-default-for-lookdev-and-turnaround-1020-2026-12-12). gpt-image-2's `sheet` keeps 1536x1024:

```json
"routes":{"still":{"provider":"vercel-ai-gateway","model":"openai/gpt-image-2"},
"sheet":{"provider":"vercel-ai-gateway","model":"openai/gpt-image-2"},
"edit":{"provider":"vercel-ai-gateway","model":"bfl/flux-kontext-pro"},
"lookdev":{"provider":"vercel-ai-gateway","model":"openai/gpt-image-2"},"turnaround":{"provider":"vercel-ai-gateway","model":"openai/gpt-image-2"}}
```

## Caps and ledger

Every paid call is recorded in `<stateDir>/spend.jsonl`. A call that would pass a cap is refused first.

| Cap                | Bounds                                                                                         | Default |
| ------------------ | ---------------------------------------------------------------------------------------------- | ------- |
| `caps.runUsd`      | One run.                                                                                       | $5      |
| `caps.dailyUsd`    | Everything recorded in the last 24 hours.                                                      | $10     |
| `caps.workItemUsd` | One work item, named by `--work-item` or `ASSETGROVE_WORK_ITEM`. Without one, only the daily cap applies. | $5      |

A run's cap is the lowest of `caps.runUsd`, `--cap`, a run options file's `capUsd` ([generation-knobs.md](generation-knobs.md)) and a command's own lower default (`look-dev`, `fix-frame`). The run reports it as `capUsd` with `capSource` (`settings`, `flag`, `runOptions` or `command`). A target profile's `spend` limits only lower caps ([target-profile.md](target-profile.md#spend)). Only a person raises a cap.

Spend refusals exit 3:

- `cap_refused`: a cap would be passed; `--cap` above `caps.runUsd`; a gateway HTTP 402, or HTTP 429 `insufficient_quota`.
- `provider_limit_undeclared`: a paid call to a provider with no `limit`.
- `provider_limit_mismatch`: a `prepaid` limit whose `usd` the provider's balance exceeds (`spend check`).
- `spend_hold`: a spend hold is not acknowledged.

`assetgrove spend status` shows the ledger, caps, holds and (`--profile`) project total. `assetgrove spend check` reports each provider's limit and reading. It reads the balance of the gateway (`getCredits`), Tripo and Stability (credits × `usdPerCredit`); other providers' limits are declared only. A reading verifies only a `prepaid` limit with `usd`.

### Reconcile

When a paid run ends, it compares the ledger with the provider's per-call costs. It writes one `reconcile` entry per paid provider to `run.json`, with `status` `unavailable`, `reconciled`, `held`, `pending` or `failed`.

The gateway looks up each generation's `totalCost` (`getGenerationInfo`). Tripo looks up each task's `consumed_credit` × `usdPerCredit`.

Reconcile compares only the calls the run journaled, each by its request ID, never an account balance. Another run on the same key cannot raise a hold. A call that can never be looked up is counted in `unmatched`, on neither side. A call settled at its estimate is settled to the looked-up cost and left out of the comparison.

A gap above max(`marginUsd`, `marginPct`% of the ledger spend) appends a hold to `<stateDir>/holds.jsonl`. Every later paid run then exits 3 `spend_hold` until a person lists the hold's `id` in `spend.acknowledgedHolds` (`settings change --acknowledge-holds <id>`). A run whose journal holds a submitted job first collects it, which spends nothing new.

A lookup the provider cannot answer yet waits in `<stateDir>/reconcile.jsonl`. The next paid run retries it at its start, and `spend reconcile` retries it on demand. After `pendingMaxAgeHours` it resolves as `failed`; `spend status` lists it under `expiredLookups`.

## Tracked keys

A tracked file that holds a live key exits 2 `key_tracked`, naming the file and variable. The guard runs at MCP server start, at each paid command's start and on the `pick` and `write-families` target. It reads staged and working-tree content, skipping Git LFS pointers and files over 4 MB. The variables are `VERCEL_AI_GATEWAY_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `TRIPO_API_KEY` and every provider's `keyEnv`. It counts two things:

- **The exact value** this process holds for a variable, when 16 characters or more. Never acknowledged.
- **A key-shaped literal assigned by name**: `NAME=value`, `export NAME=value`, a JSON `"NAME": "value"`, or a YAML `NAME: value` in a `.yml` or `.yaml` file. The value has 16 or more characters, no whitespace or brackets, and is not an expression (`process.env…`, `${…}`, a leading `$`). Placeholders do not count: a whole word such as `your`, `example`, `placeholder` or `xxxx`, one repeated character, or a trailing `...`.

A by-name hit names the content's Git blob id. A person who has checked it is not a live key lists that id in `keyGuard.acknowledgedBlobs` (`settings change --acknowledge-blobs <id>`). Editing the file gives it a new blob id, so the refusal returns if the new content still matches.

## Pack settings

A pack's settings (a binary path, a size, a tier) live in `extensionSettings.<package>`, keyed by the package name in `extensions`:

```json
{
  "extensions": ["assetgrove-pack-tiles"],
  "extensionSettings": { "assetgrove-pack-tiles": { "size": 128 } }
}
```

When the extensions load, core parses each listed pack's block (`{}` when absent) with its `settingsSchema` ([extensions.md](extensions.md#pack-and-adapter-settings)) and hands the result to the pack as `context.settings`. A block that fails, or a block for a pack with no schema, exits 2 `settings_invalid`, naming the pack and each field.

A pack's tool reads its executable's absolute path from a field of this block ([extensions.md](extensions.md#tools)). A run is approved like any gated command: by its hash in `commands.approved` (`kind: "tool"`), by a person when attended, or by a `command` [delegation](#delegation).

A pack adapter (`adapter: "<pack>:<id>"`) may take fields in its `providers.<id>` entry beyond core's. Its `providerSettingsSchema` validates them; without one, any extra field is refused. A route's `providerOptions` for an adapter with a `routeOptionsSchema` are checked against it, naming the route.

A target profile, style bible or spec with a top-level `extensionSettings` or `providers` field exits 2 `invalid_input`. `settings show` shows each pack's settings as the pack receives them, and `init` lists them as `packSettings`.

## Who writes the file

`assetgrove settings change` (MCP `settings_change`) alone writes the file: the caps, each provider's `limit`, `environment.allow`, `spend.acknowledgedHolds`, `keyGuard.acknowledgedBlobs` and new `extensions` (`--limit`, `--extension` repeat). A person confirms each change once: an MCP form writes their submission; else exit 8 `confirmation_required`, then `assetgrove confirm <id>`. Headless settings exit 8, writing nothing.

The confirmation names each provider's limit kind and amount; its id hashes every value. All or none is written: only those fields, their `confirmedBy.<field path>`, and a missing file or core-adapter entry. A package must resolve from the project with an `api` core accepts, else exit 2 unasked; each shows its version, listed ones `unchanged`.

## Delegation

`delegation` (`{ by, scopes, note? }`) lets the agent's own call answer a confirmation that would otherwise ask a person. Only a person editing the file sets it. `init`, `doctor` and `settings show` show it.

A delegated confirmation records method `delegated`, `delegatedBy`, `scope`, `client` (the MCP client's name, or `cli`) and `selfReported: true`.

- `pick`: `pick` and `pick_batch`, including a turnaround pick. The agent must name the candidate, else exit 2 `invalid_input`. Risk: nobody looks at the chosen candidate.
- `spend`: spend confirmations. Risk: paid runs start without a person. Every cap and limit still applies.
- `command`: one gated command's exact hash, for that run only. No approval record is written. Risk: an agent that can change a validator or script gets it run unseen.

Delegation never answers `approve`, `library adopt`, `card accept`, `write_families`, a borderline prompt-policy clearance or `settings change`.

A confirmation is answered by, in order: headless settings, a stored or prior confirmation, the delegation, then a form, prompt or exit 8. A command: `commands.approved`, a stored approval (attended), the delegation (also headless), then a prompt or exit 8. Every delegated command leaves a record at `<stateDir>/delegated/<time>-<hash>-<random>.json`, which approves nothing later.

With `spend` delegated, the spend tools are not marked `anthropic/requiresUserInteraction`; with `pick`, `pick` and `pick_batch` are not. `approve`, `library adopt` and `card accept` stay marked.

## Environment

Only `ASSETGROVE_WORK_ITEM` steers spend; adapters read only their key variables.

Some variables can redirect a key or index data, or unwrap the TLS that carries a key. A set one exits 2 `settings_invalid` unless `environment.allow` allows its value:

- Always: `NODE_EXTRA_CA_CERTS`, `NODE_USE_SYSTEM_CA`, `NODE_TLS_REJECT_UNAUTHORIZED`, `NODE_USE_ENV_PROXY`, `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`.
- With an `anthropic` provider: `ANTHROPIC_BASE_URL`. With an `openai` provider: `OPENAI_BASE_URL`.
- With an `s3://` search store: `AWS_ENDPOINT_URL`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_DEFAULT_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_PROFILE`, `AWS_CONFIG_FILE`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_ALLOW_HTTP`.

Behind a proxy or CA, allow only what it needs; whoever runs it can read the key. The refusal's `error.fix` (`settings_change` with `allowEnvironment`) opens one form showing each value, from the server's environment.

An entry binds a value, never a name: `value` (a URL with scheme and host, minus credentials and query; a loopback proxy drops its port and needs `NODE_EXTRA_CA_CERTS` allowed), plus `sha256` for a file, or `sha256` alone for a secret. Another value is refused.

Limits: locally, the pinned certificate cannot stop an intercepting proxy whose CA key the agent can read (mitmproxy as the same user). Node may read the certificate before the check: a narrow window to swap a writable file.

The MCP server starts anyway; the check runs before every command that can send a key: every paid command (its `--dry-run` too), `spend check` and `spend reconcile`. `settings check` lists the refused variables and reads no provider. A validator or material command runs with every key variable removed from its environment, and its output is redacted.
