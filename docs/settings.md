# Developer settings

Developer settings are one per-user file outside every project. Only this file sets providers, routes, grants and caps above the defaults. Shared files and request inputs never do.

`assetgrove settings path|show|check` prints the file's location, the loaded values and the adapter-aware checks.

## Location

1. `$ASSETGROVE_CONFIG`: an absolute path to a file that exists.
2. Otherwise `<configHome>/assetgrove/settings.json`. configHome is `$XDG_CONFIG_HOME` or `~/.config`, and `%APPDATA%` on Windows.

`configDir` is the file's directory. When the default file is absent, every default applies and there are no providers. If the explicit path is missing, `doctor`, `status` and `settings path` explain how to fix it. Restore the file, create it outside all repositories with `{"format":"assetgrove-settings/2"}`, or unset `ASSETGROVE_CONFIG` to use the default path. Spending stays blocked until the path is fixed.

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
- `githubApproval`: `repository`, `approvers` ([github-approval.md](github-approval.md)).
- `caps`: `runUsd`, `dailyUsd`, `workItemUsd`. See [Caps and ledger](#caps-and-ledger). Default: 5 / 10 / 5.
- `providers.<id>`: `adapter` (default: the id), `keyEnv` (the key's variable), `accountIdEnv`, `keyAttached`, `baseURL`, `free`, `usdPerCredit`, `limit`. An entry may hold only `limit`. See [Providers](#providers).
- `providers.<id>.limit`: `kind` (`key-budget`, `team-budget`, `project-hard-limit`, `workspace-limit`, `prepaid`, or `unlimited` with `acceptUnlimited: true`), `usd`, `period`.
- `roles.<role>`: a route for every operation of the role. See [Roles and routes](#roles-and-routes). Default: the adapters' default routes.
- `routes.<operation>`: a route for one operation; overrides its role. Default: the role.
- `extensions`: packages whose code may run, resolved from the project. Only this field loads code ([extensions.md](extensions.md)).
- `extensionSettings`: each listed pack's settings, by package name. See [Pack settings](#pack-settings).
- `environment.allow`: refused variables allowed for their values. See [Environment](#environment).
- `audio.loudness`: `target`, `tolerance`, `truePeakCeiling`, `encoderHeadroom`, used where the target profile has no `audio.loudness` ([target-profile.md](target-profile.md#audio)).
- `audio.ffmpeg`: absolute path of FFmpeg (unset: the `ffmpeg` on PATH), run under approval: as `audio:ffmpeg` for an `aac` rendition or an Ogg or M4A decode ([audio.md](audio.md#aac-through-ffmpeg)), and as `video:ffmpeg` for a video route's clip ([sheet-import.md](sheet-import.md#the-video-route)) or [turnaround video](turnaround.md#from-a-walk-around-video).
- `reconcile`: `marginUsd`, `marginPct`, `pendingMaxAgeHours`. See [Reconcile](#reconcile). Default: 0 / 0 / 24.
- `spend.acknowledgedHolds`: ids of spend holds a person has looked at.
- `keyGuard.acknowledgedBlobs`: Git blob ids a person has checked hold no live key. See [Tracked keys](#tracked-keys).
- `commands.approved`: approved commands, matched by `hash`; `kind`, `argv`, `cwd` and `note` are for the reader. Headless settings honour no other approval, except a `command` delegation.
- `promptPolicy`: `allow`: allow terms. `cuts`: measured cuts by `<adapter>:<model>` ([prompt-policy.md](prompt-policy.md#the-cut-per-route-and-the-middle-band)).
- `contentCredentials`: `certificate`, `privateKey`. See [Content credentials](#content-credentials). Signing is off by default.
- `storage`: `store`, `runs`, `stores`, `repositories`, `fetch`, `cache.maxBytes` (least recently used unpinned objects go first) and `lfs.access` (`read`) ([storage.md](storage.md)). Default: no store; every repository not public.
- `confirmedBy.<path>`: who confirmed a written field: `method`, `at`, `client`; `approver`, `url` for `github`.

### Run archive

Set `storage.runs` to `{ "use": "archive" }` to select a `file` or `s3` entry named `archive` in `storage.stores`. Settings refuse a root equal to, inside or containing the library store root, even under a different name. Omitting the selector leaves [run archiving](storage.md#run-archives) disabled.

With `storage.runs.archive` omitted or set to `explicit`, only `runs push` uploads a run. To enable `automatic`, use `assetgrove settings change --runs-archive automatic`. A person must confirm sharing prompts, journal entries and unpicked media with the selected store. A separate receipt beside the settings file (`<settings file>.runs-archive`) binds confirmation to that file and destination. Copying settings alone cannot enable uploads. Switching to `explicit` removes the receipt. A read-only store refuses automatic archiving.

The upload mode sets no retention period. A read-only archive supports [remote listing and removal reports](storage.md#removing-archived-runs). Applying a report requires a writable archive and separate human confirmation.

### Repositories for pruning

[Storage prune](storage.md#pruning-the-media-store) treats every `storage.repositories` entry as a repository sharing `storage.store`. Supply a complete local clone for each, regardless of visibility. Each mapped address must be a fetch remote with a local remote-tracking branch. A push URL alone does not count. A store with `access` set to `read` can report candidates but cannot apply the report.

## Content credentials

To sign [C2PA manifests](disclosure.md#content-credentials) at hand-off and for Ogg renditions, set both fields in `contentCredentials`.

- `certificate`: a PEM chain, signer first.
- `privateKey`: a PEM PKCS#8 key, ECDSA P-256 or P-384, Ed25519 or RSA.

Both are absolute paths outside every project. Omit `contentCredentials` to keep the marks and provenance without adding signatures. Assetgrove ignores any development certificate in the state directory.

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

The key is read from `keyEnv`, else the adapter's default variable, and passed to the SDK with the `baseURL`, so `*_BASE_URL` variables never apply. With `keyAttached: true` (gateway, `openrouter`, `openai`, `tripo`, `stability`; no `keyEnv`) no key is read or sent; the platform attaches it ([cloud-sessions.md](cloud-sessions.md)).

| Adapter             | Key variable         | `baseURL`                                       | Cost                                                                  |
| ------------------- | -------------------- | ----------------------------------------------- | --------------------------------------------------------------------- |
| `vercel-ai-gateway` | `VERCEL_AI_GATEWAY_API_KEY` | optional relay; default `https://ai-gateway.vercel.sh/v4/ai` | reported by the gateway                                    |
| `openrouter`        | `OPENROUTER_API_KEY` | refused (openrouter.ai)                         | reported ([openrouter.md](openrouter.md))                             |
| `cloudflare` | `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` | refused (api.cloudflare.com) | reported or [catalog prices](cloudflare.md#spend) |
| `anthropic`         | `ANTHROPIC_API_KEY`  | refused (api.anthropic.com)                     | the route estimate                                                    |
| `openai`            | `OPENAI_API_KEY`     | refused (api.openai.com)                        | the route estimate                                                    |
| `tripo`             | `TRIPO_API_KEY`      | refused (openapi.tripo3d.ai)                        | credits × `usdPerCredit`; without it, the route estimate              |
| `stability`         | `STABILITY_API_KEY`  | refused (api.stability.ai)                      | 8 credits a generation × `usdPerCredit` (default $0.01)               |
| `elevenlabs`        | `ELEVENLABS_API_KEY` | refused (api.elevenlabs.io)                     | $0.12 a minute of requested duration (30 s when none)                 |
| `openai-compatible` | `keyEnv`, if the server takes a key | required                         | the route estimate; free with `free` on a loopback `baseURL`          |
| `scripted`          | none                 | refused                                         | the test stand-in; free unless its script sets `paid: true`           |

### Audio routes

The `audio` role (capability `audio`) serves audio calls ([extensions.md](extensions.md#audio-calls)). With two audio adapters, set `roles.audio`.

| Model                     | Route                                                                      | Default of   | Price                       |
| ------------------------- | -------------------------------------------------------------------------- | ------------ | --------------------------- |
| `stable-audio-2.5`        | Synchronous, 1 to 190 s, with a seed.                                      | `stability`  | 8 credits a generation      |
| `stable-audio-3.0`        | A job journaled at submit, up to 380 s, kept 24 h. A resumed run collects the same job. | none: route provider `stability` to this model; it keeps its terms and estimate | 8 credits a generation |
| `eleven_text_to_sound_v3` | Synchronous, 0.5 to 30 s, no seed.                                         | `elevenlabs` | $0.12 a minute requested    |

- **ElevenLabs.** Install its optional peer SDK, `@elevenlabs/elevenlabs-js`. Its tier is read at `doctor`, plan and each call: a free tier is refused, as is a sample rate it lacks. `providerOptions.elevenlabs.sampleRate` takes 8000, 16000, 22050, 24000, 32000, 44100 or 48000 (default 44100); 44100 and 48000 need Pro or above. A refusal at plan exits 2 `route_unavailable`. Each call records the tier as its grant's `plan` (`exclusive: false`).
- **Format.** A route returns WAV, or MP3 ([OpenRouter](openrouter.md#music), [Cloudflare](cloudflare.md#routes)); anything else is refused at intake.
- **Training opt-out.** No vendor's opt-out can be read through its API. Declare it on the route or role: `"trainingOptOut": { "optedOut": true, "since": "2026-11-20" }`. Each call records it as declared by the developer.
- **Refused routes** exit 2 `route_unavailable`, naming the reason:
  - a CC BY-NC model (an `NC` licence, MusicGen, AudioGen);
  - open-weight Stable Audio on any adapter but `stability`;
  - `elevenlabs/*` through the AI Gateway;
  - Eleven Music (`music_…`, `eleven_music…`);
  - Suno and Udio (no public API).

### Codex Sound

Install the Codex CLI on PATH, sign in with `codex login` using your paid ChatGPT account and enable the Sound plugin (`audiogen`). Use it to prepare assets ahead of time, never from a running game. OpenAI’s plan limits apply.

Merge this into your developer settings. Keep your existing decisions route for [prompt policy](prompt-policy.md). Sound needs no API key. A separate paid policy route still costs money. For a keyless setup use a free loopback decisions server with a measured cut.

```json
{
  "providers": { "studio": { "adapter": "codex-sound" } },
  "roles": { "audio": { "provider": "studio", "model": "sound" } }
}
```

For [speech](audio.md#cast-with-codex-sound), use the same provider and model under `routes.speech` with its own output grant.

Before picking, add `roles.audio.outputGrant` according to your plan’s terms ([route entry](#a-route-entry)). For an existing take, [declare the grant on its staged run](#declaring-a-grant-after-staging). The route serves `sfx` (`maxDurationS`), `ambience` (`loopS`) and `music` (`durationS` or the loop’s musical length). Use tenths of a second up to 180 seconds. The usual kind limits still apply. A spec can set `audioGuidance` from 0 to 5 to control how closely Sound follows directions. Omit it for Sound’s default. A spec can add `"seed":42` and `"timedSections":[{"start":0.2,"end":1,"description":"bell"}]`. No audio inputs, singing or named-artist imitation.

Run the same stage command after an interrupted download. Recovery needs the original machine’s state and an unexpired link. An unknown submission stops. Check your account before starting another round. Sound adds SynthID and handoff writes Assetgrove’s AI mark.

### Billing

Every adapter's billing declares:

- **`settle`**: `reported` takes the cost the provider reports (none reported: what was reserved, `costSource: "estimate"`); `declared` takes what was reserved.
- **`reconcile`**: `lookup` (the adapter provides `callCost` by request ID) or `unavailable`. See [Reconcile](#reconcile).

Among core adapters, `settle` is `reported` for the gateway, OpenRouter, Cloudflare, Tripo, Stability and scripted, else `declared`. `reconcile` is `lookup` for the gateway, OpenRouter and Tripo. `settings check` reports both per provider.

**Core decides what is paid.** Codex Sound is covered by the ChatGPT plan. Other providers are paid unless the entry says `free` and its `baseURL` is loopback. An adapter cannot declare itself free, except scripted, whose script's `paid` decides.

**The route's estimate is the ceiling.** Each call reserves its route's `estimatedCostUsd` first. An adapter's `estimate(request)` may lower the reservation. An estimate above the ceiling refuses the call (exit 3 `cap_refused`), naming the route and `routes.<operation>.estimatedCostUsd`.

**A settle above the ceiling counts.** A call that costs more than its route's estimate settles at its cost. It counts against the run, work-item and daily caps, shows as an overrun in the result, and holds (`cap-broken`) only past a cap you confirmed, also at reconcile. A failed call keeps its reservation, unless its provider looks up a cost of zero.

### Default route prices

`init` and `settings show` list each default route's price (`prices`) with no settings file or key: [prices.md](prices.md).

## Roles and routes

| Role                          | Operations                                                                                                                                                                                                                                                                                                                 | Capability          |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `image`                       | `still`, `sheet`                                                                                                                                                                                                                                                                                                           | image               |
| `edit`                        | `edit`, `lookdev`, `turnaround`, `fix`                                                                                                                                                                                                                                                                                     | edit                |
| `vision`                      | `vision`, `lookdev-locate`, `lookdev-groom`, `lookdev-markings`, `identity-cast`, `identity-check`, `material-qa`                                                                                                                                                                                                          | vision              |
| `decisions`                   | `identity`, `flicker`, `holes`, `fix-scale`, `prompt-policy`, `brief-policy`, `reference-view`, `model3d-facing`, `lookdev-marking`, `bible-staleness`, `motion-template`, `cutout`, `landmark`, `handedness`, `sheet-blob`, `style-verdict`, `brief-clamp`, `ui-asset`, `map-flicker`, `clip-map`, `turnaround-subject` | decide              |
| `planning`                    | `compiler`                                                                                                                                                                                                                                                                                                                 | vision              |
| `model3d`, `rig3d`, `clips3d` | the operation of the same name                                                                                                                                                                                                                                                                                             | model, rig, animate |
| `audio`                       | `audio`                                                                                                                                                                                                                                                                                                                    | audio               |
| `video`                       | `video` ([sheet-import.md](sheet-import.md#the-video-route))                                                                                                                                                                                                                                                               | video               |

An operation's route is `routes.<operation>`, else `roles.<role>`, else the default route of the one configured provider that has one:

- `vercel-ai-gateway`: every 2D operation, and `video` (a queued job a resumed run collects).
- `openai`: the `image`, `edit`, `vision`, `decisions` and `planning` roles.
- `openrouter`: those, and `audio`.
- [`cloudflare`](cloudflare.md): the OpenRouter roles plus `video`.
- `anthropic`: the `vision`, `decisions` and `planning` roles.
- `tripo`: `model3d`, `rig3d`, `clips3d`.
- `stability`, `elevenlabs`: `audio`.
- `openai-compatible`: none.
- `scripted`: all roles, only where no other configured provider has a default.

The models are in [models.md](models.md#default-routes).

Two or more configured providers with a default for one operation, and neither field set: reading that route exits 2 `settings_invalid`, naming the providers and field. `init --providers` returns the entries (`suggestedRoles`, `suggestedRoutes`): Anthropic before the gateway needs `roles.vision`, `roles.decisions` and `roles.planning`; the gateway beside Tripo, nothing. A route whose provider lacks the role's capability exits 2 `route_unavailable` before any reservation.

When `roles.vision` selects the provider’s default vision model, `compare` uses that model and its vision price unless you set `routes.compare`. Where the comparison default differs, `init` suggests that separate route to keep the comparison on Opus.

**Kind operations.** A kind declares its operations with their roles ([extensions.md](extensions.md#operations-and-roles)). A pack's operation, such as `"pixel:still": "image"`, routes by `routes["pixel:still"]`, else its role. Else it takes the default of its role's core operation: `still` for `image`, `identity` for `decisions`, `compiler` for `planning`. A `routes` entry for an operation a loaded pack does not declare exits 2 `settings_invalid`.

### A route entry

- `provider`, `model`: required.
- `estimatedCostUsd`: the most one call can cost, reserved before each call.
- `outputGrant`: `license`, `plan`, `commercial` and `relabel` (required), `attribution`, `exclusive` ([Provider output grants](decisions/licences.md#provider-output-grants)). Every call needs one, vision calls included. Without one, output stages but `pick` and `write-families` exit 7 `license_refused`.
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

### Declaring a grant after staging

If `pick` reports a missing grant, check the provider terms and plan that applied when you made the take. Set `outputGrant` for that provider and model in the settings field it names. A route overrides its role.

Copy the exact route from the refusal and supply your name. For example, for a provider named `studio`, run

```sh
assetgrove runs declare-grant ./runs/r-0123456789abcdef --route studio:audio:sound --by "A. Example"
```

Repeat for any other missing routes, then retry the same `pick`. This records your name and the time on each matching grantless call in the local run’s candidates. It cannot replace a grant. No provider is called and the media stays unchanged.

### Route options

- `size`: the image size asked for (`still`, `sheet`, `lookdev`, `turnaround`). `<width>x<height>`, e.g. `"1536x1024"`. Core defaults are 1536x1024 for `sheet`, no size for `edit` and 1024x1024 for stills and lookdev. [Turnaround](turnaround.md#proportions-and-the-sheets-layout) uses 2K on tiered models unless the turnaround route sets a tier through `size` or, when absent, `providerOptions`. Bounds still choose the ratio.
- `supportsSeed`: whether a seed is sent and recorded. `true` or `false`. Core default: `true` on the Stable Audio models.
- `forward`: the axis the `model3d` route's models face. Assetgrove turns each to the profile's `model3d.forward`. `"+x"`, `"-x"`, `"+z"` or `"-z"`; unset means `"+z"`. Core default: `"+x"` (Tripo).
- `library`: the `clips3d` route's animation library, by gait then family. `{ "<gait>": { "<family>": { "clip": "…", "loop": true } } }`. Core default: Tripo's presets.
- `styleReferences`: style reference images per call ([style-references.md](style-references.md)). Integer 0 to 16. Core default: 4 on `still` and `sheet`, else 0.
- `rigTypes`: the `rig3d` route's rig type per gait; an unlisted gait uses its own name. `{ "<gait>": "<rig type>" }`. Core default: `biped`, `quadruped`.
- `nativeAlpha`: request a transparent background for cut-out stills, pieces, image sheets and turnarounds. Defaults to `true` on Vercel Nano Banana 3 and OpenAI Sunburst and Flare ([routes](models.md#transparent-backgrounds)). The returned pixels decide whether background removal is needed.

## Caps and ledger

Every paid call is recorded in `<stateDir>/spend.jsonl`. A call that would pass a cap is refused first.

For [puppets](puppet.md), the starting forecast excludes the optional review repaint shown separately by `--dry-run`. After the first fit, settled costs and outstanding reservations count against the limits. The whole repaint must fit under the run cap and all applicable ledger limits together. For a cast, the comparison also leaves room for unfinished figures. The comparison writes nothing. Each call reserves separately, so another run can still take the remaining money. If either check fails, the original stays available. Paid calls still count and a resume reuses their answers.

| Cap                | Bounds                                                                                         | Default |
| ------------------ | ---------------------------------------------------------------------------------------------- | ------- |
| `caps.runUsd`      | One run.                                                                                       | $5      |
| `caps.dailyUsd`    | Everything recorded in the last 24 hours.                                                      | $10     |
| `caps.workItemUsd` | One work item, named by `--work-item` or `ASSETGROVE_WORK_ITEM`. Without one, only the daily cap applies. | $5      |

A run's cap is the lowest of `caps.runUsd`, `--cap`, a run options file's `capUsd` ([generation-knobs.md](generation-knobs.md)) and a command's own lower default (`look-dev`, `fix-frame`). The run reports it as `capUsd` with `capSource` (`settings`, `flag`, `runOptions` or `command`). A target profile's `spend` limits only lower caps ([target-profile.md](target-profile.md#spend)). Only a person raises a cap.

Spend refusals exit 3:

- `cap_refused`: a cap would be passed; `--cap` above `caps.runUsd`; a provider's HTTP 402, or HTTP 429 `insufficient_quota`.
- `provider_limit_undeclared`: a paid call to a provider with no `limit`.
- `provider_limit_mismatch`: a limit the provider's reading contradicts (`spend check`).
- `spend_hold`: a spend hold is not acknowledged.

`assetgrove spend status` shows the ledger, caps, holds and (`--profile`) project total. `assetgrove spend check` reports each provider's limit and reading. A balance (the gateway's; Tripo's and Stability's credits × `usdPerCredit`) verifies a `prepaid` limit with `usd`; OpenRouter's key limit, a `key-budget`. Other limits are declared only.

### Reconcile

When a paid run ends, it compares the ledger with the provider's per-call costs. It writes one `reconcile` entry per paid provider to `run.json`, with `status` `unavailable`, `reconciled`, `held`, `pending` or `failed`.

The gateway and OpenRouter look up each generation's cost, Tripo each task's `credits_consumed` × `usdPerCredit`. Without `usdPerCredit`, Tripo settles at the route's list estimate, marked `estimated` with its `credits`. `settings change` `rates` (`--rate provider=<id>,usdPerCredit=<usd>`) writes it.

Reconcile compares only the calls the run journaled, each by its request ID, never an account balance. Another run on the same key cannot raise a hold. A call that can never be looked up is counted in `unmatched`, on neither side. A call settled at its estimate is settled to the looked-up cost and left out of the comparison.

A gap above max(`marginUsd`, `marginPct`% of the ledger spend) appends a hold to `<stateDir>/holds.jsonl`. Every later paid run then exits 3 `spend_hold` until a person lists the hold's `id` in `spend.acknowledgedHolds` (`settings change --acknowledge-holds <id>`). A run whose journal holds a submitted job first collects it, which spends nothing new.

A lookup the provider cannot answer yet waits in `<stateDir>/reconcile.jsonl`. The next paid run retries it at its start; `spend reconcile`, on demand. After `pendingMaxAgeHours` it resolves as `failed`; `spend status` lists it under `expiredLookups`.

## Tracked keys

A tracked file that holds a live key exits 2 `key_tracked`, naming the file and variable. The guard runs at MCP server start, at each paid command's start and on the `pick` and `write-families` target. It reads staged and working-tree content, skipping Git LFS pointers and files over 4 MB. The variables are the default key variable of every adapter, built in or from a loaded pack, every provider's `keyEnv`, `CLOUDFLARE_ACCOUNT_ID` or Cloudflare’s `accountIdEnv`, `ASSETGROVE_GITHUB_TOKEN` and each store's secrets. It counts:

- **The exact value** this process holds for a variable, when 16 characters or more. Never acknowledged.
- **A key-shaped literal assigned by name**: `NAME=value`, `export NAME=value`, a JSON `"NAME": "value"`, or a YAML `NAME: value` in a `.yml` or `.yaml` file. The value has 16 or more characters, no whitespace or brackets, and is not an expression (`process.env…`, `${…}`, a leading `$`). Placeholders do not count: a whole word such as `your`, `example`, `placeholder` or `xxxx`, one repeated character, or a trailing `...`.

A by-name hit names the content's Git blob id. A person who has checked it is not a live key lists that id in `keyGuard.acknowledgedBlobs` (`settings change --acknowledge-blobs <id>`). Edited content gets a new blob id, so a match refuses again.

## Pack settings

A pack's settings live in `extensionSettings.<package>`, keyed by the package name in `extensions`:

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

`assetgrove settings change` (MCP `settings_change`) alone writes the file: the caps, each provider's `limit`, `environment.allow`, `audio.ffmpeg`, `spend.acknowledgedHolds`, `keyGuard.acknowledgedBlobs` and new `extensions` and named stores (`--limit`, `--extension`, `--store <name>=<json>` repeat; `--use-store <name>` sets `storage.store`; MCP `stores`, `useStore`). A person confirms each change once: an MCP form writes their submission; else exit 8 `confirmation_required`, then `assetgrove confirm <id>`. Headless settings exit 8, writing nothing.

The confirmation names each provider's limit kind and amount, and each store's name, address (no password), access, auth kind and variable names, shown without a field to edit. Only a person adds or changes a store: an agent's change exits 8, and delegation never answers it. Each store is written whole under `storage.stores.<name>`, its choice under `storage.store`; its id hashes every value. All or none is written: only those fields, their `confirmedBy.<field path>`, and a missing file or core-adapter entry. A package must resolve from the project with an `api` core accepts, else exit 2 unasked; each shows its version, listed ones `unchanged`.

## Delegation

`delegation` (`{ by, scopes, note? }`) lets the agent's own call answer a confirmation that would otherwise ask a person. Only a person editing the file sets it. `init`, `doctor` and `settings show` show it.

A delegated confirmation records method `delegated`, `delegatedBy`, `scope`, `client` (the MCP client's name, or `cli`) and `selfReported: true`.

- `pick`: `pick` and `pick_batch`, including a turnaround pick. The agent must name the candidate, else exit 2 `invalid_input`. Risk: nobody looks at the chosen candidate.
- `spend`: spend confirmations. Risk: paid runs start without a person. Every cap and limit still applies.
- `command`: one gated command's exact hash, for that run only. No approval record is written. Risk: an agent that can change a validator or script gets it run unseen.

Delegation never answers [`storage share`](storage.md#review-links), `approve`, `library adopt`, `card accept`, `write_families`, a borderline prompt-policy clearance, `storage prune --apply`, `runs remove --apply` or `settings change`.

A confirmation is answered by, in order: headless settings, a stored or prior confirmation, the delegation, a form, a prompt, [GitHub approval](github-approval.md) or exit 8. A command: `commands.approved`, a stored approval (attended), the delegation (also headless), a prompt, then GitHub approval or exit 8. Every delegated command leaves a record at `<stateDir>/delegated/<time>-<hash>-<random>.json`, which approves nothing later.

With `spend` delegated, the spend tools are not marked `anthropic/requiresUserInteraction`; with `pick`, `pick` and `pick_batch` are not. `approve`, `library adopt` and `card accept` stay marked.

## Environment

Only `ASSETGROVE_WORK_ITEM` steers spend; adapters read only key variables.

These variables can redirect a key or store data, or unwrap its TLS; a set one exits 2 `settings_invalid` unless `environment.allow` allows its value:

- While a provider key is set (never with `keyAttached`) or the store is remote: `NODE_EXTRA_CA_CERTS`, `NODE_USE_SYSTEM_CA`, `NODE_TLS_REJECT_UNAUTHORIZED`, `NODE_USE_ENV_PROXY`, `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`.
- With that key: `ANTHROPIC_BASE_URL` for `anthropic`, `OPENAI_BASE_URL` for `openai`.
- With a cloud store, SDK credentials, config files and endpoint overrides for its scheme. A [profile or identity](keys.md#bucket-sign-in) admits its credential sources automatically. `settings check` lists their variable names and file locations. If S3 identity and profile stores coexist, unset `AWS_PROFILE` and name a separate profile variable. Endpoint overrides still require confirmation.

Allow only what a proxy or CA needs: whoever runs it can read the key. The refusal's `error.fix` opens one form showing each value the server sees.

An entry binds a value, never a name: `value` (a URL with scheme and host, minus credentials and query; a loopback proxy drops its port and needs `NODE_EXTRA_CA_CERTS` allowed), plus `sha256` for a file, or `sha256` alone for a secret. Another value is refused.

Limits: locally, the pinned certificate cannot stop an intercepting proxy whose CA key the agent can read (mitmproxy as the same user). Node may read the certificate before the check: a window to swap a writable file.

The server starts anyway; the check precedes each command that can send a key: paid commands, `spend check`, `spend reconcile`. A `--dry-run` gets a notice, unless it reads an account or remote store. Unrefused proxies carry Assetgrove's requests. `settings check` lists refused variables, reading no provider. A validator or material command runs without key variables, its output redacted.
