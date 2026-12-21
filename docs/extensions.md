# Extensions

A pack (extension) adds asset kinds, engine presets and provider adapters. Core registers its own through the same contract (`src/extensions/core.ts`):

| What     | Core's                                                                                                          |
| -------- | --------------------------------------------------------------------------------------------------------------- |
| Kinds    | `still`, `sprite-strip`, `character-3d`, `prop-3d`, `sfx`, `ambience`, `music`                                  |
| Presets  | `manifest`, `atlas-json`, `aseprite-json`, `atlas-pack`, `unity`, `tiled`                                       |
| Adapters | `vercel-ai-gateway`, `anthropic`, `openai`, `openai-compatible`, `tripo`, `stability`, `elevenlabs`, `scripted` |

The packs in this repository, each under `packages/` with its own skill:

| Pack                                                                       | Name     | What it adds                                                                                                                                            |
| -------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@clockgrove/assetgrove-search`](../packages/assetgrove-search/README.md) | `search` | The [search slot](#the-search-slot), an adapter over GroveIndex, and its model setup.                                                                   |
| [`@clockgrove/assetgrove-godot`](../packages/assetgrove-godot/README.md)   | `godot`  | The `godot:sprite-frames`, `godot:tile-set`, `godot:gltf` and `godot:audio` presets, built by the `godot:engine` [tool](#tools) (Godot 4.7.2 headless). |
| [`@clockgrove/assetgrove-icons`](../packages/assetgrove-icons/README.md)   | `icons`  | The `icons:family` kind: one icon per asset at one size.                                                                                                |
| [`@clockgrove/assetgrove-tiles`](../packages/assetgrove-tiles/README.md)   | `tiles`  | Tile sheets: the `tiles:terrain` and `tiles:objects` kinds generate them, `tiles:sheet` imports one.                                                    |

## Contract

The contract is api 3. `@clockgrove/assetgrove/extension` exports `EXTENSION_API` (3), `EXTENSION_APIS` (every api this core loads), zod's `z`, and every type a pack needs (`src/extension/api.ts`). A pack imports nothing of core by path.

| Type               | Shape                                                                                                                                                                                                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Extension`        | `{ api: 3, name, kinds?, presets?, adapters?, search?, settingsSchema?, tools?, setup?, downloadOrigins?, unsupported? }`                                                                                                                                                   |
| `ExtensionContext` | `{ api: 3, z, raster, qa, prompt, audio, http, run, log, settings }` ([below](#the-context))                                                                                                                                                                                |
| `AssetKind`        | `kind`, `planCandidate(spec, profile, routes)`, `generate(ctx)`, and optional `checks`, `stability`, `operations`, `specSchema`, `profileSchema`, `frames`, `media` and import hooks                                                                                        |
| `EnginePreset`     | `name`, `optionsSchema`, async `write(ctx, options, read)`, `check(ctx, options, files, read)`, and optional `scope`, `supports`, `warnings`, `seal`, `usage` and `doctor` ([engine presets](#engine-presets))                                                              |
| `ProviderAdapter`  | `id`, `capabilities`, `fixedHosts`, `endpointFromSettings`, `create(c)`, and optional `defaultKeyEnv`, `account`, `defaultRoutes`, `parameters`, `audioParameters`, `modelRoutes`, `providerSettingsSchema`, `routeOptionsSchema`. `c.fetch` is the [guarded fetch](#http). |

A pack's package.json declares the api it speaks and the core releases it was built for:

```json
{
  "assetgrove": { "api": 3, "entry": "./dist/index.js" },
  "peerDependencies": { "@clockgrove/assetgrove": "^<core version>" }
}
```

The entry's default export is an `Extension`, or a function `(context) => Extension | Promise<Extension>`.

An extension name matches `^[a-z][a-z0-9-]*$` and is not `core`. Each kind, preset, adapter and tool id is `<name>:<id>`.

An adapter's provider declares its billing: `settle` (`reported` or `declared`) and `reconcile` (`lookup` with `callCost`, or `unavailable`). Its optional `estimate(request, kind)` can only lower a call's reservation. Core decides whether a call is paid ([settings.md](settings.md#billing)).

## The context

| Field      | What                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `z`        | The zod core validates with.                                                                                                                                              |
| `raster`   | Raster functions over an RGBA `Raster`: decode, encode, crop, scale, flip, palette, style and grid helpers (`src/extension/helpers.ts`).                                  |
| `qa`       | Core's deterministic checks: `deterministicChecks`, `isCutOut`, `combine`, `concurrentCalls`, `loopSeam`.                                                                 |
| `prompt`   | The bible-to-prompt compiler: `still`, `frame`, `styleNotes`, `subjectOf`, `withNote`.                                                                                    |
| `audio`    | `wavLoop(bytes)`: a WAV's first `smpl` loop in sample frames, `end` exclusive. `oggRendition(master, { quality? })`: the Ogg Vorbis rendition with its AI mark, unsigned. |
| `http`     | `http(adapter, { baseURL? })`: the [guarded fetch](#http) for one provider instance.                                                                                      |
| `run`      | `run.current()`: the paid run a call is made in (`{ cleared, id?, dir? }`), or undefined.                                                                                 |
| `log`      | `log(message)`: one line to stderr, prefixed with the pack's package name.                                                                                                |
| `settings` | The pack's [settings](#pack-and-adapter-settings), defaults filled; `{}` without a schema. Reading it inside the entry's factory throws.                                  |

## http

`c.fetch` in an adapter's `create(c)`, and `context.http(adapter, c)`, refuse any host outside the adapter's `fixedHosts` and, when `endpointFromSettings`, the host of the entry's `baseURL`. They follow redirects, checking each hop's host first. Credentials are dropped when a hop changes origin. A refused request exits 4 `provider_error` (`host_refused`).

It guards provider-steered URLs, not pack code. A pack's SDK must take the injected `fetch` (`new SomeSdk({ fetch: c.fetch })`). An SDK that cannot is a recorded exception in [decisions.md](decisions.md#a-packs-network-goes-through-the-injected-fetch).

## Pack and adapter settings

A pack declares its settings with `settingsSchema`, a zod schema. Its block lives in the developer settings at `extensionSettings.<package>` ([settings.md](settings.md#pack-settings)). Core parses the block (`{}` when absent) and hands the result to the pack as `context.settings` once the entry has returned.

```ts
export default (context: ExtensionContext): Extension => ({
  api: 3,
  name: "tiles",
  settingsSchema: context.z.strictObject({
    binary: context.z.string().default("/opt/tiles/bin/tiler"),
    size: context.z.number().int().positive().default(64),
  }),
  kinds: [tileKind(() => context.settings!)],
});
```

An adapter may declare two more schemas:

- `providerSettingsSchema` validates its `providers.<id>` fields beyond core's (`adapter`, `keyEnv`, `baseURL`, `free`, `usdPerCredit`, `limit`). The result reaches `create(c)` as `c.adapterSettings`. Without a schema, an extra field is refused.
- `routeOptionsSchema`, `{ [operation]: schema }`, validates the `providerOptions` a `routes.<operation>` or `roles.<role>` entry sends for that operation.

A block that fails its schema exits 2 `settings_invalid`, naming the pack or route and each field. So does a block for a pack with no schema, or for a package the `extensions` list does not name. A schema that is not zod exits 2 `extension_refused`. A target profile, style bible or spec holding `extensionSettings` or `providers` is refused.

## QA checks

A kind declares every check its reasons name: `checks: [{ name, mode, version?, source?, operation?, run? }]`. Core runs each `run(input, call)` on each candidate after `generate`. `input` is `{ spec, profile, bible, output }`, plus `audio` for an audio kind ([Media](#media)). It returns reasons.

- `mode: "exact"` is deterministic and free, and filters. Its `Caller` refuses every call.
- `mode: "model"` may call a model; list those calls in `planCandidate`. It filters only with a qualifying stability entry for its name, `version` (default `"1"`) and the model its `operation`'s route resolves to.
- Without `run`, a declaration covers reasons `generate` returns. A `name` ending in `*` declares a family (`clip-*`). `source` (`deterministic`, `vision` or `decision`) narrows it.
- A name that overlaps one of core's checks is refused at load.

`request-change` runs the kind's exact and model checks on an edited still before staging it.

A kind ships `stability: [entries]` for its model checks: the fields of `src/qa/stability.json` entries plus `measuredBy` and `labelledSetSha256`. An entry must name a `model` check of the kind. A malformed entry or declaration exits 2 `extension_refused`.

```ts
const kind: AssetKind = {
  kind: "pixel:tile",
  // planCandidate, generate ...
  operations: { "pixel:look": "vision" },
  checks: [
    { name: "tile-size", mode: "exact", run: (input) => tileSizeReasons(input.output) },
    { name: "pixel-look", mode: "model", operation: "pixel:look", version: "1" },
  ],
  stability: [
    {
      checkId: "pixel-look",
      version: "1",
      model: "example/vision-model",
      cases: 40,
      passCases: 20,
      failCases: 20,
      falsePasses: 0,
      falseFails: 1,
      repeats: 3,
      agreement: 1,
      measuredAt: "2026-11-01T00:00:00Z",
      measuredBy: "scripts/measure-pixel-look.ts",
      labelledSetSha256: "<sha256 of the labelled set>",
    },
  ],
};
```

A reason naming a check neither its kind nor core declares is advisory and never filters. `stage` shows it as "(undeclared check)".

## Operations and roles

A kind declares the operations it calls: `operations: { "<pack>:<op>": "<role>" }`. The roles are core's: `image`, `edit`, `vision`, `decisions`, `planning`, `model3d`, `rig3d`, `clips3d`, `embeddings`, `audio`, `video` ([settings.md](settings.md#roles-and-routes)).

Core resolves a pack operation like its own: `routes.<op>`, then `roles.<role>`, then the default route of the role's core operation (`still` for `image`). The kind reads `routes["pixel:still"]` in `planCandidate` and calls `call.image("pixel:still", ...)`. Core's own operations need no declaration.

| Refused                                                            | Exit                   |
| ------------------------------------------------------------------ | ---------------------- |
| An operation not named `<pack>:<op>`, or with an unknown role      | 2 `extension_refused`  |
| One operation declared with two roles                              | 2 `extension_conflict` |
| A settings `routes` entry for a loaded pack's undeclared operation | 2 `settings_invalid`   |
| A planned call on an undeclared `<pack>:<op>`                      | 2 `invalid_input`      |
| A call on an operation with no route                               | 2 `route_unavailable`  |

## Typed call parameters

An image call may pass `call.image(op, prompt, references, seed, { parameters })`:

| Parameter | Shape                                                                                                           |
| --------- | --------------------------------------------------------------------------------------------------------------- |
| `size`    | `{ width, height }`: the output size in whole pixels.                                                           |
| `tiling`  | `{ x, y }`: whether the output tiles seamlessly across each edge.                                               |
| `palette` | `{ path, dir }`: a palette file, `/`-separated, relative to `dir` (the spec's, bible's or profile's directory). |

A malformed parameter exits 2 `invalid_input`, and a palette outside the project is refused ([target-profile.md](target-profile.md#target-profile)). The parameters enter the journal key and provenance (`callParameters`), the palette by path and sha256. List them on `PlannedCall.parameters` too, so they enter the request digest.

The provider receives them as `ImageRequest.output`. An adapter lists the ones it maps in `parameters`. A call passing one its adapter does not list exits 2 `route_unavailable` before any spend. Only the scripted adapter lists them among core's.

## Audio calls

An audio call is `call.audio(op, prompt, { parameters })` on an operation of role `audio`. `parameters` is a closed `AudioParameters` set:

| Parameter         | Shape                                                              |
| ----------------- | ------------------------------------------------------------------ |
| `durationS`       | The requested duration in seconds, above 0.                        |
| `seed`            | A whole number at or above 0, sent only when the route has a seed. |
| `promptInfluence` | How closely the output follows the prompt, from 0 to 1.            |

Any other key exits 2 `invalid_input`. An adapter lists the parameters it maps in `audioParameters`; passing one it does not list exits 2 `route_unavailable`. The result's `audio` must be a WAV or MP3, else the call fails at intake (`provider_error`) once settled. An adapter whose account plan limits its routes implements `checkAccount(route?)`, called at plan and by `doctor`; a reading with `refused` exits 2 `route_unavailable`.

## Spec and profile schemas

A kind may declare zod schemas:

- `specSchema` validates every spec of the kind. An invalid spec exits 2 `invalid_input` at plan, before any spend.
- `profileSchema` validates the kind's `kinds.<kind>` block in the target profile, without its `values`. Without one, the block takes only `values`.

Neither may name a routing field: `endpoint`, `baseURL`, `url`, `model`, `provider`, `providerOptions`, `graph`, `command` or `extensionSettings`, in plural or any case, at any depth. Such a schema exits 2 `extension_refused`. Model, tier and price stay on the route in the developer settings.

## Media

A kind may declare `media: "image" | "model" | "audio"`; without it, it is an `image` kind. Only an `image` kind may declare `frames`.

| Feature          | `image`                            | `model`                                                      | `audio`                          |
| ---------------- | ---------------------------------- | ------------------------------------------------------------ | -------------------------------- |
| `plan` / `apply` | Planned, by its `frames`           | Exit 2 `invalid_input`                                       | Exit 2 `invalid_input`           |
| `vary`           | By its `frames`                    | Refused                                                      | Refused                          |
| Contact sheet    | The image, or its key frames       | Its turntable renders (`.png` artifacts other than `clip-*`) | Its waveform, a lane per channel |
| Check context    | `{ spec, profile, bible, output }` | The same                                                     | The same, plus `audio`           |

An `audio` kind's output is a WAV. Each check gets it decoded as `input.audio`, an `AudioContext`: `channels` (a `Float32Array` per channel, −1 to 1), `sampleRate`, `channelCount`, `layout` and `bitDepth`. A WAV that does not decode fails its candidate.

## Frames

A kind may declare `frames: "single" | "strip"`. Core's `still` is `single` and `sprite-strip` is `strip`. A kind with no `frames` has no frames.

A `strip` kind's output carries `output.fields.frames`, a `FrameLayout`: `{ count, width, height, order?, durationMs? }`, `count` frames side by side in one row. `sprite-strip` copies `durationMs` from the profile's `frames.durationMs`. Core checks the layout after `generate`: positive whole numbers, and an image of `count × width` by `height`. A failing candidate is not shown. Core records `frame` and `frameCount` in the candidate's provenance parameters.

| Feature                                               | A `strip` kind                                                                                 | Any other kind                                                     |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `plan` / `apply`                                      | `frames.count` edits of an approved `keyPose`; the spec needs `keyPose` and `animationFamily`. | `single`: one generated image (`still`). No `frames`: not planned. |
| `vary`                                                | Refused.                                                                                       | `single`: varied. No `frames`: refused.                            |
| Contact sheet                                         | A row of key frames, with the frames QA flagged.                                               | The whole image.                                                   |
| Thumbnails (`browse`, MCP resources), `library stale` | Key frames.                                                                                    | The whole image.                                                   |
| `atlas-json` and `aseprite-json` presets              | Written from the frames.                                                                       | Exit 2 `invalid_input`.                                            |

A preset reads the trait as `PresetContext.frames`.

## Imported media

A kind may take in a file made elsewhere, such as a bought tile sheet, with `importMedia({ spec, profile, bytes, mediaType, extension, tileKinds })`. `import --spec <spec.json>` calls it. `tileKinds()` returns the project's tile kinds ([label vocabulary](library.md#project-labels)).

It returns `{ output, parameters }`, with the file's bytes unaltered. Or it returns `{ read, reason }`: what the spec left out, for a person to confirm (exit 2 `invalid_input`, `fields.read`). Core refuses the import when an `exact` check fails, else stages candidate `c1` with its third-party origin.

Hooks let a kind propose what it reads, such as a tile sheet's cell labels, for a person to confirm. The first two serve an import, the last two a generated candidate:

| Hook                                           | Called by                                  | Returns                                                                              |
| ---------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------ |
| `planProposal(spec, profile, routes)`          | `import --spec --propose-labels`, at plan  | The proposal's planned calls, capped and confirmed like any paid call.               |
| `proposeImport(input, call)`                   | The same, once the file imports cleanly    | `{ read, reason }`; core hands `read` back (exit 0) and stages nothing.              |
| `proposeLabels(input, call)`                   | `stage`, once per candidate that passes QA | `{ labels, reason }`, written beside the candidate as `labels.json`. Plan its calls. |
| `confirmLabels({ fields, labels, tileKinds })` | `pick --labels <file>`                     | The output fields the labels become; throws `InputError` for labels it refuses.      |

A kind without the matching hook refuses `--propose-labels` or `--labels` (exit 2 `invalid_input`).

## Engine presets

A preset's async `write(ctx, options, read)` returns files, each `{ path, content, mark? }` relative to the target. Core writes them with the hand-off the person confirms. A path outside the target, in `.git`, in the settings or state, or named by the validator, exits 2 `invalid_input` and nothing is written. Core reads the files back through `check`, marks and signs any image, and lists them under `handoff` (`{ preset, files }`).

`read(path)` reads a target file as it is before the hand-off: its bytes, or `undefined`. The media this hand-off writes is in `PresetContext.mediaBytes`.

Optional members:

| Member                         | What                                                                                                                                                                                               |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mark` on a file               | `{ digitalSourceType, models }` for an image holding other hand-offs' pixels, such as a shared atlas page. It may not disclose less than this hand-off's own mark.                                 |
| `seal(files, options)`         | Called with the signed files; returns the same paths in order, so a file can record another's checksum.                                                                                            |
| `warnings(ctx, options, read)` | Advisory lines, listed under `handoff[i].warnings` and printed as `warning: <preset>: <line>`. A throw fails the hand-off.                                                                         |
| `usage(ctx, options, read)`    | Where the target's files refer to the asset a pick replaces, for the replacement preview. `ctx.cache` persists under `<stateDir>/cache/usage/`. A throw shows `usage unknown`.                     |
| `doctor(ctx, options, read)`   | Read-only hygiene findings `{ code, path, line?, problem, correction }` for `assetgrove doctor --profile <profile.json>`. A throw shows `doctor unknown`.                                          |
| `supports(kind)`               | Whether it hands off a `PresetKind` `{ kind, media, frames? }`. A profile `handoff` entry without `kinds` runs only for supported kinds ([target-profile.md](target-profile.md#hand-off-presets)). |
| `scope: "families"`            | Writes for every animation family of an asset handed off so far, from a `FamiliesContext` `{ profile, assetId, families }`. See below.                                                             |

A families preset's `families` are the library's cards `<assetId>-<family>` with a current version, sorted by name; this run's families replace their own. So `write-families` of `attack` keeps the `idle` and `walk` written earlier. A hand-off whose spec names no `animationFamily` exits 2.

The context types are in `src/handoff/presets/index.ts`.

Core's `atlas-json` and `aseprite-json` support strip kinds, `atlas-pack` and `tiled` image kinds, and `unity` image and model kinds. The test kit's `handoffPresets(profile, kind, extensions)` returns the presets a hand-off of a kind runs.

## Tools

A pack may run programs of its own, such as a headless engine. It declares each in `tools: [{ id: "<name>:<id>", setting }]`. `setting` names the top-level field of the pack's [settings](#pack-and-adapter-settings) holding the executable's absolute path. A preset runs a tool only through `ctx.run` (in `write` and `check`):

```ts
// Asset data goes in at a path no argument names, so one approval holds for every asset.
const built = await ctx.run!("godot:engine", {
  args: ["--headless", "--script", buildScript],
  files: { "input/sprite.json": JSON.stringify(ctx.context["output"]) },
});
// built: { exitCode, stdout, stderr, files: [{ path, content }], step }
return built.files.map((f) => ({ path: `resources/${f.path}`, content: f.content }));
```

- **Declared only.** Another pack's or an undeclared tool exits 2 `command_refused`. So does a settings path that is not an absolute path to a file, or a Windows `.cmd` or `.bat`.
- **Identified by bytes.** A run's identity hashes the executable, the argv, the tool id and every file the argv names. A file counts when named after an option's `=` or under a named directory. A link in a named directory exits 2 `command_refused`. Keep per-asset data out of named paths.
- **Approved first.** Nothing runs until the approval holds: an entry in `commands.approved`, a person's recorded approval (attended), or the settings' `delegation` with the `command` scope. Otherwise it exits 8 `confirmation_required` with `assetgrove confirm <hash>`. The approval lapses when any hashed byte changes ([settings.md](settings.md#pack-settings)).
- **Scratch only.** The tool runs in a new temp directory outside the game project, key-free and without a shell. Target data reaches it only through `files` or `stdin`. The result holds the files it left there, new or changed, its `exitCode`, and redacted `stdout` and `stderr`. A tool that cannot start or passes `timeoutMs` (default 10 minutes) exits 2 `invalid_input`. `ownConfig: true` gives it fresh per-user config, data and cache directories.
- **Written by core.** The preset returns the tool's output as its files, under the usual [path checks](#engine-presets). The result lists each run under `handoff[i].tools`. A run in `write` is also a step of the provenance record's `commands`.

An adapter gets the same runner as `c.run` for its own pack's tools ([local style route](local-style.md)). Absent in inspection and conformance, such an adapter refuses to generate. In conformance, a preset's `run` refuses every tool.

## Setup

`assetgrove extensions setup <name>` (MCP tool `extensions_setup`) runs a pack's `setup(ctx)`, spending nothing, writing only under the state directory; unknown names or no `setup` exit 2.

Its package.json sizes downloads (`assetgrove.downloads: [{path, bytes, platforms?}]`). Progress: stderr lines, or `{event, extension, file, downloaded, total}` with `--json`. Results add `setup: [{file, bytes, sha256, path, seconds}]` and `totalBytes`.

`SetupContext` is `{ stateDir, dir, search, download, log }`, `dir` = `<stateDir>/models`. Files come only through `download({ urls, version, sha256 | sha512, path })`:

- A file already there with that hash is kept.
- Bytes are hashed before the file moves into place; a mismatch deletes it and exits 4 (`hash_mismatch`), trying no other URL.
- A URL silent 60 seconds is given up; all failing exits 4 (`setup_failed`).

`doctor` checks each `downloadOrigins` origin (`https://host[:port]`) answers, unless `--offline`.

## Adding a pack

`assetgrove extensions add <name>` (MCP tool `extensions_add`) installs the newest `@clockgrove/assetgrove-<name>` core loads (lockfile's package manager), lists it in one settings change (`settings change` options), then runs setup. Under pnpm, each npm package name in the pack's `assetgrove.allowBuilds` goes as `--allow-build`; a malformed list rules that version out. Exits: unknown name 2, unaccepted change 8, `install_failed` 4.

## Test kit

`@clockgrove/assetgrove/testing` is what a pack's tests import (`src/testing/index.ts`):

- `ScriptedProvider`, `scriptedAdapter`, `sampleScript()`: the scripted provider, which never calls a model.
- `tempProject({ settings? })`: a temporary Git project with its own settings and state, with `cli`, `run` (a command with the pack registered), `mcp` and `mcpServer`. `close()` removes it.
- `cli(args, { env?, cwd?, process? })`: one CLI command line, in process unless `process: true`, another `cwd`, or a `--provider-script` with its own `env`.
- Samples: `sampleBible()`, `bibleMarkdown(view?)`, `sampleProfile()`, `samplePng()`, `sampleWav(options?)`, `asepriteFile(input)`, `extensionContext(name, write?, settings?)` (holding `settings` from the start), `RefusingCaller`.
- `assertConformance(entry, options)` (and `runConformance`, which returns the report): the conformance suite.

The suite loads the entry as core does and creates each adapter. It generates each kind on the scripted provider from `options.kinds[<kind>]` (`{ spec, bible?, profile?, output?, script? }`, required for every kind). An importing kind's `output` is imported instead. It runs every `exact` check twice and every `model` check once, writes each preset's sample and runs its `check`. `options.settings` is checked as core checks the pack's block. It fails a pack that reaches the global `fetch`, an exact check that calls, throws or answers differently, and a reason for an undeclared check.

```ts
import { assertConformance } from "@clockgrove/assetgrove/testing";
import entry from "../src/index.ts";

test("the pack conforms", () =>
  assertConformance(entry, {
    kinds: { "tiles:tile": { spec: { kind: "tiles:tile", assetId: "t1" } } },
  }));
```

A kind's `generate` may return `artifacts`. `stage` writes them to `<run>/c<n>-<kind-slug>/` (`ext:tile`: `c1-ext-tile/`). A name the path rules refuse is written under a safe name, recorded in the candidate's `artifactNames`.

## Loading

Only packages named in the developer settings' `extensions` array load:

```json
{ "extensions": ["assetgrove-ext-example"] }
```

Each loads once, when the CLI or MCP server starts; a dependency or shared file never loads one. Names resolve from `node_modules` in the working directory or a parent. Before importing, core checks it speaks `assetgrove.api` and the peer range admits its version, pre-releases included.

| Exit code | Code                    | When                                                                                                                                                                             |
| --------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2         | `extension_unavailable` | A listed package does not resolve, or an `<ext>:<name>` id in a spec, profile or provider entry names an extension that is not loaded.                                           |
| 2         | `extension_refused`     | Its package.json, api, peer range, entry or exported extension is invalid. The entry leaves the package or a Git work tree tracks it. Importing it or calling its factory fails. |
| 2         | `extension_conflict`    | Two extensions share a name, a package is listed twice, an extension is named `core`, or an id repeats.                                                                          |

Why settings alone load code: [decisions](decisions.md#extensions-load-only-from-developer-settings).

`assetgrove extensions [--json]` (MCP tool `extensions`) lists core, then each loaded extension: `{name, package, version, entry, kinds, presets, adapters}`, plus `tools`, `setup: true` and `downloads` when present. `assetgrove init` lists every loaded pack's adapters, accepts them in `--providers`, and includes their hosts and key variables in the key recipes.

Commands, transform operations, formats, spend, confirmation, licences, the prompt policy and provenance stay in core.

## The search slot

`search?: SearchSlot` is filled by `@clockgrove/assetgrove-search`, an adapter over the published search library [GroveIndex](https://github.com/clockgrove/groveindex), pinned at exactly 0.1.1 and needing Node 26 or later. A GroveIndex release reaches the pack only when Assetgrove raises that pin in a pull request. At most one loaded extension may fill it. Its `find`, `index` and `status` back core's `find`, `search index` and `search status`. While the slot is empty, `--help` and the MCP tool list leave those commands out, and a call exits 2 `extension_unavailable`. A factory throwing `extension_unavailable` is refused with that code. A pack loaded where it cannot run (search on an Intel Mac) sets `unsupported` to why; `doctor` reports it.

Each call gets a `SearchContext` (`src/extension/api.ts`). Its `library` lists and loads indexable files, reading Git LFS objects locally only, and tells a shared index whether it is fresh. A shared remote store keys its rows by the game id and the repository's root commits (`origin()`), and is refused without them. `outliers` only ranks; core judges which members are drawn in another style. `nearMatch` ranks picks for the plan step, each hit's `why` naming whether the words or which references ranked it; core makes that the step's `nearMatches`.

With `search.embedder: "route"`, the context's `embedder` carries the `embeddings` role's route. Its `embed(input)` exists only inside a confirmed paid run of `search index` or `find`, where each call is capped and recorded in the ledger. The optional `forecast(request, context)` counts what a request would embed; its `state` hash enters the request digest. An index built by another embedder exits 2 `embedder_changed`.
