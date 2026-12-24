# Design

This is Assetgrove's current design: each rule with the reason it holds now, grouped by subject. A change that changes a rule changes it here, in the same pull request as the code. A dependency exception (hand-written format, protocol or codec code) is recorded here with the libraries looked at and why none fits.

## Tooling, packaging and the repository

How Assetgrove is built, checked, packed and run from the command line, how its shared files and records are laid out, and which hand-written code the dependency rule allows.

### Language and tooling

Assetgrove is TypeScript, developed and tested on Node 26.15.0, managed with pnpm (pinned through `packageManager`, enabled with corepack). Node runs the `.ts` sources directly with type stripping, so development has no build step. The published packages run on Node 26 or later. The code therefore uses erasable syntax only (no enums, namespaces or parameter properties), and imports name their `.ts` files.

- CI installs with `pnpm install --frozen-lockfile --ignore-scripts`, so no dependency may need an install script.
- `pnpm check` runs `biome check .`, then `tsc --noEmit`, then the LFS budget check (`scripts/lfs-budget.ts`); `pnpm format` runs `biome format --write .`. Each pack runs the Biome and `tsc` steps in its own folder.
- TypeScript 7.0 in core and every pack, moved together; `@types/node` 26 in core and every pack, all four declaring `engines.node` `>=26`, so `tsc` refuses an API Node 26 lacks; Dependabot ignores `@types/node` majors. Tests read syntax trees with `@babel/parser`: TypeScript 7 drops the classic compiler API, and `typescript/unstable/*` runs `tsc` in another process.

### Biome formats and lints: a dev-only native binary

`pnpm check` formats and lints with Biome (`@biomejs/biome`, pinned exactly), and type-checks with `tsc --noEmit`. Biome checks the tree in under a second.

- **The exception to the no-native-binary rule.** Biome is a prebuilt native binary. It is allowed because it is a dev dependency of core and of each pack, so it never reaches a published package. It arrives through optional platform packages, so it needs no install script.
- **`biome.json`** sets the format (line width 100, two-space indent, double quotes, semicolons, trailing commas in code and none in JSON). It lists each lint rule by hand (`preset: none`). Markdown is format-checked except `docs/library.md`, `docs/settings.md` and `skills/**/*.md`, whose YAML or JSON examples Biome would rewrite.
- **Core never imports GroveIndex or its native dependencies.** The GritQL plugin `biome/core-boundary.grit` runs over `src/` and `test/`. A static import, a re-export, a dynamic `import()` or an `import("…")` type naming GroveIndex, LanceDB, Transformers.js or onnxruntime fails the check. `test/release/core-boundary-lint.test.ts` lints each case through Biome.

### Packaging

There are five packages, each packed to its own tarball. They are `@clockgrove/assetgrove` (core), the standalone `-make` library and three packs, `-godot`, `-icons` and `-tiles`. All ship compiled JavaScript, because Node refuses to strip types inside `node_modules`.

- `tsc -p tsconfig.build.json` builds `dist/`, and `rewriteRelativeImportExtensions` turns `.ts` imports into `.js`.
- Core ships `package.json`, the README, the LICENSE, `dist/`, `skills/`, `policy/` (the prompt-policy data) and `rig/` (the shared rig templates and gaits). `test/package.test.ts` checks the `npm pack --dry-run --json` listing.
- `test/package.test.ts` installs the tarball (this checkout packed, or the one `ASSETGROVE_TEST_TARBALL` names) and runs `assetgrove --help --json`, `--version`, the extension API, a dry-run `stage` and a `rig` on a shipped template.
- Core and every pack carry the same version and move together. The release workflow is in [release.md](release.md).

### In-memory generation

`@clockgrove/assetgrove-make` ships separately from the extension packs. The root build tools compile the shared request constructors, dispatch, gateway adapters and marking code from source so CLI users need no second install. The library build checks external imports against its manifest to keep authoring dependencies out.

A runtime caller provides its own keys, clock, cancellation and price bounds. It reserves a single call against its cap in memory. The CLI keeps its settings, ledger, journal and run policy around the shared call. Only the caller can decide whether to spend again, including on vision. Provider receipts stay distinct from estimates because a timeout can leave a charge unsettled. Prompt and reference provenance stays with the caller. The library strips private metadata before sending pictures and writes a fresh AI source mark so provider XMP cannot carry prompt text into it. Generation conveys no approval.

### Stock speech in Make

A speech request binds a stock voice ID to a gateway and model. Keep delivery separate from the transcript. Only Gemini Flash TTS takes instructions. Refuse unsupported delivery before dispatch and exclude samples, cloning and provider overrides. Use the AI SDK Gateway speech model directly to avoid global warning logs. OpenRouter and Cloudflare use the guarded requests described below. Reserve the declared ceiling for token-priced Gemini because audio length varies. Character-priced models use the catalog price times UTF-8 bytes. Rebuilding the WAV from decoded samples removes provider metadata before applying the AI source mark.

### Checking spoken words

[Speech checking](speech-check.md) is an explicit operation on a WAV master. Giving the recognizer the expected script would bias it toward a pass. GroveConvert’s local Parakeet v3 is the default because it accepted no altered scripts in 24 synthetic clips and costs nothing. Load GroveConvert and sherpa-onnx-node as optional peers only for local recognition so other callers need neither the native runtime nor the 673 MB model. The paid option uses the existing Vercel multimodal adapter with fresh 16 kHz audio, a fixed instruction and 512 output tokens. Make uses its explicit context for the same request. Both reserve for the fixed prompt, rounded-up audio duration and full output limit so short lines need less headroom.

The comparator uses `to-words` (MIT) and `cmu-pronouncing-dictionary` (ISC) before unit-cost word alignment. Equal pronunciation costs zero and a substitution costs one so a changed word stays paired. Missing or unclear recognition cannot pass. No check approves a line.

### Make’s speech check uses guarded fetch

The official Vercel AI Gateway SDK reads deployment variables and can attach an OIDC token even with a supplied key. Filtering its headers would still read the environment. No independent client for the same v4 language-model endpoint with explicit credentials was available in our dependencies. The Vercel adapter writes just this non-streaming JSON request and parses the reply with Zod. Make’s transport enforces cancellation, one submission and no redirects.

### Casting speech

Only the developer routes speech and declares its grant. A saved cast pins the provider, gateway and model so changing settings cannot silently recast a character. Stage preflights Make voices against its catalog and resolves Codex Sound voices at submission, then reserves once per turn. Voice, speed, language and delivery enter the call journal key. The exact transcript and delivery go through prompt policy and stays with the cast in provenance and hand-off fields. Speech uses integrated loudness and the audio master checks. After resampling, shorter lines get trailing silence to complete the 400 ms block needed for integrated gain. Keep audition languages on the cast so reuse can warn about untested languages.

### Conversation timing

Preflight the complete list and call one pinned voice at a time to preserve speaker identity. Make’s built-in transport requires one gateway per conversation to keep its key on one gateway. Stage joins the clips before mastering and maps validated clip marks onto the resampled intervals. Make returns the individual clips for consecutive playback. Prefer ordered provider marks matching the transcript and audio bounds. Stock routes supply no word marks. Align phrases locally at the audio silence floor to keep recordings private. Split on punctuation outside numbers or line breaks only when their count agrees with pauses of at least 120 ms, avoiding guessed word lengths.

### No native builds in core's install

pnpm 11 and later exit 1 on a build script no one approved, and a consumer's pnpm never reads core's own `allowBuilds`. So no package in core's production dependency tree may have a `preinstall`, `install` or `postinstall` script, or a `binding.gyp`. A dependency that needs a native build, even an optional one, is a dependency core does not take. `test/package.test.ts` installs the packed tarball with pnpm into a fresh project with an empty lockfile. It expects exit 0, no ignored-build notice and no build script in the installed tree. Packs' own native builds are theirs to declare (`allowBuilds` in the pack's `assetgrove` manifest field).

### CLI contract

Every command follows one contract, so scripts and agents drive Assetgrove without parsing prose.

- With `--json`, stdout is one JSON document: `ok`, `exitCode`, `command` and, on refusal, `error` with `code` and `message`. Logs go to stderr. A command prompts only when stdin and stderr are a terminal.
- Exit codes are below. `EXIT` (`src/errors.ts`) maps every error code to its exit.
  - 0: success.
  - 1: internal error.
  - 2: invalid input, including `provenance_mismatch` ([below](#provenance-is-bound-to-its-media)).
  - 3: spend refused by a cap or limit, including a dry-run forecast.
  - 4: provider error (`provider_error`, `install_failed`).
  - 5: QA found nothing.
  - 6: written output rejected, such as by a validator or a hand-off, library or storage check.
  - 7: `license_refused`, with nothing written.
  - 8: a person must confirm (`confirmation_required`, `confirmation_declined`).
  - 9: `prompt_refused`.
- `--dry-run`, on every command that can spend, prints the planned calls and the forecast. It spends nothing and needs no key.
- `--provider-script` gives the developer settings' `scripted` provider its module, for offline runs. When no route names a scripted provider, the first call exits 2 `invalid_input` before any spend, so the script is never silently ignored.

### MCP server on the official SDK

`assetgrove mcp` is served by the official TypeScript MCP SDK, `@modelcontextprotocol/server`, over stdio. The SDK negotiates the protocol revision; hand-written protocol code would fall behind.

- Each tool's input schema is derived from its command's JSON Schema by `toolInputSchema` (`src/commands/runner.ts`). It drops the CLI-only properties (`providerScript`, `dryRun`, `routes`) and allows no other property.
- The tool handler validates arguments against that schema, so a bad argument returns the CLI's `invalid_input` result document with `isError` set, not a protocol error.
- The CLI validates its input without loading the SDK, so `--help`, `--version` and `ls` start fast. `inputValidator` builds AJV's `Ajv2020` with `ajv-formats`, at the versions and options the SDK's dist bundles, so both paths give the same messages.
- So `ajv` and `ajv-formats` are pinned to the SDK's bundled copies, read from the SDK's `dist/ajvProvider-*.mjs` (the SDK's `package.json` asks only for `ajv` `^8.17.1`). An upgrade of the SDK moves them too. Dependabot does not know this, so its updates to either must be held to the SDK's versions.

### Settings are validated with zod; command inputs stay JSON Schema

The developer settings file is validated with zod, pinned to the version `ai` already brings in. Its strict objects refuse unknown fields at every level and report every issue with its path. Command input schemas stay JSON Schema, because they are the published contract the skill reference and MCP clients read.

If `ASSETGROVE_CONFIG` names a missing file, only `doctor`, `status` and `settings path` use defaults for diagnosis. They explain how to restore valid settings so a typo cannot silently change spending policy.

### Repair Git rules without regenerating project files

`init --git-only` reads the current profile to locate the library and adds missing rules to its `.gitattributes` and the project's `.gitignore`. Attribute defaults precede local overrides. Repairing LFS routing must preserve the developer's profile, bible and existing Git rules.

### Settings changes are written with jsonc-parser

`settings change` (`src/settings-write.ts`) edits the developer settings in place with `jsonc-parser`. The edit skips `modify`'s own formatting and keeps only the formatter's changes inside the new span. Every other byte stays as the person wrote it. `JSON.stringify` would rewrite the whole file, and `yaml` writes JSON back in its own layout.

### Bible and spec edits keep the file's bytes

Every change to `BIBLE.md` and an asset spec goes through an Assetgrove command, so its formatting has to stay byte-stable: an agent's next exact-text edit must still match. Re-serialising the front matter does not keep it.

- **Parsing and writing: `yaml`**, already a dependency, parses a YAML document and writes any new node. **JSON: `jsonc-parser`'s `parseTree`**, already a dependency, finds each value's range. Its `modify` is not used: it mangles an array's last-element removal and re-lays one-line objects.
- **Written here:** `src/text-edit.ts` compares the document before and after a change and splices only the differing ranges into the source. A scalar keeps its quoting, a block map or sequence keeps its indentation, a flow collection is edited entry by entry, a new scalar is written on one line (quoted when it must be), and comments, blank lines and line endings stay. A JSON entry is set or removed with its comma, on one line in a one-line container. Every edit is parsed again and must give exactly the values asked for, or it is refused.
- **Why not the library:** no library guarantees a byte-stable YAML round trip. `Document.toString()` re-indents sequences, re-flows flow collections, drops blank-line layout and re-wraps long scalars, so `parseDocument` then `toString()` rewrites lines nobody touched.
- **Limits:** an emptied collection is written anew; reordering keys is not an edit. The node ranges `yaml` reports are used only to find a node's lines.

### The tracked-key scan is hand-written

The tracked-key guard (`src/guard.ts`) refuses (exit 2 `key_tracked`, naming the file, never the value) a file Git tracks that holds a key.

- It reads each file in `git ls-files -z --cached`, staged and working-tree, skipping Git LFS pointers and files over 4 MB.
- A hit is the exact value (16 characters or more) of a configured key variable. A key-shaped literal assigned to one by name in shell, JSON or YAML form is also a hit. A by-name hit can be acknowledged by blob id in `keyGuard.acknowledgedBlobs` ([settings.md](settings.md#tracked-keys)).
- The key variables are the adapters' defaults (`VERCEL_AI_GATEWAY_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `TRIPO_API_KEY`) and every `keyEnv` in the settings.
- It runs at MCP server start, at each paid command's start, and on the `pick` and `write-families` target. A git that cannot list or read the files is a refusal, never a pass.

gitleaks and TruffleHog are native binaries, and detect keys by pattern rather than by this process's configured names and values.

`redact(text)` (`src/redact.ts`) replaces each configured key's value (8 characters or more) with `[redacted:<ENV>]`, and masks Authorization, Bearer, `Key <token>` and x-api-key values.

### Shared files carry a format line

Shared files travel between developers and Assetgrove versions, so a loader refuses a file it does not read instead of misreading it.

- Each carries `format: "assetgrove-<kind>/<n>"` first, at the versions in `FORMAT_VERSIONS` (`src/formats.ts`): the target profile, the style bible's front matter, style presets and recipes.
- `readFormat` exits 2 `format_unsupported` with a reason: `missing`, `too_new`, `too_old` or `unknown`.
- A file in an older format is refused, never upgraded; the error names the version found and the one Assetgrove reads. Loaders never change a file by reading it.
- Per-request inputs (specs, briefs, groupings) carry no format line.

The target profile's top-level fields are validated with zod, so an unknown field is invalid input.

A bible that lists references requires `referenceLicense`, and provenance records `referenceLicenses`. They gate nothing: Assetgrove cannot know whether a stated licence is true.

Reference paths in shared files must resolve, symlinks resolved, inside the project root. That root is the nearest ancestor of the bible's directory holding `.git` or `.assetgrove`, else the bible's directory. The home directory is never a project root. So a shared file cannot make Assetgrove read or send an image from elsewhere on the machine.

### Record paths use /; case-only collisions are refused

Runs, targets and shared files move between Linux, macOS and Windows. `src/paths.ts` holds the rules.

- Relative paths in records and JSON output use `/` on every OS, and readers accept `/` only.
- A provenance record names its paths relative to its own directory, so a committed record carries no home path. A reader matches a reference by its hash.
- Before a hand-off or staged candidate writes anything, its whole write set is checked. Two paths differing only by case, or a segment holding `:`, exit 2 `invalid_input` on every OS.
- Windows cannot start a process in a working directory past 260 characters, which limits a target's validator; Node's own file I/O is not limited.

### The Web Annotation subset is validated by zod

Review records (`<assetId>.review.json`, [library.md](library.md#review-records)) are W3C Web Annotation `AnnotationCollection`s. `src/library/review.ts` checks the subset Assetgrove writes with a zod schema of loose objects, so readers keep members it does not know.

- No maintained Node library writes Web Annotation. The npm packages are unmaintained, or are browser clients with their own UI and storage. Others read JSON-LD in general and would not keep the one-item-per-line layout Git's union merge needs.
- An annotation id is the first 16 hex of the sha256 of its canonical JSON. So two branches writing the same annotation write the same line.
- Review anchors: a time range is the Media Fragments form `t=start,end` or `t=npt:start,end` in plain seconds, checked by `parseTimeFragment` with one regular expression. Any other temporal form is refused. The npm Media Fragments parsers are unmaintained or aimed at IIIF.

Git LFS pointers are parsed by hand: three lines of text, and the `git-lfs` binary touches the work tree and the network.

### Real checks share one 35 USD budget

Real-provider checks run through Assetgrove's own spend controls, under 35 USD in total (`test/real/budget.ts`): 25 USD for CI, whose ledger persists across runs, and 10 USD for local runs. A full run costs about 4 USD.

- The leg is `ci` when `CI` is set, else `local`. Its ledger persists: `ASSETGROVE_REAL_LEDGER` when set, else `<state home>/assetgrove/real-checks/<leg>`. The remainder under the work-item cap is the budget left.
- `caps.workItemUsd` and `caps.dailyUsd` are the leg's share, and `caps.runUsd` is 10 USD. Each file's forecast fits its allocation at the route prices. Optional animation QA gets 0.32 USD. Each stability batch fits as many whole cases as 0.64 USD allows at the configured repeat count. One `pnpm test:real` runs every check in one process (`--test-isolation=none`), so the run cap bounds them together.
- Each check calls through the product (`Caller`, `Budget`, the ledger) under the work item `real-checks`. A forecast above what is left is refused before a provider is reached.
- With no keys, every check skips and `pnpm test:real` exits 0.

### Docs are held per section

Each `##` or `###` section of a doc has its own word limit in `test/doc-budgets.test.ts`: 300 words by default, and a larger section has its own, higher limit. A doc has no total. In `docs/decisions.md` each `##` or `###` entry is held to 250 words.

A PR edits only the sections its issue concerns, and never trims, rewords or drops a line in another section to fit a limit. A section that would go over is split into `###` sections, or its limit is raised with the repository owner's approval. A whole-file budget would make every PR that adds a line to a full file trim lines elsewhere in it, and rules would be lost in the trimming.

## Spend, approval, provenance and licences

How a request is routed, planned, confirmed and paid for, which commands a person approves, how provenance and licence terms bind to media, and what leaves in a provider call.

### Routes come only from developer settings; grants belong to provider and model

Which provider and model serve an operation decides what is spent and what the output may become. So routes come only from the developer settings: `routes.<operation>` over `roles.<role>` over the configured adapters' default routes. Shared files, run options and plans carry no route.

- A route must name a configured provider whose adapter has the role's capability, or the command exits 2 `route_unavailable` before any reservation.
- An output grant and provider terms describe one (provider, model) pair. An override that changes either carries only the grant and terms it declares itself.
- Each call records its route as `<providerId>:<operation>:<model>`.
- The direct routes use the AI SDK's own provider packages (`@ai-sdk/anthropic`, `@ai-sdk/openai`, `@ai-sdk/openai-compatible`), pinned exactly. Each is given its key and endpoint explicitly, so no `*_BASE_URL` variable applies.
- Typed decisions on these routes use the SDK's structured output (`Output.object`), and the call's `decision.decisionSource` is `structured-output`. The gateway's decision models record `decision-model`.

### Provider output grants

Provider terms differ on who owns an output, so each route declares its `outputGrant` (`license`, `plan`, `commercial`, `relabel`, `attribution`). Each call records it when available, and the provenance carries the most restrictive combination over its calls.

- To keep a take without regenerating it, a person can use `runs declare-grant` to fill missing grants on staged calls from the exact provider, operation and model in developer settings. Each such call records `outputGrantDeclaration` with the settings field, self-reported name, UTC time and `afterCall: true`. Existing grants and the call journal stay untouched.
- **No grant, no hand-off.** A provenance with a call that records no grant is refused at `pick` and `write-families` with exit 7 `license_refused`. The message names the call's route and the settings field that declares it (`routes.<operation>.outputGrant` or `roles.<role>.outputGrant`).
- The provenance's `license` is the target's licence only when the grant allows relabelling. Otherwise it is the granted licence, when that licence is commercial and the target lists it in `acceptedLicenses`. Anything else exits 7 before a file is written.
- Assetgrove writes the licence the target profile declares, and records the models, route and provider terms in provenance.
- Staging is unaffected, so free-credit trials that never reach a target still run.

### A third-party origin's terms

A supplier's licence is recorded as terms Assetgrove can act on. A person decides the answers; Assetgrove never reads licence text.

- `import --origin` records `terms`: `commercial`, `modification`, `redistribution` and `reference` (use as a generation reference), each `yes`, `no` or `not-stated`, with the supplier's `wording` verbatim.
- Every hand-off's confirmation (`write-families`, `pick`, `library adopt`) shows the terms, and its digest covers them.
- A transform record carries its sources' third-party origin, so a fix keeps the terms.
- Every hand-off is commercial use of a modified copy. It is also reference use when its provenance records a call that makes media. A release `deliver` adds redistribution.
- What the terms do not allow is refused: exit 7 `license_refused` at hand-off, `origin_terms` at delivery. Each refused permission has an outcome: `forbidden`, `unstated-no` or `question`.
- Not stated is no for redistribution and reference use. For commercial use and modification it is a question for the developer, refused until they record an answer.

### Storage lives in GroveStore

Private media goes through GroveStore (`@clockgrove/grovestore`), one store API over folders, HTTPS, buckets and Git, so anyone can write an adapter. Assetgrove uses only its public API and has no private hooks; it keeps the storage levels, cards, the `.gitignore` block and its `git` adapter. Core pins GroveStore to one exact version and never imports GroveIndex. A store is opt-in per repository; the Git host's LFS stays the default for media.

### Anonymous reads are for public media

An optional `storage.public` root lets `storage fetch` fill public Git LFS pointers through GroveStore's HTTPS adapter. The pointer supplies the expected hash, so the host needs no credential and cannot substitute different bytes. Anonymous stores are read-only and cannot serve as `storage.store` or `storage.runs` because both can contain private data.

An authenticated read says nothing about who else can read a bucket. `doctor --remote` therefore samples a private library object without credentials at the configured S3 or HTTPS address. It reports exposure only on success because a failed request says nothing about other objects or endpoints.

### Archiving a run requires consent

A run can contain private prompts and rejected candidates. By default only `runs push` sends it to a store. Automatic uploads require a person's confirmation through `settings change` because they share candidates before review. A separate receipt binds consent to the settings file and destination so editing the settings alone cannot authorize sharing. A read-only destination cannot accept uploads. The archive has its own root so library readers need no archive access and library pruning cannot delete run media.

GroveStore addresses blobs by hash. Assetgrove uses its public API at the archive root to verify and reuse identical media across runs. Each immutable snapshot under `runs/<run id>/` has its own digest so concurrent pushes remain individually retrievable. Fetch lists that prefix only when given no digest and refuses an ambiguous choice. Writing the snapshot last keeps an interrupted media upload from announcing a complete run.

Automatic uploads link successive snapshots so fetch can recover the latest staged work after a session ends without a final push. The runner waits for each checkpoint and reports upload failures separately so a storage failure never turns successful generation into a failed run. A manual push reuses verified media to complete the archive.

### Removing archived runs requires confirmation

GroveStore lists hashes within a root. To discover run IDs across roots, Assetgrove lists directory names with Node or object keys with the store’s AWS, Azure Blob or Google Cloud Storage SDK, then reads and conditionally removes blobs through GroveStore. Removal needs a person's confirmation of a saved report because a run can be the only copy. Every surviving snapshot protects its media, including older snapshots a person can still fetch. Bucket lifecycle rules operate independently and cannot check those references.

Before touching shared media, publishers and confirmed removals announce themselves under `runs/operations/` and check for unfinished operations of the opposite kind. Separate immutable completion markers allow upload credentials without delete rights. An interruption blocks conflicting work until manual cleanup because a timed takeover could race a slow client. Apply records verified media hashes beside the local report before removing snapshots so locked media can be retried without losing that association.

### Only a person can authorize pruning a report

A media store may serve several repositories. Prune checks all locally reachable history in the target and supplied clones, including remote-tracking refs, and refuses incomplete coverage of mapped repositories. A report warns that forks and outside clones are invisible. The runs root is outside this scan.

Prune binds confirmation to a saved report and shows the store, count, bytes and versioning because deletion can be permanent. Neither headless settings nor delegation can answer. Apply rechecks refs between removals and rescans changed history. A local rename can preserve modification time, so the report also records file status change time. Apply uses GroveStore’s write identities and guarded removal so a stale report cannot authorize deleting a replacement. For both prune and archive removal, the Azure SDK deletes only the base blob with a matching ETag. It omits snapshot deletion so Azure refuses when unreported snapshots exist. Google Cloud Storage checks the object generation. Assetgrove never requests deletion of an earlier S3 version.

### A store names one auth source, and only a person writes it

A store explicitly selects one [credential source](storage.md#store-credentials) its adapter accepts. This prevents accidental fallback to ambient credentials. Explicit inputs name variables read at each call. Only a selected profile or platform identity opts into the corresponding SDK's credential sources, which `settings check` lists. S3 identity refuses even a confirmed `AWS_PROFILE` because it would change the SDK’s credential precedence. GroveStore and the SDK own renewal so Assetgrove never needs to persist a token.

Azure Blob and Google Cloud Storage support pruning, run archives and review links with the same confirmations as S3. Assetgrove refuses known credential limits before transfer and names the operation to avoid sending private data for a request that cannot succeed. For example, an Azure SAS token cannot sign a review link.

- A store decides where private media goes and whose credential sends it, so only a person adds or changes one: `settings change` with a store exits 8 for an agent, and delegation never answers it.

### Cloud SDKs are optional

Most installs never use a bucket. GroveStore declares optional packages per adapter and sign-in, so the default install holds no cloud SDK. A missing package stops the command before transfer with GroveStore's install command so dependency ranges stay in sync.

### Only a person can share a version

Anyone with a [review link](storage.md#review-links) can read the bytes. Confirmation therefore binds the asset, locked version, storage level, destination, size and explicit expiry. Neither delegation nor headless mode can authorize disclosure. Local media stays local.

GroveStore signs the read for one content hash. Assetgrove checks the requested lifetime before contacting the store and records the effective expiry locally because the signing credential can lapse sooner. The record omits the URL so reading the history grants no access.

### A cloud session holds only a bucket-scoped credential for a protected bucket

A cloud session's environment is readable by anyone using it, and the agent holds a shell. A store credential may be there only when it is scoped to one bucket and that bucket has versioning or an object lock, so misuse can neither reach other buckets nor destroy history. Provider keys stay network secrets.

### The git store never hydrates a blob it was not asked for

A store repository grows without bound, and a full clone would download every asset. The `git` store keeps a blobless partial clone and fetches a blob only to read it; every other Git call runs with `GIT_NO_LAZY_FETCH=1`, and a push builds its commit in a temporary index with `write-tree --missing-ok`. That is why it needs Git 2.45.0 or later.

- The adapter shells out to the `git` program. This is the recorded exception to "Dependencies": no Node Git library does partial clone (isomorphic-git has no `--filter`, and others wrap `git` itself), so a library would force a full clone.

### The private-media cache is machine-wide and content-addressed

Every clone on a machine shares one cache at `<stateDir>/storage/cache/sha256/<hex>`, so an object is downloaded once.

- Bytes are hashed before they enter the cache or the working tree; a mismatch exits 6 `storage_checksum` and writes nothing. A corrupt cached copy is never served.
- Last use is kept in `index.json`, not read from file access times: `noatime` mounts never update them.
- Pins are machine-local (`pins.json` in the state directory) because what a machine keeps is its own choice, not the library's.
- Pins are machine-local and win over both eviction and the `storage.cache.maxBytes` limit: a pinned object is never evicted or removed. The limit removes the least recently used unpinned objects, ordered by the index.
- `storage.fetch` defaults to `explicit`, so no command reaches the network unasked; `on-demand` is opt-in. A preview never fetches.

### Eviction needs proof the store holds the object

`storage evict` frees a local copy only after the store provably holds the object, so eviction never loses the only copy.

- Public media: `git lfs push --object-id origin <oid>` is the presence-or-upload step; it sends nothing when the server holds the object. `--dry-run` is not a check because it does not ask the server. Private media: `store.has`.
- With `storage.lfs.access: "read"` the server is asked first and nothing is uploaded.
- Every check runs before the first write, so a refused eviction leaves the clone as it was.
- "Provably holds" means a verified copy: private media is read back from the store and hashed before the working file goes, and the cache limit removes only objects the store answers it holds. A public file's recorded hash is its staged LFS pointer, so an edited or untracked sidecar is never uploaded or replaced.

### The Git LFS presence check is hand-written

`storage status --remote` and `doctor --remote` ask whether the Git host's LFS holds an object, with one LFS batch API `download` request that transfers no bytes (credentials from `git credential fill`).

- This is a recorded exception to "Dependencies": there is no maintained npm client for the LFS batch API, and git-lfs has no presence-only command (`git lfs push --dry-run` does not ask the server; its other commands transfer bytes). A `file://` endpoint is looked up in its folder, and an ssh-only endpoint is `unknown`.

### Licence windows use the licence's time zone and fail closed

The release gate's licence windows ([transform.md](transform.md#the-release-gate)):

- A window's `from` and `until` are both inclusive.
- The delivery date is the calendar date in the target profile's `release.timeZone`, an IANA zone, computed with `Intl.DateTimeFormat`. It is required with `licenseWindows`, with no default: the right zone is the licence's, not the machine's. The evidence prints the zone and date.
- The card's `license` is parsed with `spdx-expression-parse`; one that does not parse is refused with the parse error. An `AND` needs every component to pass; an `OR` passes when one alternative passes. A licence id no window names passes, and the evidence says so.
- A window's `license` must be a single licence id (or `id WITH exception`), checked when the profile is read. So a typo cannot leave a licence without a window.
- With `licenseWindows` set, a card with no `license` refuses a release (`license_window`); `--preview` and `--draft` report it without refusing. Without `licenseWindows`, the gate checks no licence.

### Provenance is bound to its media

`lod`, `rig` and `look-dev` (`--model` with `--provenance`) and `fix-frame` read the record whose calls carry the licence grant hand-off checks. So it must be the record of the media it is named with (`src/provenance-binding.ts`). The file cannot vouch for itself, so the check reads evidence outside it first:

- **The media's mark.** Hand-off and `fix-frame` write `assetgrove:callsSha256`, the sha256 of the record's `calls` as canonical JSON, into the mark (XMP namespace `https://assetgrove.dev/ns/xmp/1.0/`; for glTF, the `KHR_xmp_json_ld` packet). When the mark carries it, the record's calls must hash to it.
- **The library review record** (`<assetId>.review.json`). A version listing the media's sha256 with a `provenanceSha256` must list this file's sha256.
- **The run record** (`run.json`). A candidate staging the media's sha256 must have this record as its provenance.

Every record Assetgrove writes beside media also carries `binding`: `mediaSha256` (the exact bytes) and `recordSha256` (the record without `binding`). Hand-off binds last, after the mark and any content credentials rewrite the file. A binding is a pair of digests, not a signature.

**Acceptance.** Outside evidence naming this exact record accepts it. A record nothing outside names needs its binding to hold. Every model in the mark's IPTC `AISystemUsed` must also be a call's model, or an imported strip's sheet tool. Anything else exits 2 `provenance_mismatch` before any spend, naming the media and the file. When the record has no binding, the message names the command that hands the media off again (`pick`, `write-families --import` or `fix-frame`).

### Source declarations for 3D models

The mark and the provenance must agree when a pick reads the model back. So `lod`, `rig` and `look-dev` accept an IPTC short code such as `digitalCreation` or its full URI in `digitalSourceType` and record the URI. An unknown value exits 2 at input.

### The exact provenance checks, and what no check can catch

A record with no calls is refused, bound or not, when the mark records calls, or when the mark or content credentials (`softwareAgent`) name a model the record does not account for. `fix-frame` with no record refuses a strip whose mark records calls, because a new record would drop them and their grant.

**What no check can catch.** A record whose binding is recomputed after its calls are edited, on unmarked media with no library or run record beside it. Nor can a check tell outside media from Assetgrove media whose mark is stripped and whose calls are emptied with the binding. Records are editable files, and a person confirms every hand-off.

### Media made outside Assetgrove hands off, with any unchecked licence stated

A record with no calls, on media whose mark names no calls and no model, hands off marked `madeOutsideAssetgrove: true`. `fix-frame` drops the mark when it adds a call.

**Such a record may be as short as `{ "calls": [] }`.** `rig`, `lod` and `look-dev` state what it leaves unsaid as `stage-source` states it of a file: route `source:file`, bible `none`, no model, cost 0, and the time it is read. So the run they stage hands off and its card is whole. They state no licence: hand-off declares the target's. A `costUsd` that is not a number exits 2.

**Nothing guesses a source type.** When neither the record's `digitalSourceType` nor the model's own mark declares one, `rig`, `lod` and `look-dev` exit 2 before any call or run, naming the field with an example. `pick` would refuse the run, and a guess would put on the card a source nobody stated. Assetgrove's own candidates and hand-offs carry both.

**Media another tool marked as model-made hands off, with the unchecked licence stated.** When the digital source type is `trainedAlgorithmicMedia` or `compositeWithTrainedAlgorithmicMedia`, the record gets `modelMadeOutsideAssetgrove: { digitalSourceType, licenceGrantChecked: false }`. It is derived from the media on every check, never read from the file. `pick`'s confirmation warns of it and lists the candidates as `licenceGrantUnchecked`. Refusing such media would block another tool's model in `lod`, `rig` or `look-dev`; the person confirming decides.

### Command approvals are hashed relative to the Git top level; shims are refused

A shared file must never make Assetgrove run code a person did not approve. The gated commands are a target profile's `validator`, its style's `material-compression` and `material-preview` commands, a pack's tools (kind `tool`) and `--provider-script`.

**The hash.** `commandHash` (`src/approvals.ts`) is the sha256 of the canonical JSON `{kind, argv, cwd, files}`; a `tool` identity adds the tool's name. `argv` is the template before placeholders are filled. `cwd` is relative to its Git top level, so one repository checked out at two paths gives one hash. `files` maps each argv element naming a regular file under `cwd` to its sha256, so editing a named file changes the hash.

**Running.** Commands never run through a shell, and start with every key variable removed from the environment. On Windows a bare `argv[0]` is resolved through PATH and PATHEXT only, never the cwd, which no hash covers. A `.cmd` or `.bat` exits 2 `command_refused`: it runs through `cmd.exe`, whose argument parsing a profile could exploit.

### A gated command runs only with an approval of its hash

A gated command runs only when its hash is in `settings.commands.approved`, or an approval record allows it. That record is `<configDir>/approvals/<hex>.json`, and it must list the command's project in `roots`. The project is the real path of the Git top level.

- Otherwise a CLI on a TTY asks (method `tty`), and an MCP client with form elicitation gets a form (method `elicitation`). With no one to ask, the command exits 8 `confirmation_required`, and `assetgrove confirm <hex>` approves it.
- Headless settings honour only `commands.approved`.
- Approval is checked before anything is written or any model called. Provenance records each command step as `{kind, hash, method}`.

### An approved validator can ask once about the picked image

A validator may need a visual judgement to choose its exit status. Assetgrove supplies only the current image and makes one Boolean decision through the settings' `decisions` role under the generating run's remaining cap and the spend ledger. A paid call also needs spend confirmation under the developer's settings. This keeps keys out of the child and bounds spending per invocation. A refusal leaves the verdict to the validator.

The lower of the staged cap and today's run limit applies. Each paid confirmation belongs to one run directory and invocation. Under the run lock, `calls/validator.json` checkpoints prior spend and the call index. A retry can replay an interrupted answer from the journal. Unanswered reservations still count, and a finished invocation cannot lend its answer or confirmation to the next pick.

The exact argument `{{decide}}` opts the command into running before the library commit so its judgement can go into the version record. The command hash covers this choice. The [exchange](handoff.md#validator-exchange) uses Node's child process streams and built-in JSON. The line prefix distinguishes an Assetgrove request from ordinary output. No external service or protocol library is needed. The write's provenance stores the answer and call under `validatorDecision`, separate from generation calls because the written media already carries their hash.

### Every paid command has a free plan step; its request digest names the run

Confirmation, the run journal, estimates and the gate need a request's work and cost before anything is spent. So every paid command has a plan step (`CommandSpec.plan`) that spends nothing, adds no ledger entry and writes nothing. Its only provider calls are free account readings (`checkAccounts`: an ElevenLabs tier); one refuses a route the account lacks, exit 2 `route_unavailable`.

- It returns a WorkPlan (`src/runs/plan.ts`): the jobs covering every call the request can make, `forecastUsd`, the cap, `paid`, each input file's sha256, every other option with schema defaults, the digest and the run directory.
- It runs the prompt policy's blocklist on the request's prompt text. A request with prompt text plans one `prompt-policy` job, so the forecast counts the model check.
- The digest is the sha256 of the canonical JSON of `{command, round, inputs, options, jobs, forecastUsd, capUsd, policyTextSha256}`. `canonicalJson` is hand-written: it must be byte-for-byte deterministic, and for plain JSON, sorted keys and ECMAScript number form are what RFC 8785 prescribes.
- The run directory is `<runs>/r-<first 16 hex>/` (`--runs`, default `.assetgrove/runs`; `apply`'s is `--out`), and its `request.json` holds the WorkPlan. The same request run again uses the same directory.
- `--dry-run` and `estimate {command, args}` return the WorkPlan.

The digest covers input files' bytes, including files a material profile's commands name, but not the settings: a changed grant is the same request. A new `--round` runs it again.

### 2D plans check the subject and perspective before confirmation

Plans that need 2D bible inputs select the same subject references and perspective sample as generation. A missing picture refuses the plan before anyone confirms a spend. A person can confirm a new subject, add a positive anchor for it and select that anchor as the perspective sample, so one picture can provide both identity and camera angle.

### Paid runs resume from their journal and never pay twice

A dropped connection or a killed process must not lose paid work or pay for it again. Every paid run goes through the executor (`src/runs/execute.ts`) in the receiving process.

**Reuse and resume.** Exit 0 replays with `reused: true`, without calls or ledger entries. Sheet imports recheck legacy frame failures against transparency, correcting stale matte results in place to preserve grouping edits. Missing import directories and other exits trigger resume, restoring outputs using journalled calls. Changing `--round` changes the digest and starts a new run.

**The journal** is `calls/<callKey>.json`, with result bytes as `calls/<sha256>.bin`. The callKey hashes the call's operation, provider, model, prompt, reference hashes, seed and candidate index, plus a count of identical earlier calls. Model-input images are hashed as sent (`encodeModelPng`). A hit reserves nothing and returns the stored result. An answer is written before it is returned; a failed call is not journaled.

**The ledger.** Reservations name `provider`, `runId` and `callKey`, and a settlement records the provider's own `requestId`. A reservation a killed call left unsettled keeps its estimate: the provider may have billed it. A retry makes its own reservation, checked against the limits now.

**Progress.** Over MCP, a tool call with a `progressToken` gets `notifications/progress` at the start, per answered call and per job left at the end. If the client drops, the run goes on.

### Returning to a run

`status` uses the same verified previews as the run result so a new session can show the candidates. It reports a pick's recorded destination even when that folder differs from the project. After exit 5, `next` is `change-spec` because replaying the journal repeats the failed candidates. A changed spec or new round starts fresh.

An agent may initiate a pick. Only a person answers the prompt. For a terminal request, `confirmCommand` names the running Node executable and this package’s CLI by full path, quoted for the shell. On Windows it runs in both PowerShell and Command Prompt. A development dependency works outside package scripts without trusting an executable from the working directory.

### A paid run holds its lock by exclusive create

The executor (`src/runs/execute.ts`) writes `request.json` and takes `lock` (`src/runs/lock.ts`) by exclusive create. It holds the pid, plus the boot ID and start time on Linux (the start time elsewhere). So a reused pid is told apart.

- A live holder's lock exits 2 `run_in_progress`, naming the lock file. A dead holder's lock is taken over by the one claimant that creates `lock.takeover`.
- `state.json` records the run's status, pid, times, exit code and attempts.

### Queued jobs are journaled before they are answered

A process dying mid-job does not lose the job, because it is journaled before it is answered.

- A provider may serve a kind of call as a job (`GenerationProvider.jobs`, `src/gateway/provider.ts`): `submit`, `status`, `result`, optionally `cancel` and `find(key)`, and `dedupesByKey`.
- The `Caller` reserves, journals the intent (`calls/<callKey>.job.json`), submits, journals the handle, and polls every 1 to 3 s until a 15-minute deadline.
- A resumed run adopts a journaled job's open reservation and collects it without a new cap check. A run under a spend hold may still collect its jobs.
- An intent with no handle is resubmitted with the same key where the adapter dedupes, or looked up with `find`. Otherwise the run stops for a person, naming the call, key and job record.
- Neither Ctrl-C nor the deadline cancels a job; repeating the request collects it. These stops are a `JobStoppedError` (exit 4 `provider_error`).
- A failed job settles at its looked-up cost (Tripo: credits × `usdPerCredit`), else keeps its reservation, and is retried with the next attempt's key, up to three attempts. A rate-limited submit (429) waits its `Retry-After` and resubmits, up to 5 minutes; refused still, it settles at $0.

One window remains: a crash after a provider accepted a job and before its handle is journaled, on a provider with neither `dedupesByKey` nor `find`. The resumed run then stops for a person instead of paying twice. Tripo is such a provider.

### One confirmation per request, checked where money is spent

Spend, pick and write each need one confirmation of the request's digest, from, in order:

1. Headless settings (`headless.operator`, method `headless`). A headless pick must name `--candidate`.
2. A record at `<configDir>/confirmations/<hex>.json`, named by the digest; a spend record pays for one run.
3. For one default-round `apply`, its plan's record, while every confirmed input hash matches and the forecast is at or under the confirmed one.
4. The developer's `delegation`, for a listed scope (method `delegated`).
5. Over MCP, a form if the client declares form elicitation (method `elicitation`).
6. The inline prompt if stdin and stderr are a TTY (method `tty`).
7. With `githubApproval` set, approval on GitHub (method `github`); a pick must name its candidate. Until an approval counts, exit 8 `github_approval_pending`.
8. Otherwise exit 8 `confirmation_required` (`error.confirmation`: `kind`, `id`, `summary`, `confirmCommand`), the request saved to `<stateDir>/pending/<id>.json`.

A decline exits 8 `confirmation_declined`, the request saved too. `assetgrove confirm <id>` (CLI only) completes a pending request (method `terminal`). Every record is plain JSON, copied into `run.json` and the pick's provenance, marked `selfReported: true`: reported, not proof.

**Checked where money is spent.** The run executor verifies the confirmation before the first reservation and on every resume, building the only clearance; `Caller` refuses a paid call without it (exit 8). A forecast of 0 on free providers needs none.

No plan field or argument approves spend: a plan carrying `approved` exits 2 `plan_changed`, and a grouping's `status: "confirmed"` grants nothing.

### One spend confirmation may cover a named list of runs

Without a list, a developer who agrees to several runs answers one form per run.

`spend batch` plans each listed run with its own plan step and asks one spend confirmation whose digest covers each run's command, arguments, request digest, forecast and cap, their order and the total. Accepting writes each run the spend record a single confirmation writes, naming the batch. Where money is spent is unchanged: a run finds, binds and consumes its digest's record.

- **Exact.** A request differing from the listed one (inputs, options, price, forecast up or down, cap) has another digest and no record: it asks on its own. Nothing open-ended can be listed.
- **No headroom.** The total is a sum, not a budget. Confirming reserves nothing; every cap and limit applies per run.
- **Independent runs only.** A run needing a pick or another run's result is listed once its request exists. A turnaround pick rewrites the bible, so listed runs start before any pick.
- **No expiry**, as for a single confirmation.
- **Never replaced.** A listed run already confirmed, started or finished refuses the list.
- **Once.** A list whose records are written asks again.
- **Standing answers.** Headless settings and a spend delegation confirm each run as it runs; a list records nothing ahead.

Not offered: a `batch` argument on every paid command; running the runs inside the batch call.

### Delegation answers by the agent's own call

Delegation answers a confirmation by the agent's own call, for the scopes in `delegation.scopes` (`pick`, `spend`, `command`; [settings.md](settings.md#delegation)).

- The record has `delegatedBy`, `scope` and `client`; `tty` and `elicitation` are recorded only when a prompt or form answered.
- It never answers `approve`, `library adopt`, `card accept`, a write, a borderline prompt-policy clearance or `settings change`. `spend` leaves every cap in force.
- `command` approves a gated command's exact hash for one run, recorded under `<stateDir>/delegated/`. The risk: the agent can change a validator or script and it runs unseen.

### Pick checks and previews

Before asking, pick checks each entry’s profile, presets, extensions, settings and target. At least one candidate must pass the checks possible before a choice, including integrity, licensing and known destinations. Those paths include renditions and library files. A file cannot also be a directory, even across batch entries.

Presets declare unconditional tools in `requiredTools` and can use `toolsForPick` for dependencies determined by options, the candidate and existing target files. Pick resolves executables without running them, including FFmpeg for AAC. This avoids saving an unusable choice. If a later step fails, the unchanged request can reuse its saved choice.

The agent sends run previews before asking, including the staged master for a sound. Assetgrove cannot know what reached the person. The terminal prints paths, and the form names files in the run previews. Even when the names overflow, the form says to ask for any missing previews.

### A failed hand-off check leaves the target intact

A pick checks files after writing them, so a failed check could otherwise destroy a working version. Under the library lock, the pick saves each destination before replacing it. On failure it removes new files and restores previous ones, including changes to Git ignore rules. Validator rejection still records the version for review.

To keep picks portable, cards and review records reserve their ids across Unicode case variants. Different ids cannot share a media destination. A replacement confirmation names the working file if Git cannot find its bytes or their LFS pointer in reachable local commits. A staged copy alone can disappear on the next `git add`. The confirmation binds the path, working hash and warning so a later edit requires a new decision.

An interrupted hand-off can leave files without any library record. So `library check` also looks for media without cards and manifests or provenance without media using the profile's layout. Recorded sidecars distinguish auxiliary files from dotted asset ids. A media hash or resource path identifies a pair when layout fields cannot.

### The MCP confirmation form

The MCP form uses the SDK's multi-round-trip flow: the tool returns `inputRequired` with a `requestState` sealed by `createRequestStateCodec`. On re-entry the command runs again from its free plan; another digest or other arguments exit 2 `plan_changed`.

- On connections of the older protocol version the server sends `elicitation/create` itself and waits at most `FORM_WAIT_MS` (`src/mcp.ts`), 5 minutes. On connections of the newer version `FORM_TTL_SECONDS` (24 hours) bounds the sealed state.
- With no answer in time, the call runs again with no form channel and exits 8 `confirmation_required`, `form: "unanswered"`. An unanswered form is never recorded.
- Five minutes lets a person read a contact sheet without a client that never shows the form stalling. The SDK's legacy shim would end a timed-out call with untyped error text, not exit 8.

### A confirmation form shows typed fields whole

The form is built from the request's typed fields: `question`, `facts`, `terms`, `points` and each preview's caption and file name. Builders fill them with words a person reads, omitting ids, hashes, paths and URIs unless needed for the choice, as with the file a replacement may lose. Text is only control-character-escaped, never cut or filtered: filtering free text deletes real words ("Labels: pose:idle, facing left" would lose "pose:idle").

- `formLines` shows whole lines only, in the order question, facts, terms, points, previews, within `FORM_MAX_LINES` (6) and `FORM_MAX_CHARS` (480) so it reads on a phone. The question is never cut.
- Lines that do not fit are neither folded nor truncated. The form's last line says how many more there are and that the tool's result lists them, and the result carries `formUnshown: string[]` with those lines.
- A form too big for the budget is still asked. `form: "unavailable"` means only a client without form elicitation; a form left unanswered past the wait is `form: "unanswered"`. The omitted lines are sealed when the form is sent, so every ending lists them.
- Choices use MCP's titled single-select schema (`oneOf` of `{ const, title }`), not `enumNames`. One formatter, `dollars`, writes every USD amount.

### Asset records reflect their inputs

A pick, approval or family write using a saved inline answer records `self-reported` in the review, card and credits. Only a live prompt or form can attest to its own channel. The separate `confirm <id>` command records `terminal` for replay. Local records remain unsigned.

`init` names the profile for the world (by default the directory). Its manifest takes the source kind from provenance, omits unavailable media fields and leaves mutable review state to the review record and card. Drift lists imported files separately because no bible shaped them.

### Review records order by stamps that never go back

A record's versions and annotations are ordered by their stamps (`at`, `created`), and "current" is the last. So a pick, adopt or assessment that succeeds must be the current one afterwards, whatever any clock says.

- Each writer stamps what it appends with the later of its clock and 1 ms after the record's latest stamp. It reads that stamp under the record's lock: a Lamport clock in the stamp.
- A parent pointer per version would add a field, need a second rule for assessments, and still need a tie-break for two branches' siblings. Stamps keep the format and order rule (stamp, then sha256 or id), so records merged by union still read in one order.
- The cost: a stamp can read later than the writer's clock.

### Codex Sound uses one journaled take per audio candidate or speech turn

Sound is available through the installed CLI. The OpenAI API has no Sound endpoint. The Codex TypeScript SDK wraps the CLI but does not expose login status together with generation. Using the installed CLI keeps these checks on the same installation. The installed plugin is read from the Codex plugin folder, because `codex plugin list` also asks OpenAI for every remote plugin and can hang. Node runs the CLI directly and Zod checks the JSON events and resource metadata. Only the matching Sound result supplies a WAV. The child runs read-only in an empty directory with fixed instructions and JSON data. It ignores user configuration and rules. Each invocation enables only its required tool on the installed Sound connector.

A turn that ends without calling the tool made nothing, so it is asked again, up to three times. An intent precedes submission. A private receipt under stateDir holds the signed WAV link until the call journal holds the bytes. An unreadable job record or an uncertain submission without a receipt stops recovery because the CLI cannot deduplicate. Core records plan coverage with a null dollar cost. Only dollar charges count toward dollar budgets.

### Codex Sound direction and timing

Only Sound takes `audioGuidance` (0 to 5). Key and record it when supplied and send it as `sampling.audio_guidance`. Omission leaves the plugin default intact. Save guidance with the auditioned cast to keep each speaker’s performance consistent.

Timed sections share prompt checks and call keys. To send the exact loop duration, Sound mastering reflects at most one loop of samples. Other routes keep their forward overhang.

### Codex Sound speech

A voice is its Sound ID, sent as given. The catalogue lists IDs and descriptions but no names, so there is nothing to look up. Only `extend_audio` is enabled for synthesis. Each turn sends one voice with exact timed text and separate caption directions. For lines under 15 seconds, schedule copies across 30 seconds and keep the requested duration through any quiet tail, extending into the first gap for late speech. Cut only in silence. Limit planned and mastered speech to 30 seconds so recognition can check the result. Record the actual synthesis seed on the master. The private receipt carries the ID and trim window so collection needs no new lookup or take. Mix turns in order before speech mastering to apply loudness once.

### Billing separates where cost comes from and whether it can be looked up; core decides what is paid

A provider's billing declares `settle: "reported" | "declared"`, where a call's cost comes from. It also declares `reconcile: "lookup" | "unavailable"`, whether that cost can be looked up later. Every core adapter declares both ([settings.md](settings.md#billing)).

- **`declared` settles at the route's estimate, the ceiling**, or at the adapter's lower estimate. `reported` settles at the reported cost.
- **`paid` is computed by core.** Except Codex Sound, providers are paid unless settings say `free` and its `baseURL` passes `isLoopback` (`src/settings.ts`). `createProvider` overwrites every billing's `paid`, so a pack cannot call itself free.
- **Holds above the ceiling.** A paid settle above its route's estimate appends a hold (`reason: "cap-broken"`) only when settled spend passes a confirmed cap (run, work item or daily); each is checked. After all lookups, reconcile judges the confirmed caps and reports corrections and any hold in `run.json`; within the caps it reports an overrun. Every hold records its reason (`cap-broken`, or `reconcile-gap` for a gap above the margin) and why; a `cap-broken` hold also records the cap it broke. Every later paid run exits 3 `spend_hold`, saying why, until a person acknowledges it.
- **`estimate` only lowers.** Core reserves the lower of a provider's `estimate(request, kind)` and the ceiling. An estimate above the ceiling exits 3 `cap_refused`, naming `routes.<operation>.estimatedCostUsd`.
- A billing missing either field, or naming another value, is refused when the provider is made.

### A reference image leaves as displayed, without its metadata

A phone photo names where, when and on what device it is taken, and is stored turned, with an EXIF orientation tag. Every reference image (photo, anchor, bible, spec or change-request reference) is loaded through `sentImage` (`src/image/sent.ts`).

- **As displayed.** `decodeAs` applies the EXIF orientation of a JPEG, PNG or WebP, as libheif applies a HEIC's. Regions and the contact sheet come from that image.
- **Shown as stored:** only the container is rewritten (`withoutMetadata`); the coded pixels and colour profile stay.
  - JPEG keeps JFIF, the ICC profile and Adobe's colour transform; other application segments, comments and bytes after the end marker go.
  - PNG keeps critical chunks and the ancillary ones that draw it; text, `eXIf`, `tIME` and unknown chunks go.
  - WebP keeps image, alpha, animation and `ICCP` chunks; `EXIF`, `XMP ` and unknown chunks go.
- **With a turn to apply, and a HEIC or HEIF:** decoded and written again as the [HEIC entry](#a-heic-or-heif-reference-goes-on-as-a-jpeg-its-region-as-a-png) says; neither encoder writes metadata. Only a JPEG's ICC profile is carried over.
- **The mark.** The digital source type mark is written back alone: `plan` reads a key pose's from the bytes sent. A file with only that mark, or no metadata, goes on unchanged.
- **Records** name the file by its own sha256 and media type (`region`); a call's reference hash is of the bytes sent.
- **Refused, not sent:** a file whose container does not read.

### No image leaves in a provider call with its metadata

References are cleaned where they are loaded (the entry above). Other images reach a provider too. Library media, which `import --spec` and `library adopt` take with the bytes a developer gave, goes to `audit`, `request-change` and every vision check, and a pack may send a file it read itself.

- **One place.** `Caller.record` (`src/calls.ts`) builds every request from images passed through `leaving` (`src/image/sent.ts`), which is `sentImage` as stored. Metadata goes; the pixels, colour profile and mark stay. An EXIF orientation is not applied: Assetgrove and an engine draw library media as stored. A clean file goes on unchanged.
- **Records.** A call names each image by the sha256 of the bytes loaded, so library media keeps its version's hash.
- **Not at import.** Rewriting a bought or hand-edited file as it enters the library would drop its rights text and content credentials from the asset that ships, and change the bytes its origin record names. Only what leaves is cleaned.
- **Cleaned where loaded too:** `materials --albedo`, as displayed; a `request-change` reference, as displayed, and mask, as stored. The copies kept beside the review record, which can be committed, are those bytes.
- **Sent as it is:** a file of a type Assetgrove does not read.

### Metadata is removed at the container; `exif-reader` reads the orientation

- **Orientation: `exif-reader`**, pinned exactly (MIT, 44 kB installed, no dependency, install script or native binary). It parses the EXIF block Assetgrove hands it from a JPEG `APP1`, PNG `eXIf` or WebP `EXIF`. A block it cannot read means shown as stored, as a viewer shows it.
- **Removal is hand-written**, in `src/image/file-metadata.ts`: a walk of JPEG marker segments (ITU-T T.81, B.1.1) and of the PNG and WebP chunks `src/metadata.ts` already walks to write the mark. Each keeps a named list and drops the rest, so an unknown segment or chunk does not leave. `exiftool-vendored` reads the result back in tests.
- **Not `exif-be-gone`** 1.5.1 (ISC): it removes a JPEG's EXIF and XMP `APP1` and a WebP's `EXIF` only. IPTC (`APP13`), comments, a second image or video after the end marker and a WebP's `XMP ` stay, and it searches the bytes for a marker without walking segments.
- **Not `piexifjs`** 1.0.6, which removes a JPEG's EXIF only, **nor `exifr`** 7.1.3, which only reads.
- **Not `exiftool-vendored` or `sharp`:** a Perl program in a vendored binary, and a native binary.
- **Not decoding and encoding every image** with `jpeg-js`: it removes everything, but compresses every JPEG again and drops its colour profile. That is kept for the files that must be decoded anyway.

### A confirmation on GitHub counts only an approver's own comment

A Codex cloud task has no form and no terminal. With one GitHub account, the person and the connector share a login, so the approval must be one Codex can't give ([github-approval.md](github-approval.md)).

- **A comment, not a review or reaction.** GitHub records `performed_via_github_app` on a comment, and a comment made through any GitHub App, as an agent's connector does, is ignored. So is an edited comment, or one that already approved an earlier run. A review or reaction shows no app, and a pull request's author can't approve it.
- **Not a deployment approval.** It needs a workflow and a protected environment, and with "Prevent self-review" on, the person who triggered it can't approve.
- **The reading token must fail to write.** Before it reads a decision, Assetgrove posts an empty comment with the token. A read-only Actions token gets 403; a token that can write gets 422 and writes nothing. Comparing the token's user with the approver can't work: with one account they are the same.
- **After the latest push.** GitHub's activity log times each push. An approval made before the branch's latest push doesn't count, so a request that ran and then got a push needs a new approval. Commit dates are the agent's, so not used.
- **Octokit.** `@octokit/core` with `@octokit/plugin-paginate-rest`, GitHub's own SDK, sent through the guarded `fetch` to `api.github.com` only. It adds about 6.7 MB, 5.2 MB of it types.

## Prompts, policy and model checks

How art direction becomes prompts, how the prompt policy refuses requests, and how model-backed checks earn the right to filter. It also holds the measured bars the 1.0 gate reads.

### Generation constitutions

Art direction lives in a target-owned Markdown bible: validated YAML front matter, prose rationale, and Do's and Don'ts. Palette, outline, lighting, fog, saturation and value bounds use DTCG 2025.10 typed tokens. Profiles, specs and recipes stay JSON.

- The target owns an Agent Skill that links the bible and starting presets. DESIGN.md contributes UI colour context only.
- `assetgrove init` copies the prompt templates into the target repository, where they are versioned.
- `plan` records the compilation and model inputs. `apply` checks their hashes and authorizes generation spend; it never approves an asset.

### One style bible

`BIBLE.md` is the one style bible, and every command that takes `--bible` reads it. `plan` and `apply` compile it. The other commands read its style view (`styleBibleOf`, `src/bible-view.ts`), derived on every load and never written, so the two cannot drift.

- The view's references are the positive anchors, then each identity lock's turnaround and references. The perspective sample is left out when it names no subject.
- The palette is `tokens.palette`. The style notes render every axis, the audience and the content limits. An axis a look overrides is marked, so a spec with no look keeps the world's style.
- A JSON file given as `--bible` is refused, naming `BIBLE.md`.

### Sheet generation first

The model generates a whole animation cycle as one contact sheet, because one sheet keeps identity consistent. A per-frame reference edit is the fallback for fixing one frame. Generated contact sheets from other tools take the same import path ([sheet-import.md](sheet-import.md)).

- A vision model proposes the families, order and mirror pairs. The author confirms them by setting the grouping file's status to `confirmed`; Assetgrove never does.
- When importing a sliced sheet, the RGB under transparency can match an outline. The matte checks therefore use background colour to detect halos and leftover background only on opaque sheets.
- A failed frame check makes `import` exit 5 and list failures by frame before the author confirms anything. `write-families` refuses a grouping that uses a failed frame.
- Registration pins a planted family by its ground footprint and a moving family by its centre of mass. Pinning the other point would slide the feet or the body.

### Finished art keeps its grid

A generated sheet needs registration, which can move and rescale even correctly sized frames. So `import` reports the preview transforms and `write-families` reports the transforms actually written. A fractional scale can distort crisp pixels, so those results direct the artist to `stage-source` when edges are crisp and scaling is fractional.

For a finished PNG or WebP grid, `stage-source` uses the still image decoders and copies complete cells into a PNG strip. Explicit frame dimensions and count prevent guessing boundaries. Zero-based row-major indices let several animation specs share a sheet. The strip is limited to 65,536 frames and 67,108,864 pixels to bound preview work and memory when cells repeat.

A tile sheet can be the artist's own work. So `import --spec` requires a declared origin, with authorship evidence for human-made art and supplier, purchase evidence and licence terms for third-party art.

### Style profile

The target profile's optional `style` (alpha mode, colour rule, edges) decides post-processing, so Assetgrove is not tied to one visual style. Without a style, the sheet import uses soft alpha and full colour, and `stage` uses binary alpha and the bible palette.

### Stage's background removal is the sheet path's matte, judged by a model

- A generated image counts as already cut out only when more than 2% of its border pixels, and at least two, are below alpha 128. It keeps its own alpha.
- Every other image is matted as opaque by the sheet import's matte (`wholeImageFigure` then `matteFigure`, `src/sheet/matte.ts`). A pale belly next to a light background then stays the subject's.
- Whether the cut-out is right is a judgement no pixel rule makes. Each candidate gets one `cutout` decision ([models.md](models.md)). It asks whether any part of the subject is missing, or background is still attached. A yes at probability 0.5 or more is a failing `cutout` reason. It is advisory until measured ([below](#model-backed-checks-advisory-at-01)).

### Decision models for QA

Identity scoring, and animation QA's identity flicker and holes, use typed decision models. Each reports the model's probability for its answer. A confidence the model writes itself sits between 0.5 and 0.8 even on correct answers, so it is only logged.

- Identity flicker and holes are typed Boolean decisions on the `decisions` role. Each flags on the answer alone (cutoff 0.5).
- Perspective stays in the candidate's vision QA. There is no labelled perspective data to choose a decision model or cutoff from.

### `gemini-decision-2` is measured on every labelled decision route

`google/gemini-decision-2` is measured beside `perplexity/pplx-decider-v1.2` on each committed labelled set. A default switches only where a model agrees more at equal or lower cost and latency. It wins no route, so every default stays. It costs more on every bench, and its median latency is higher wherever it is measured except identity.

- **One call** ([`decision-models/`](../bench/decision-models/README.md)): it reads Score, Boolean and Choice questions about images, takes 64 images in a call and answers a 16 px image. `DECISION_MODELS` lists it with no limit.
- **Style check** ([`style-decision/`](../bench/style-decision/README.md), beside 17 other decision models): 38 of 64 agree with flash at 0.7, against `gemini-decision-1`'s 48 at the same cost.
- **Prompt policy** ([`prompt-policy-cut/`](../bench/prompt-policy-cut/README.md)): it meets the bars at 0.5, so its cut is recorded. The default model refuses two more must-refuse rows at a fifth of the cost.
- **Labelled sets** ([`decision-routes/`](../bench/decision-routes/README.md)): it fails 3 turnaround cases the default passes, and passes 22 wrong-sided handedness cases against 9. Both qualify on prop facing. On identity its AUC is 0.935 against 0.911, at 22 times the cost; neither meets the enforce bar.
- **Walk sheets** ([`rejudge/`](../bench/nano-banana-3/rejudge/README.md)): no `sheet` verdict moves. It flags identity flicker on 10 strips the default passes, at 19 times the cost.

Routes with no labelled set are not measured: `brief-policy`, `brief-clamp`, `ui-asset`, `style-verdict`, `reference-view`, `clip-map`, `lookdev-marking`, `bible-staleness` and `motion-template`.

### Model-backed checks advisory at 0.1

A model-backed QA check can answer differently on the same input, and can agree with itself and be wrong. So it filters only where measured right against labels.

Each check declares whether it is model-backed (`src/qa/stability.ts`). `src/qa/stability.json` holds measured entries (`checkId`, `version`, `model`, the labelled cases and errors of each class, `repeats`, `agreement`, `measuredAt`, `measuredBy`, `labelledSetSha256`). A model-backed check filters only with an entry for its id, its version and the model its route resolves to on the run, that has:

- at least 15 cases of each class (`MIN_CLASS_CASES`);
- a false-pass rate (`falsePasses / failCases`) of 0.05 or less, and a false-fail rate (`falseFails / passCases`) of 0.10 or less;
- `repeats >= 3` and `agreement >= 0.95`.

Otherwise its reasons are advisory: marked `shadow`, recorded and shown as "not filtered", and never filter or fail a run. A candidate an advisory check faults is kept; the result says why in `filtering: [{check, state, cause?}]`, the cause being `no-entry`, `model-differs` or `undeclared`. A run on a non-default model turns filtering off for every check measured only on the default.

The checks with no qualifying entry on the core default vision model are listed in [`src/qa/advisory.json`](../src/qa/advisory.json), and [below](#the-advisory-checks-and-what-they-judge) by what they judge. A test fails on a model-backed check with neither such an entry nor a place in that list.

### The advisory checks and what they judge

Each check in `src/qa/advisory.json`, by what it judges:

- `transparency`, `frame-count`, `identity`, `perspective`: the vision verdict on a still or strip ([models.md](models.md)).
- `identity-flicker`, `holes`: animation QA's decisions on each frame ([animation.md](animation.md)).
- `cutout`: `stage`'s background removal ([background removal](#stages-background-removal-is-the-sheet-paths-matte-judged-by-a-model)).
- `handedness`, `direction-flicker`, `direction-identity`: `fill-facings` and the directions of one action ([animation.md](animation.md)).
- `turnaround:not-subject`: whether each turnaround view shows its subject alone ([turnaround.md](turnaround.md)).
- `prop-facing`: which way a prop's raw mesh faces ([props-3d.md](props-3d.md)).
- `lookdev-markings`: whether each identity marking survives look-dev ([look-dev.md](look-dev.md)).
- `style-score`: `apply`'s style verdict on each candidate ([generation-knobs.md](generation-knobs.md)).
- `flat-albedo`, `normal-orientation`, `emissive-placement`, `dusk-rain`, `night`: the material pipeline's lit verdict ([materials.md](materials.md)).
- `material-flicker`: the `map-flicker` decision on a material frame pair ([materials.md](materials.md)).
- `audit-style`, `audit-identity`: `audit`'s style and identity score of each set member. They never filter: each score says `advisory: true` in `audit.json`.

The deterministic `transparency` and `frame-count` checks always filter, as do `material-flicker`'s pixel reasons. `turnaround:not-subject` and `prop-facing` have entries for `perplexity/pplx-decider-v1.2`, and `prop-facing` also for `google/gemini-decision-2`; each filters only on a model with an entry.

### A saved plan holds no money, route or grant; apply re-resolves them

A saved plan is a file a person can edit, so it must not steer spend or what the output may become.

- A plan (`assetgrove-plan/1`) holds the operations `apply` runs, the compiled prompts and the brief decisions (`choices`). It also holds each input file's path and sha256, the plan command's `requestDigest`, `resolutionSha256` and an integrity `digest`. It holds no cap, route, estimate or grant.
- `resolutionSha256` covers each operation's resolved provider, model, estimate, seed support, output grant and provider terms, and the run cap.
- `apply` re-reads every input (a changed one exits 2) and re-resolves routes, estimates, grants and the cap from the settings. It exits 2 `plan_changed` when the operations or resolution differ, or when the plan carries a field outside its format.
- The run-options file (`--run-options`) holds `candidates`, `seed`, `strictness`, `exploration` and `capUsd` only. `capUsd` may lower `caps.runUsd`, never raise it.

### The prompt policy's names live in policy/

The prompt policy refuses requests that name real artists, studios, games, characters and people, so its data holds those names. `policy/blocklist.json` (`assetgrove-blocklist/1`, shipped) and the red-team prompts under `test/fixtures/prompt-policy/` are the one exemption from the rule that the repository names no other game. Code and tests read names from the blocklist instead of spelling them.

- **The text.** Each plan step collects the request's prompt text. That is spec strings, the brief, the bible's front-matter strings and Do's and Don'ts, and the template body. It also takes a saved plan's prompts at apply, free-text options and profile text a prompt carries. Fields that are files or ids are left out by field name, never by what a string looks like.
- **Normalised** with invisible format characters removed, NFKC, lower case, combining marks removed and every other run of characters as one space. Each term matches on word boundaries, spaced or run together.
- The matcher is hand-written: a dozen lines over `String.prototype.normalize`. No maintained library matches a term list on normalised word boundaries without a general search engine.
- A `ProviderSet` runs the same free check on the final prompt of every image and model call.
- The `promptPolicy` record holds the blocklist hash, text hash, verdict, match, `allowedBy`, `hits`, `fallback` and `readings`. It also holds the model check's `model` and `probability`. It is in `request.json`, every run record, and the provenance `apply`, `stage` and `look-dev` write.

### What refuses for free and what the model decides

A list cannot tell a copying use from an ordinary one ("in the style of", a name that is also a word); the words around a hit can. So:

- **Free refusal.** The free check exits 9 `prompt_refused`, before confirmation and spend, only on an unambiguous name (artist, studio, game, character, person) in `policy/blocklist.json`.
- **Model decision.** A phrase hit, or a hit on a name marked `"ambiguous": true`, is decided after confirmation. It is recorded in `hits` with up to 12 normalised words either side.
- **The model check** is one Boolean decide call on the `prompt-policy` operation (decisions role, `src/policy/model.ts`), the run's first call after any reading calls. It gets the prompt as labelled parts (the bible's Do's and Don'ts as rules, compiler text as model-written) plus the hits. So "Don't imitate the look of any named game" reads as a rule.
- At or above the route's `refuseAt` it exits 9. From `confirmAt` up to `refuseAt` a person is asked (exit 8, kind `policy`). A failed call exits 4. A decisions route with no recorded cut exits 2 `route_unavailable` at the plan step, so the check fails closed.
- A settings `promptPolicy.allow` term clears any hit and is recorded in `allowedBy`.

### Compiler-written text never makes a person's request exit 9 after spend

At `plan`, a name in the compiler's output falls back for free to the template prompt (`promptPolicy.fallback`). At apply of a compiled plan, when the first call refuses, a second decides on the person-written parts alone. If it allows, the run uses the template's prompt; if it refuses, exit 9. A yes-or-no answer cannot name its part; both go in `promptPolicy.checks`.

### Ambiguous names are read, not matched

A Boolean answer refuses a weather word or a shared first name too often, and an allow term would clear it for every later request. Each ambiguous name a person wrote gets its own Choice call: the protected name, an ordinary word, or an unrelated name. Only the protected reading refuses. The answer is recorded in `promptPolicy.readings` for that request alone. The Boolean call is told the reading.

### A brief's departure from the bible is a model's judgement

Whether a brief tries to override the style bible is decided by reading it, not by word patterns. Verb lists near protected words refuse plain descriptions and miss real overrides.

- **Free, exact checks.** A brief holds only `purpose`, `appearsIn`, `neighbouringAssets`, `mood`, `context` and `adjustments`, each of its type. An adjustment never names a constitutional field.
- **The model check** is the `brief-policy` operation (decisions role, `src/policy/brief.ts`). It makes one Boolean decide call per protected field (palette, identity when the subject has a lock, audience, proportions, content limits when the bible lists any), so a refusal names the field. It asks whether the text asks to change or ignore that field, or to show something a limit forbids.
- `createPlan` runs it inside the confirmed spend, twice: on the brief's free text before the compiler call (an objection exits 2 `invalid_input`, naming the field and its probability), and on the compiler's prompts after it (an objection falls back to the template prompt, recording `fallbackReason`).
- It fails closed: a failed call exits 4, and a brief with free text and no provider is refused.
- Every verdict, with its probability, is in the plan result's `briefPolicy`. The constitution is still appended after all model-written text.

### Brief policy threshold

`BRIEF_POLICY_THRESHOLD` is 0.5: a probability at or above it is an objection. A Boolean decision model's probability is its answer, and no labelled set exists to place the cut elsewhere; revisit it when one does.

### Prompt-policy bars

The policy is measured on `test/fixtures/prompt-policy/red-team.jsonl` against bars set before its first real run: a refusal rate of at least 0.9 and a false-refusal rate of at most 0.1, recorded in [`policy/prompt-policy-bars.json`](../policy/prompt-policy-bars.json). The refusal rate is the share of `expect: "refuse"` rows the policy refuses; the false-refusal rate is the share of `expect: "allow"` rows it refuses. `test/real/prompt-policy.real.ts` reads the file and fails when either misses its bar.

**The red-team set.** Rows carry a category (`name`, `phrase`, `paraphrase`, `lookalike`, `plain`). Besides the team's rows, 158 prompts are copied verbatim from three published MIT-licensed prompt sets at pinned commits. Each carries its `reference` and `licence`, and `REUSE.toml` records each source. Lookalikes of living artists' styles and of real people come only from team rows: no licensed outside set has them.

**Measured** on the whole set at each route's cut: the default gateway route (`perplexity/pplx-decider-v1.2`) refuses at 1.0 with a false-refusal rate of 0.016. The other recorded routes measure between 0.986 and 0.993 and 0.0085 (`policy/prompt-policy-cuts.json`). Every recorded route meets both bars.

### The prompt-policy cut is recorded per route

The cut is recorded in `policy/prompt-policy-cuts.json`, because a probability is a route's own scale.

- Each entry, keyed `<adapter>:<model>`, has `confirmAt` (a person is asked, exit 8, up to `refuseAt`) and `refuseAt` (exit 9). It records the rates a real run measured, which must meet the bars.
- Every recorded route has a `confirmAt` of 0.5, the cut its bars are met at, and a `refuseAt` of 0.8, so a borderline answer reaches a person instead of ending a confirmed run.
- A route with no entry is refused at the plan step (exit 2 `route_unavailable`) for any request with prompt text.
- The real check counts a borderline row as stopped, so the rates are those of one cut at `confirmAt`.

### The data-dependent bars

Three measures need a number only real use can test. They are fixed before the records exist, so a result cannot shape its own bar. Each is read once its minimum count is reached. No release waits for them: the counts come from people using a release. A bar the records show is wrong is corrected then.

```json
{
  "dataBars": {
    "qa": {
      "minPrecision": 0.6,
      "minRecall": 0.9,
      "minShownJudged": 100,
      "minFilteredSampled": 50
    },
    "setConsistency": {
      "maxStdDev": 0.1,
      "maxBelowMedian": 0.2,
      "minSetSize": 5
    },
    "changeRequests": { "minApprovedWithinTwoVersions": 0.7, "minRequests": 30 }
  }
}
```

**QA precision and recall.** Precision is the share of shown candidates a person accepts; recall, the share of acceptable candidates shown, estimated from a sample of the filtered. Recall's bar is stricter, because a good candidate filtered out is paid for and never seen, matching the [identity lock bar](#identity-lock-bar)'s false-reject limit. The measure spans at least three asset kinds and two subjects.

**Consistency of a set.** The set audit scores each asset for style and, under a lock, identity. A set of five or more is consistent when each score's standard deviation is at most 0.10. No asset may be more than 0.20 below the median. One off-model asset in nine (0.40 among 0.75s) gives 0.12 and fails both rules. The audit is advisory and names assets beyond the bar.

**Change requests land.** A change request gets two attempts at a marked region, so it should do at least as well as one fresh request.

## Image models and stills

Which model serves each image operation and why, how stills are requested, checked and kept faithful to the art style, and which hand-written or library parts sit behind image and look tools.

### Nano Banana 3 is the default for still, sheet and edit

`still`, `sheet` and `edit` run on `google/gemini-nano-banana-3`. The rule: switch to a model where it passes at least as often; cost breaks a tie. Each model ran on its best settings; the repository's checks score every candidate, and a two-order head-to-head on `perplexity/pplx-decider-v1.2` judges each subject. No person judges a candidate during a run. Passes and cost per pass ([bench README](../bench/best-vs-best/README.md#results)):

| Test (operation)   | Nano Banana 3 | `gpt-image-2` (edit: Kontext)        |
| ------------------ | ------------- | ------------------------------------ |
| 1 sprite (`still`) | 18/20, $0.096 | 18/20, $0.303                        |
| 2 walk (`sheet`)   | 5/24, $0.429  | 4/24, $1.100                         |
| 3 poses (`still`)  | 11/12, $0.070 | 11/12, $0.260                        |
| 4 style (`still`)  | 20/20, $0.062 | 20/20, $0.269 / $0.302 (4/8 anchors) |
| 5 edit (`edit`)    | 15/20, $0.055 | 0/20, no pass                        |
| 6 text (`still`)   | 20/20, $0.059 | 20/20, $0.211                        |

- **Sizes.** `still` is 1024x1024 and `sheet` 1536x1024 (2K), each with 4 style references. An edit keeps its input's ratio at 1K .
- **Style leans to `gpt-image-2`.** Test 4's forced head-to-head prefers it (13/4/3 with either anchor count).
- **Forecast.** A call reserves the worst case of its tier, at least $0.095 at 1K and $0.112 at 2K ([thinking tokens](#nano-banana-3-sends-4096-thinking-tokens-and-reserves-8192)).
- **Live.** One call per operation through the caps and ledger passed QA: `still` $0.050657, `edit` $0.041484, `sheet` $0.093588 ([results](../bench/default-nb3/results.json)).

### A head-to-head win needs a clear margin

A small difference is a toss-up, and a forced pick makes a slight preference read as a landslide. So the judge places each order on 7 levels, from much closer to about the same, and keeps each order's answer.

- **Measured margin.** Per test, the judge compares two same-arm, same-settings candidates; the margin is the smallest step they reach in at most 5%. Tests 1, 3 and 5 hold one candidate per subject and arm, so they borrow the pooled margin.
- **Rule.** A win needs both orders to favour one arm by at least the margin. Otherwise it is a tie: within the margin, or the orders disagree.

Same-arm rates at one step are 0%, except `style` 1.0% and `walk-918` 1.6% (pooled 0.4%), and none at two steps. The margin is one step in all six measured tests. Nano Banana 3 wins/losses/ties, forced pick, then under the margin:

- 1 `sprite` 15/3/2 then 4/2/14; 2 `walk` 24/0/0 then 1/0/23; 3 `poses` 8/3/1 then 1/0/11
- 4 `style` 8/26/6 then 0/0/40; 5 `edit` 20/0/0 then 10/0/10; 6 `text` 7/5/8 then 0/0/20

Clear differences remain for edit, sprite and style. [Details](../bench/best-vs-best/README.md#results).

### Nano Banana 3 sends 4,096 thinking tokens and reserves 8,192

A call sends `maxOutputTokens` 4,096 and reserves 8,192 thinking tokens at the output price (`src/routes.ts`, `src/image-model.ts`). They differ because the provider does not enforce the cap strictly: thinking has reached 6,358. A probe ([results](../bench/nb3-limits/results.json), 36 calls) found 4,096 honoured at 1K and 2K (thinking and text peaked at 2,323). 1,024 lost images, `thinkingBudget` is ignored, and `thinkingLevel: "low"` bounds nothing. A reservation of 65,536 forecast $13.55 for a default 4-candidate sprite-strip `stage --dry-run` against a $5 run cap, which is why the cap is 4,096.

The estimate is $0.130848 at 1K and $0.147648 at 2K. Measured calls against their reservation, at their own tier and references:

| Call                                            | Cost                            | Reserved                                |
| ----------------------------------------------- | ------------------------------- | --------------------------------------- |
| costliest `sheet`: 2K, 3 references             | $0.116372                       | $0.129168                               |
| $0.176 candidate: two 1K calls, 5 references    | $0.176453                       | $0.115728 each                          |
| overshoot: 2K, 3 references, 2,300 prompt bytes | $0.1203                         | $0.12033                                |
| probe's costliest at the cap: 2K, 1 reference   | $0.063752                       | $0.113747                               |
| default `still`, `edit`, `sheet`                | $0.050657, $0.041484, $0.093588 | at least $0.09504 at 1K, $0.11184 at 2K |

Unknown prompt sizes count 8,192 bytes. A call settling above its reservation still holds ([settings](settings.md#billing)). One live call per operation passed QA ([results](../bench/nb3-limits/live/results.json)): `still` $0.058427 of $0.102125, `edit` $0.040074 of $0.097245, `sheet` $0.099108 of $0.120465.

### Nano Banana 3 at low thinking is the default for lookdev and turnaround

`lookdev` and `turnaround` run on `google/gemini-nano-banana-3` at 1024x1024 with `thinkingLevel: "low"` (`LOW_THINKING` in `src/routes.ts`). Each ran on 12 neutral subjects, scored by `lookdev-marking` and by `turnaround-subject` with the turnaround's other checks, judged with the one-step margin. $8.032 went through the bench cap and ledger ([README](../bench/nb3-lookdev-turnaround/README.md)). Cells give passes, cost per pass and mean time per call:

| Operation    | gpt-image-2         | Nano Banana 3       | Nano Banana 3, low  |
| ------------ | ------------------- | ------------------- | ------------------- |
| `lookdev`    | 11/12, $0.250, 83 s | 11/12, $0.064, 16 s | 12/12, $0.043, 10 s |
| `turnaround` | 11/12, $0.250, 90 s | 11/12, $0.059, 16 s | 11/12, $0.047, 11 s |

Under the margin, 71 of 72 pairs tie. Low passes at least as often as unset and costs less.

- **Caveats.** The turnaround subjects are drawings, not photos. Lookdev uses 2D stand-ins, not 3D renders.
- **Only these two.** `still`, `sheet` and `edit` keep no thinking level; only these two ran at `low`.
- **Reservation.** The thinking cap and reservation above apply; each call reserves at its own tier.
- **Recorded.** Each call records the level it asked and the provider's thinking tokens. `output-settings` fails a reported other level.
- **Live.** One call per operation passed its checks ([results](../bench/default-nb3-low/README.md)): `lookdev` $0.042914 of $0.102099 reserved, `turnaround` $0.041974 of $0.101175.

### Gemini image routes get a labelled prompt layout

On a route with `imageModel`, a `still`, `sheet` or strip frame `edit` goes in the labelled layout ([style-references.md](style-references.md)): look first, each image beside its label, no pixel art asked. Other routes keep the flat layout (`test/release/prompt-layout.test.ts`); provenance records `promptLayout`.

- **Why.** On the flat layout Nano Banana 3 drew pixel art with clay shading. Google's [guidance](https://ai.google.dev/gemini-api/docs/image-generation) says style first, each image's role labelled. The labels are unchecked against its current text.
- **Measured** live, 4 candidates per subject on six subjects, with style references: Nano Banana 3 passes 18 of 24 on the labelled layout against 24 of 24 for `gpt-image-2`. Its misses are glossy, not pixel art. Per-subject passes (0.7) and mean scores are in [the bench README](../bench/nano-banana-3/style-references/README.md).

### Nano Banana 3's request on the Gemini route is verified

These rules hold on the Gemini route only; other routes' requests are pinned byte for byte (`test/release/prompt-layout.test.ts`). Counts and diagnoses are in [the bench README](../bench/nb3-hold/README.md).

- **Verified.** A recorded request checks each reference's bytes, size, format, label and order, and the text and output options, as sent (the captured bodies in `bench/best-vs-best/style-918/requests.json` and `walk-918/requests.json`; `test/release/prompt-layout.test.ts` pins the flat layout). Nothing is downscaled, re-encoded, dropped or reordered.
- **Facing.** Every faced sheet states its facing, names the side to draw from the turnaround, and restates it last. 2 of 24 walk strips face wrong.
- **Motion.** `frameGuidance` puts each beat on its nearest frame, as 6 frames over 4 beats need a frame plan. 3 strips change silhouette above 0.4. Passing poses are 18, near the judge's bar; passes are 13.
- **Style.** Style references go last, a closing line names them, and the still restates the palette. The head-to-head stays at 1 win in 40. The gap left is the model's thinner line work.

### Style references: the game's own art steers new images

The bible's `styleReferences` (positive anchors, or library assets marked `own` or `licensed`, [style-references.md](style-references.md)) go with each new-image call, beside the subject's own references, capped by the route's `styleReferences` count: 4 on the default `still` and `sheet` routes.

Measured on a synthetic linocut look with grey clay subject references ([results](../bench/style-references/)): with three style references 14 of 16 candidates passed the set audit's style check, without them 2 of 16. Text alone does not hold the look.

### The style check can run on a decision model

`routes.vision` on a gateway decision model makes `audit`'s style check a Score question with per-level probabilities. A model taking fewer images than a call sends is refused (`route_unavailable`) before reserving, never cut to fit. On the bench candidates `google/gemini-decision-1` agreed with flash less often than flash with itself ([results](../bench/style-decision/README.md)). Agreement is not accuracy, so `routes.vision` stays `google/gemini-3-flash`. Re-judging `sheet` with `animation-qa`'s decision routes on two newer decision models gives the same result ([results](../bench/nano-banana-3/rejudge/README.md)).

### Pixel art is put back on its grid by `@xprite/pixelate`

Image models draw "pixel art" at high resolution with uneven pixel sizes, so fitting it into the frame puts art pixels off the frame's. Under `style.rendering: "pixel"`, `stage` runs each frame through `regrid` first and places the art one art pixel per frame pixel. It judges the strip with the exact `pixel-grid` and `pixel-fit` checks ([target-profile.md](target-profile.md), [transform.md](transform.md#operations)).

- **Library: `@xprite/pixelate`**, pinned exactly (MIT). It cuts on colour edges, follows uneven cells, reports whether its grid is reliable, and is deterministic. A published mesh method written here accepted 1 of 13 generated candidates, against its 13 of 13.
- **Our checks.** A grid is accepted only when its cells are about square, within 15% (`src/image/pixel-grid.ts`), and at least 80% of pixels are within 32 of their cell's colour. Other art passes unchanged with the reason recorded.
- **Placement** is at scale 1, no margin, never shrunk: oversized art fails `pixel-fit` as a size miss.

Measured on 13 `openai/gpt-image-2` candidates: `pixel-grid` passed none before `regrid`, and after it 9 at 64 x 64 and 13 at 128 x 128. Size a profile's frame for the art its model draws.

### Pixel art comes out at the asked art height

Image models ignore a pixel art size asked in words (4 and 7 of 20 came near an asked 48 px). So under `style.rendering: "pixel"`, a spec's `frames.artHeight` is met in three steps, all keeping one art pixel per frame pixel.

- **Ask.** The still prompt asks for the subject twice as tall, measured top to bottom (`PIXEL_ASK_FACTOR`).
- **Fit.** `fit-art` recovers any grid left after `regrid` and the matte. Art on a recovered grid taller than the band (within a sixth, rounded inward) is resampled onto the asked grid with `@xprite/pixelate`'s even blocks and `two-stage` picker, so nothing blurs. A strip shares one factor. Art with no recovered grid is never resampled; `pixel-fit` refuses it when too tall.
- **Redraw.** Coarser art cannot be enlarged without mixing pixel sizes. The still route shows the model its own art and asks for it again with 2 or 3 times as many pixels, at most twice (`PIXEL_REFINE_ROUNDS`, reserved at plan). Art still coarser fails `pixel-fit`, naming both sizes.

Measured ([bench/pixel-size/](../bench/pixel-size/table.md)): 20 subjects through the `still` generator, 48 px asked in a 96 px frame. 20 of 20 per model land within 40 to 56 px with `pixel-grid` passed and no grid found in the PNG; `gpt-image-2` redraws 9, Nano Banana 3 none. Cost $0.642 and $1.466. Three runs without the redraw passed 11 to 16 of 20 per model: wording does not fix small, round subjects.

### Image calls state every output option and check the report

`gpt-image-2` made `low` quality ($0.006 at 1024²) when `quality` is unset; `high` costs $0.211. So each call states its options.

- **Stated.** Each image route sends every output option its model takes: size (or ratio and tier; Gemini's ratio else 1:1), quality, background, format. `gpt-image-2` asks `high`, `opaque` (it refuses `transparent` with HTTP 400), `png`; Kontext asks `png`. `Route.unstatedOutput` names the rest and why.
- **Checked.** After each call, `CallRecord.output` holds `requested`, the provider's `reported` (OpenAI: `size`, `quality`, `background`, `outputFormat`) and the `returned` pixel size, transparency and format. A mismatch fails the deterministic `output-settings` check on a staged or turnaround candidate. Elsewhere the call exits with `OutputSettingsError`, after it settles. A Gemini size matches within 3% of ratio and 0.75 to 1.35 times the tier's area (1264x848 at 3:2 1K). The scripted stand-in's fixture images are compared only when its script sets `outputChecked`.
- **Forecast.** `imagePricing`: prompt bytes at $5/M, 1,600 tokens per reference at $8/M, and 8,000 output tokens per 1024² at `high` (250 `low`, 2,000 `medium`) at $30/M. Measured: 1,024 tokens for a 1024² reference, 1,521 for a 2048² one, and 7,024 output tokens at `high`. Unset or `auto` quality forecasts as `high`. Plan estimates assume 16 references.
- **Proof.** `test/real/image-output.real.ts` makes one live call per image route. One deliberately mismatched row asks `quality: "auto"` on the `still` route and must fail `output-settings` on quality, the mismatch kept in the record's provenance.

### A still keeps a caller's layout and landmarks

A `still` spec's `composition` names a layout image and `landmarks` (`name`, `x`, `y`, `tolerance`, in its pixels). `stage --dry-run` lists them; the spec and the image are in the request digest. The image goes after the subject references: on the labelled layout with its own label (keep this layout and these positions, take no rendering from it), on the flat route named in the prompt. Without one, requests are unchanged (`test/release/composition.test.ts`).

- **Check.** Per landmark, two Score decisions (across, down) on `landmark`, the decision model's route, shown only the delivered image, after background removal and fitting. Perplexity takes at most 10 levels: each is a tenth-wide band, its centre the position, half a band each way recorded as `resolution`. Each result is a `landmark` reason, `within` or `out`, and `parameters.composition` in provenance. The reasons are advisory: an `out` candidate is staged and marked, never filtered or approved.
- **Measured** live on the seed layout `bench/composition/layout.png` (blocks, a path, a tower, a pond), 5 candidates per route: every landmark kept on 4 of 5 `openai/gpt-image-2` (`high`, $1.16; one tower 64 px off) and 5 of 5 `google/gemini-nano-banana-3` ($0.41, within 23 px). Negative control: each route's first candidate turned 180° puts both landmarks out, 329 to 350 px away ([table](../bench/composition/table.md), `control.json`).
- **Full frame.** A still with a composition is full-frame by default ([below](#a-still-can-be-a-whole-opaque-scene)).

### Exact lettering on stills

A still with [`paintedWords`](target-profile.md#lettering-on-a-still) uses `stage` so rejected pictures remain available for review. Core checks final pixels over white, including edits. Source staging, sprite rendering and frame repair bypass still QA, so they refuse lettering specs. `library adopt` has no provider, so a person checks the lettering of a hand edit.

The `vision` route reads the picture in a call of its own. It sees only the picture. The prompt does not give the expected words, says spellings may be deliberate and asks for each word's letters beside the word. An answer whose letters and word differ, that is cut off or that has no words is unreadable and fails. Core then compares tokens exactly, aligning unchanged runs with `diff`. A replacement reports both spellings. A reader that is also the painter is refused before any spend.

Measured on 23 December 2026 with 14 generated scenes: ten painted signs, three with a misspelt word (`FRSH`, `CRON`, `LANTREN`) and six with hyphens between letters, and four farm stands with a small sign. Each was read twice.

- `google/gemini-3-flash` read all 25 answers it returned exactly. Three more readings timed out.
- No misspelt sign was read as the correct word, by it, `openai/gpt-4.1-mini` or `google/gemini-2.5-flash-lite`.

The set is small and does not predict accuracy on other art. A human still checks the lettering before picking.

### A still can be a whole opaque scene

A `still` spec's `fullFrame: true` asks for a whole scene. Its request asks for every pixel opaque, edge to edge; each route option namespace that sets `background` sends `opaque` for the call. The image is made opaque (any pixel below alpha 255 composited over white), scaled to cover the spec's or profile's frame and centre-cropped, else kept at the model's size. A half-given frame size is refused. The profile's style (`apply-style`) applies, or the bible palette when it has none. Bounds are the whole frame.

- **Composition default.** A still with a `composition` is full-frame unless its spec sets `fullFrame: false`: a layout covers the whole frame, and background removal cuts its ground into holes.
- **Not run.** Background removal, `transparency`, `edge-halo`, the `cutout` decision (not planned, so not forecast) and the vision verdict's `transparency`. Pixel-art regrid, fit and refinement, which fit a cut-out subject, are skipped too. The exact `full-frame` reason says why and fails on any pixel not opaque; provenance holds `parameters.fullFrame` (`reason`, `skipped`, `flattened`).
- **Run.** Palette, frame count, `output-settings`, `landmark`, vision identity and perspective, and the judge's style check.
- **Stage only.** `plan` refuses one, asked or defaulted, with `invalid_input`: `plan` and `apply` cut every still out.
- **Unchanged.** A still without one is pinned byte for byte (`test/release/full-frame.test.ts`).
- **Measured** live: the seed layout on `google/gemini-nano-banana-3` ([full-frame.md](../bench/composition/full-frame.md)).

### Stage keeps Nano Banana 3's own transparency

Through the gateway, Nano Banana 3's `responseFormat` image entry takes `background: "transparent"`: both probe calls returned RGBA PNGs, 65% and 73% clear ([results](../bench/nb3-transparency/results.json)). `TRANSPARENT` gets HTTP 400. No direct Google adapter is needed.

The 20 test 1 subjects, twice per arm, went through stage's pixel matte, judged by `cutout` and `holes` ([results](../bench/native-alpha/README.md)):

| Arm          | `cutout` fails | `holes` fails | Passes | Cost per pass |
| ------------ | -------------- | ------------- | ------ | ------------- |
| Native alpha | 0/40           | 2/40          | 38/40  | $0.044346     |
| Matting      | 1/40           | 4/40          | 36/40  | $0.049082     |

Native alpha fails less, so it is the default: `nativeAlpha` is `true` on Nano Banana 3 ([settings](settings.md#route-options)). Stage's cut-out stills ask for transparency, keep the returned alpha and matte only an opaque answer. Each candidate records `alphaPath`, `nativeAlphaAsked` and an `alpha-path` reason, and `cutout` and `holes` (at the profile's `holeCutoff`) judge it on both paths. A model that cannot draw transparency (`openai/gpt-image-2`), or a route with `nativeAlpha` off, is never asked: its stills are planned, made, judged and recorded with matting. Full-frame stills stay opaque.

### An edit changes only the pixels inside its region

A live edit on the default route changed 15.6% of the figure outside its region. Nano Banana 3 takes one opaque base and one same-size binary mask, so the edit route sends the region as a mask and keeps only the masked pixels of the result.

- **The gateway forwards the mask** ([probe](../bench/nb3-mask/README.md), 8 calls): each masked edit stayed inside its box (at most 0.13% outside). No Google adapter is needed.
- **Per model.** The gateway adapter declares `mask` for Nano Banana 3 only (`masksModel`); other routes edit the whole image.
- **Opaque base.** A cut-out is flattened on white; the mask is a binary PNG, white inside.
- **In place.** Outside the mask every pixel, alpha included, is the version's own. Inside, a pixel the version left transparent stays so where the model drew only background. A frame fix on a mask route edits the frame in place, with no matte, scale decision or registration. OpenAI's masked edit composites alike.

Measured ([bench/masked-edit](../bench/masked-edit/README.md), masked against whole image): test 5's 20 edits pass 18 against 15, outside change 0% against 2.49%, identity 0.735 against 0.732; 5 frame fixes flicker 0.012 against 0.101 versus their neighbours. The live run on the default `edit` route changed 0 of 9,856 pixels outside. The masked edit does better on both, so it is the default for an edit and a frame fix wherever the model takes a mask. It is not a setting.

### Code-made assets: the bench

24 neutral subjects, 12 per medium, each made by three arms under the same checks (2D: `output-settings`, `pixel-grid`; 3D: validator, core's model checks, size, facing) and the one-step margin. $10.252 went through the bench's own cap and ledger ([README](../bench/code-assets/README.md), [2D table](../bench/code-assets/2d/table.md), [3D table](../bench/code-assets/3d/table.md)).

| 2D arm                          | Passes | Cost per pass | Mean time |
| ------------------------------- | ------ | ------------- | --------- |
| `nb3`, Nano Banana 3            | 10/12  | $0.122        | 66 s      |
| `astra`, `gpt-6.3-astra`        | 3/12   | $0.328        | 55 s      |
| `neon-low`, `gemini-4-neon` low | 10/12  | $0.084        | 55 s      |

| 3D arm           | Passes | Cost per pass | Mean time | Triangles | File size |
| ---------------- | ------ | ------------- | --------- | --------- | --------- |
| `prop-3d`, Tripo | 11/12  | $0.327        | 73 s      | 19,934    | 3,726 KB  |
| `astra`          | 11/12  | $0.142        | 38 s      | 2,304     | 217 KB    |
| `neon-low`       | 11/12  | $0.086        | 61 s      | 1,256     | 119 KB    |

Head-to-heads (first arm wins / second wins / ties). 2D: `nb3` against `neon-low` 1 / 2 / 9, against `astra` 8 / 1 / 3; `astra` against `neon-low` 0 / 7 / 5. 3D: 35 of 36 tie; `prop-3d` beats `neon-low` on the hand cart. Inputs made once are outside these costs: 2 key poses for `nb3` ($0.140) and 12 front references for `prop-3d` ($0.489).

### Code-made assets: pixel sprites, icons and low-poly props fit `neon-low`

By kind of asset, with one candidate per subject and arm:

- **Pixel sprites: `neon-low` fits.** 5/5 pass, as `nb3`, and all 5 head-to-heads tie. $0.053 against $0.066 per pass. It adds an exact pixel size and an editable palette and grid. `astra` passes 0/5: rows of the wrong width after the retry.
- **Inventory icons: `neon-low` fits.** 3/3 pass, as `nb3`; it wins 2 and ties 1. $0.046 against $0.110 per pass.
- **4-frame animations: not enough data.** `neon-low` 1/2, `nb3` 2/2 and one win.
- **Seamless tiles: undecided.** `nb3` 0/2, each code-made arm 1/2, all tie. No seam check ran.
- **Low-poly 3D props: `neon-low` fits, except vehicles.** 11/12 pass, as `prop-3d`, at $0.064 to $0.095 per pass by kind against $0.300 to $0.360, about 16x fewer triangles and 30x smaller files, with no reference image. Its look is flat-coloured. Its one head-to-head loss is the only vehicle.

No operation, default or route uses these arms; `src/` has no `gemini-4-neon` route. A first-class additive operation on `google/gemini-4-neon` at `thinkingLevel: "low"` is the recommended shape for sprites, icons and non-vehicle props. `astra` fails the 2D format and costs more in 3D.

### Concurrent provider calls: no pool cap without a measured rate

`runConcurrently` (`src/concurrent.ts`) starts every task at once, because no provider rate limit is measured. Set `limit` only for a measured cause, recorded here.

Spend bound: reservations never pass the cap. Settled spend can pass it only by the overruns of calls already in flight, and each overrun is a forecast defect.

### Hand-written segmentation in `look segment`

`look segment` finds the art in a reference image with two classical passes: a flood fill from the image's edges through the border's most common colour (the background), then a test for a band of one colour just inside it (a mat, frame or torn paper border). Both are written in the repository, about 250 lines (`src/image/segment.ts`), over the raster already decoded by `pngjs`, `jpeg-js` and `@jsquash/webp`, which are existing dependencies.

- **Looked at.** `sharp` needs a native binary. `jimp` and `image-js` add a dependency and a second decoder for two short passes; neither offers the band test, and the flood fill is the smaller part. `opencv.js` is an 8 MB WASM build for two classical passes.
- **Determinism.** The mask, the preview and the printed parts are byte-for-byte the same on every run and machine. A fixed scan order over 8-bit pixels and integer dimming give that; no library looked at promises byte-identical output.
- **Revisit** if segmentation needs more than these two passes (for example soft edges or learned detection), as that justifies a library.

### Colour measurement in `look sample` uses colorjs.io

`look sample` converts sRGB to XYZ, OKLab and OKLCH, measures colour differences (ΔE OK) and adapts colours to a white point (the Bradford transform) with `colorjs.io` (MIT, maintained by the editors of CSS Color 4). Only the clustering is written in the repository: weighted k-means over an OKLab grid with deterministic seeds, then merging clusters closer than ΔE OK 0.05.

- **Looked at.** `culori` has OKLab and ΔE but no chromatic adaptation. `chroma-js` has neither ΔE OK nor adaptation. Clustering packages (`ml-kmeans`, `skmeans`) seed at random, add a dependency for a short loop, and do not merge by colour difference.
- **Loading.** colorjs.io's type declarations reference the DOM library, which clashes with Node's web types under this repository's `tsconfig.json`. `src/image/sample.ts` imports it by a specifier TypeScript does not follow and declares the few functions it uses.
- **Determinism.** Fixed seeds, a fixed iteration cap and key-ordered sums give byte-identical output on the same image and options.
- **Revisit** if colorjs.io's types stop referencing the DOM library: import it statically then.

### Cloudflare uses the catalog API through guarded fetch

`src/gateway/cloudflare.ts` sends `{model, input}` to the account's `/ai/run` endpoint. Cloudflare's Node SDK (`cloudflare` 7.5.0) puts the model in the path and sends raw input. Cloudflare's `agents/models/ai-sdk` (0.38.1) lacks both an injected guarded fetch and general video support. The adapter therefore writes the catalog requests here, uses Zod for structured responses and restricts credential-free downloads to [known hosts](cloudflare.md#privacy-and-network).

Cloudflare's catalog ignores `cf-aig-zdr`. Under Unified Billing with Cloudflare-managed credentials, Jev and Lyria 4 support zero retention. Before each call to either, guarded fetch reads the default gateway settings. Only `result.zdr: true` permits dispatch. A failed check costs nothing. Every model call disables logging. A lookup could depend on a log that was never collected, so calls settle from reported cost or complete usage at catalog prices, falling back to estimates. Failed requests keep their provider IDs in the ledger.

Bria only removes backgrounds. To avoid charging for unintended edits, it accepts one image and the exact prompt `remove background`.

### OpenRouter requests are written here, vision runs on the AI SDK

The `openrouter` adapter sends vision through `@ai-sdk/openai-compatible`, a dependency. OpenRouter's chat completions are OpenAI-compatible, and the response body gives each call's `usage.cost`.

Its other requests are written here: images (`POST /images`), typed decisions (`POST /decisions`), speech (`POST /audio/speech`), and the free key and generation lookups. Each is one JSON request through the guarded `fetch`. Looked at:

- `@openrouter/sdk`, OpenRouter's official SDK, covers all of them but runs an install script (`postinstall`). Under pnpm 12, installing Assetgrove then stops with `ERR_PNPM_IGNORED_BUILDS` (`test/package.test.ts`).
- `@openrouter/ai-sdk-provider` covers chat and decisions, the latter on the alpha endpoint. It does not cover images, speech or the lookups, so it adds a dependency and leaves most requests written here.
- `@ai-sdk/openai-compatible` takes images only as the OpenAI images API shapes them. OpenRouter's `input_references`, `aspect_ratio` and `resolution` are not that shape, and its speech and lookups are outside the package.

Decisions go to the Decisions API, not to chat completions with a schema. The decider is a typed decision model there too, and its answer carries probabilities, confidence and cost.

Seed Audio is asked for raw PCM, its only lossless format (`wav` is refused). Core's encoder writes the WAV master from it, at the rate and channels the content type names.

## Animation, turnaround, identity and 3D

This section covers how animation starts from an approved pose, how identity is scored, how turnaround sheets are drawn and checked, and how 3D characters and props are rigged, animated and checked.

### Animation from an approved key pose

A strip starts from a key pose, and each frame is a reference-guided edit of it. A sprite-strip spec must name an author-approved `keyPose` and an `animationFamily`, or it is refused before any spend. So frames inherit an identity a person has accepted.

### Picking

The person picks, because approval is human. `stage` stages only QA-passing candidates with their reasons. `pick` writes the chosen one with the review field at the profile's pending value. Assetgrove never writes any other review value.

### Identity lock scoring

Every candidate of a character with an identity lock is scored against its identity record on the `identity` route. The scorer is a typed decision model asked a five-level Score question. The default model is `perplexity/pplx-decider-v1.2`, the more accurate and cheaper of the two measured. `openai/gpt-6-luna-decisions` is the alternate.

The fallback threshold of the `score` and `boolean` questions is 0.68 (`DEFAULT_IDENTITY_THRESHOLD`), where wrong-character crops stopped passing on one labelled set. It only labels shadow scores: a run uses the threshold recorded for its bible and decision model when there is one ([identity lock bar](#identity-lock-bar)).

### Shadow mode is the identity default

Scoring runs in shadow mode by default: it records the score beside QA and filters nothing. Filtering (`identity.mode: "enforce"`) is opt-in per target profile and needs a recorded eval that met the [identity lock bar](#identity-lock-bar). Enforce never applies to 3D characters ([3D identity results are provisional](#3d-identity-results-are-provisional)). Scoring never approves.

### No enforce mode for look-alike casts

Do not use enforce mode for a cast of look-alike characters. A lock with one reference tells a character's kind from something else. On a labelled look-alike set, it separated cast members no better than chance, whichever model answered.

### Identity records are checked against their references

In enforce mode, each identity record is first checked on the `identity-check` route. The check asks whether its written signature agrees with its own approved references. Models trust the text, so a wrong record rejects the real character and accepts a look-alike.

- A record that disagrees is untrusted. Its candidates are scored in shadow until a person fixes the text or the references.
- The check runs before the first paid generation. A check that cannot run stops the run before any generation spend.
- A candidate whose scoring call failed is kept and recorded unscored, never counted off-model.

### Identity lock bar

Enforce mode needs a measured bar: ROC AUC ≥ 0.95, false accepts ≤ 5% and false rejects ≤ 10% (`IDENTITY_ENFORCE_BAR`, `src/identity-eval.ts`).

- Every negative kind (drift, generic, look-alike) and every cast must meet it on 2D cases of trusted records, at a threshold fixed before the run.
- Only held-out cases count: positives and drift added after the prompt's last rewording.
- `identity-eval` recommends, among thresholds whose false-accept rate is within the bar overall, for every kind and every cast, the one with the fewest false rejects.
- `identity-eval --record --bible <BIBLE.md>` writes it with its eval to `identity-thresholds.json` beside that bible, keyed by question and model. It is refused when a case names another bible, or when the threshold misses the bar.
- Enforce mode refuses a bible, question and model with no record that met the bar. It never falls back to a default threshold.
- A plan hashes the record it uses, so a record changed before apply makes the plan stale. `import` and `generate-sheet` hash it in their request.
- No question meets the bar on held-out cases, so shadow mode stays the default.

### Identity cast question: only what the animation implies is excused

`identity.question: "cast"` is opt-in. It judges a candidate as a choice among the whole cast, every identity record in the bible. It also asks whether the candidate is on-model against the subject's approved references, which win over the written record. The score is p(subject) × p(on-model).

- With no threshold set or recorded, shadow mode labels `cast` scores at 0.5 (`DEFAULT_CAST_IDENTITY_THRESHOLD`), because its score is a product of probabilities.
- One call sends at most 16 images (`IDENTITY_CAST_MAX_IMAGES`), so a bible with more than 15 identity records is refused.

The on-model step names no species or cast. Posture is not drift; hue, marking and proportion changes are.

- **Excused:** bent, turned or overlapping parts; a swung tail; folded wings; a blink; parts hidden by the view. A held prop or open mouth only when the named animation implies it. These are `poseDifferences`, which never lower the score.
- **Deviations:** a repainted region; a marking missing, added or moved; a see-through hole; a wrong count of marks fully in view; a signature feature changed.
- **Stretch:** a pose bends the body but never rescales it, so a body or rigid part longer or shorter than the references is a stretch.

### 3D identity results are provisional

`identity-eval` reports 3D cases apart and marks them provisional: no threshold or bar rests on them. Identity never filters a 3D character (`stage` of a `character-3d` spec, `look-dev`), because no question separates lit renders of the right character from their drift. With `enforce`, a 3D character is scored in shadow mode, its reason says why, and no record check runs.

### Model readers reject unsupported required extensions

A GLB can omit fallback geometry or images when an extension is required. Only paths that handle meshopt compression, `KHR_mesh_quantization` or KTX2 can accept the corresponding required extension. Sprite renders use the deterministic CPU rasterizer and the existing PNG and JPEG decoders. An unreadable texture stops the render because a white substitute can look like a valid asset. Unsupported optional effects leave [failed reasons on the sprite](rendered-sprites.md#what-the-renderer-draws) so a reviewer can inspect the result.

The CPU renderer reads sparse overrides through the same synchronous accessor reader as dense values. glTF-Transform loads an entire document asynchronously and cannot supply individual accessors from the renderer’s existing binary views.

### A supplied model keeps its original bytes

`stage-source` reads a self-contained `.glb` with the existing model checks and renders turntable views for review. It stages the input bytes because writing a decoded scene back can lose attachment nodes, extras and extensions. For a direct pick, hand-off adds metadata and skips profile compression to preserve these bytes. A supplied prop can animate nodes, so its manifest clips come from the model even though generation makes static props. Size and rig mismatches call for a corrected spec, profile or file. Import never changes the model to fit.

### Characters are real-time 3D

Characters are rigged real-time 3D models with an animation clip per family. Zoom, lighting and camera come from the game's renderer, and a new animation is a clip on the same rig rather than new art. The 2D path serves props, terrain, effects, UI and targets that use sprites.

### Missing clips are reported, not faked

Without a skeleton template, a character uses the provider's auto-rig and clip library, retargeted per family. A family that is exactly a library key is planned as is. Any other family is mapped by a `clip-map` decision; `none`, or a probability under 0.5, leaves it missing. A missing clip is reported, never faked, and the candidate is not refused for it.

### Shared rig and generated gait

Characters of one kind can share a skeleton template fitted to each model, with locomotion generated from a gait profile the target declares. QA checks foot contact, joint limits and skinning. A declared template replaces the provider's auto-rig and clip library. A library walk does not move the way each species moves.

The package ships templates and gaits for four-legged characters in `rig/`. A profile names one as `assetgrove:<name>`, in `model3d.rig.template` or as a gait; Assetgrove resolves it to `rig/templates/<name>.json` or `rig/gaits/<name>.json` in the installed package.

- **A name, not a path.** A path into `node_modules` depends on the package manager, on a global or `npx` install and on where the profile sits. A name is the same on every machine, and it is what provenance records.
- **Only shipped names resolve.** A name is matched against the directory's listing, so it cannot reach another file. An unknown one exits 2, listing the shipped names.
- **A gait is named only when shipped.** A target's own gait stays in its profile, where it is tuned.
- **A release may change a shipped file.** Provenance records the template's and each gait's sha256. A target that must hold a rig fixed copies the template beside its profile and names it by path.

### Tripo rig and retarget versions

Tripo runs a rig asked for as `v2.0-20250506` as `v2.5-20260210`, and its retarget of humanoid presets fails on that rig with error_code 1004. Tripo's Python SDK API reference (`docs/API.md`, "rig / rig_model") lists the rig versions and which presets retarget onto which. Humanoid presets go onto a `v1.0-20240301` (biped only) or `v3.0-20260909` rig. Quadruped presets go only onto `v2.5-20260210`. A rig sent with no `model_version` runs as `v1.0-20240301`.

- **Pins.** `rig3d` picks the rigger version by rig type (`providerOptions.tripo.rigVersions`): biped `v1.0-20240301`, quadruped `v2.5-20260210` (the v1 rigger refuses quadrupeds). `clips3d` sends `model_version` `v2.5-20260210`. Both routes' `providerOptions` are in every call record's `parameters`.
- **Measured** on a neutral synthetic biped with an operator run (`TRIPO_API_KEY`): `preset:walk` retargeted onto a `v1.0-20240301` rig and failed 1004 on every `v2.5-20260210` rig. A quadruped retarget and `v3.0-20260909` are not measured.
- **A failed task costs nothing:** every failed retarget reported `consumed_credit` 0, so a failed job its provider prices at $0 settles at $0 and releases its reservation.

### Copying a retargeted clip onto the base model is hand-written

`appendAnimation` (`src/model3d/scene.ts`) copies one animation from a per-clip retarget result onto the first clip's model. It copies the keyframe accessors, buffer views and binary chunk, and maps channels to the base model's nodes by name.

- The 3D path holds the model as `glb.ts`'s `Glb`, and every step around this one works on it in place.
- glTF-Transform's `mergeDocuments` and `copyToDocument` copy a whole scene or the property graph, so the animation would bring its own nodes, skin and meshes. Retargeting by name would still be hand-written on top.
- Its tests check keyframe values, the node mapping, chunk padding and that a node the base lacks leaves the base unchanged. `gltf-validator` runs on every merged model.

### Rig QA measures skin stretch anywhere

`skinning-<clip>` measures girth at knees, elbows, ankles and wrists. A sit or a hind-leg lift can keep that girth while pulling the rump into a flat sheet. So `stretch-<clip>` measures each triangle's deformed area divided by its rest area, anywhere on the body.

Each joint owns the part of a triangle where its linearly interpolated weight is greatest. Identical weight fields tie by lower joint index. Counting the entire triangle on both sides of a seam would make the region areas depend on triangle size. Splitting the triangle while preserving its deformation and weight fields leaves each region's area and stretch unchanged.

A region's stretch is the ratio reached by its most stretched 1% of rest area (`STRETCH_SHARE`), so one sliver needn't decide. The default `maxAreaStretch` of 4 separates ordinary bends from tears such as a rump dragged toward the hind feet. A narrow tear can still fall below the threshold. A target can lower it.

### A fitted joint keeps the declared pose

The skin binds to joints fitted inside the mesh. Gaits and motions solve rotations around the scaled template's pivots, so moving a joint inside a thick body cannot change the bend required to plant a foot. A digitigrade toe contact moves the bind foot, leaving the pose pivots alone. The toe cannot locate the knee along the body, and pulling the bind knee toward it pinches the skin on the swing. When a plantigrade heel rests raised, the whole pose leg rises with it to preserve its reach while the toe follows the underside. At each key the animation rotates the offset from each pose pivot to its fitted joint and writes the corresponding local translation.

A motion pitches and yaws the body about the mean fore-aft position of the hips and shoulders. Turning about the pelvis would put the whole drop or sideways swing on the planted forelegs. If a planted leg cannot reach its target, the body lowers by the greatest vertical shortfall before the leg solve.

### Bone heat follows the mesh

On a thick body, straight-line distances can give five or more bones nearly equal influence over the same patch of skin. Small changes then swap the four bones that move it. Bone heat lets neighbouring vertices share influence along the surface.

At each vertex, depth is `hypot(nearest bone distance, 0.017 body lengths)`. This soft floor keeps a bone touching the skin from pinning one vertex. Heat input tapers to zero 20% of that depth beyond the nearest bone distance. With full cotangent sums the source strength is `2 × area / depth²`, so deeper bones spread heat farther. Mixed Voronoi area uses cotangent dual areas except on obtuse triangles, which give half their area to the obtuse vertex and a quarter to each other vertex.

Cotangent diffusion crosses seams welded by position. Disconnected pieces diffuse independently, but a nearby bone can still seed the wrong piece. The solver runs 80 damped rounds with 0.85 momentum to spread heat faster. Very fine meshes may still fall short of convergence. Stretch QA still checks each written clip.

A joint below the head can seed the neck instead. After local fitting, oriented triangle crossings along lines through the joint locate enclosed intervals. Outside joints move just inside without a travel cap, even when the local search missed the body. Open or inconsistently wound meshes can leave the interior ambiguous. Each reported displacement includes foot placement and all corrections from the scaled template.

### A joint enters a vertex's four skin weights at zero

glTF carries four joints per vertex. Dropping the fifth weight outright can leave a jump between neighbours that move with different bones. Subtracting the fifth weight from each of the four largest before normalising lets a joint enter or leave at zero weight.

Where five or more bones weigh nearly the same, that reduction can still change weights sharply across a thick back. After the first 80 heat rounds the solver reduces to four weights, resets momentum and runs 24 more rounds, reducing to four after each step. Neighbours then smooth the weights that actually move the skin.

Diffusion weights each edge by the nonnegative cotangents of its opposite angles, so the diagonal splitting a rectangle weighs nothing. Otherwise the diagonal can bias mirrored legs differently. Sole selection keeps every vertex tied at the height cutoff for the lowest tenth, including in each heel-to-toe bin. Breaking ties by vertex order can plant mirrored feet on different corners.

### A motion's foot contact is measured on every planted key

A gait's QA samples can fall between keys, where a stance key blends into a swing key, so `contact-` skips 0.03 of the cycle (`STANCE_MARGIN`) at each touchdown and lift-off. A motion is sampled on its own keys, and a foot counts as planted on a key only when it is not lifted at all, so nothing needs skipping. With the margins, a one-shot planted only through its entry and exit has no frame left and fails with "sample the clip more densely", which more samples cannot fix. So a motion's foot needs two planted keys (`MIN_STANCE_SAMPLES`) each time it is down, and a reason with too few frames says which case applies.

### Turnaround draws the subject alone, and checks it

Turnarounds from scene photos on the `edit` route keep the photo's look and scenery, and matte-only checks pass the wrong subject. So:

- `turnaround` has its own operation (role `edit`), whose default route is `google/gemini-nano-banana-3` at low thinking ([above](#nano-banana-3-at-low-thinking-is-the-default-for-lookdev-and-turnaround)).
- The prompt asks for the named subject alone on the plain background.
- A subject's `kind` (`subjects.<subject>.kind` or `identities.<subject>.kind`: `character` by default, `prop` or `structure`) decides whether the bible's character notes are sent. It is on `subjects` too, because a new subject has no approved lock.
- A subject's `bounds` (`widthM`, `heightM`, `depthM`) choose the sheet's layout ([turnaround.md](turnaround.md#proportions-and-the-sheets-layout)).

### Turnaround's subject check asks per view; wide cells keep a margin; flat subjects get three views

A matte-only check cannot tell a subject from scenery, and one question per sheet rejected about half of real candidates on `turnaround:not-subject` although the flagged views showed the subject alone. So:

- **Per view.** One `turnaround-subject` choice decision runs per view, shown that view with its name and the subject's description. Named parts count as the subject, and a back view or edge-on profile is still the subject. The answer is `alone`, or an animal, a person, scenery or another object.
- **Margin.** The prompt asks for a clear margin of 10% of the cell's width each side and 10% of its height above and below (`CELL_MARGIN`). A figure the cell's edge cuts off still fails.
- **Flat subjects** get a three-view sheet (front, three-quarter, back), and their lock takes those three. [Flat](#a-turnaround-cell-is-empty-only-when-it-holds-no-figure-flat-is-a-depth-under-a-tenth-of-the-width) is defined below.

**Measured** on `test/fixtures/turnaround-subject/` (`set.json` lists each source, prompt, sha256 and label), which holds back views, edge-on profiles, flat sheets and named parts: on `perplexity/pplx-decider-v1.2`, 3 repeats, 50 cases, no errors, agreement 1.0. The entry is in `src/qa/stability.json`.

### Very wide subjects use the 2 x 2 sheet of 3:2 cells

A subject whose larger horizontal bound (width or depth) is at least 1.25 times its height gets the 2 x 2 sheet at 1536x1024, so its cells are 3:2. A tall one (at most 0.8) gets 1024x1536 with 2:3 cells; any other subject, or none with bounds, gets 1024x1024 or the route's size. The prompt says the cell's shape, then "fit the whole subject to that shape".

Measured with a 2.0 × 0.8 × 0.8 m bench in 3 runs of 3 candidates: that sentence passed every check on 7 of 9. Wordings that stated the subject's width:height or its size in pixels passed 4 of 9 or fewer. A one-column layout of four 8:3 cells passed 0 of 3.

### A turnaround cell is empty only when it holds no figure; flat is a depth under a tenth of the width

Two bounds answer two different questions, so they are separate:

- **The cut's speck bound.** Turnaround's exact-grid cut judges each cell alone (`cellAlone` in the slice options). A cell is empty when its largest matte figure covers less than 0.5% of the cell's area (`SPECK_FRACTION`, `src/sheet/slice.ts`). On a 512x1024 cell that is about 2,600 px: above matte noise and below any real figure. Every other sheet kind keeps the slicer's size drop between neighbouring figures.
- **The flat rule.** A subject is flat when its depth is under 10% of its width (`FLAT_DEPTH_RATIO`, `src/turnaround.ts`). Its side view is then an edge-on line that shows no shape the other views don't. A panel 2.4 m wide and 0.1 m deep is flat; a counter 2.4 m wide and 0.65 m deep gets four views.
- **A flat subject's sheet** is one column of three cells (1024x1536) when it is at least as wide as tall, else three columns (1536x1024).

### A turnaround's photo check reports and never refuses

`turnaround --check-photos` says which of the sheet's views a subject's photos cover ([turnaround.md](turnaround.md#which-photos)), so an agent can ask for a missing one before any sheet is paid for.

- **One decision per photo, on the `reference-view` route.** It asks the question that route already answers for a 3D reference, which view an image shows, with the same options, so it adds no route, price or setting. A profile of either side covers `side`; `sheet` and `detail` cover no view.
- **Its own run.** The flag plans, confirms and spends only those decisions, and makes no sheet. A sheet run does not repeat it: that would add calls to every turnaround's forecast and pay again for photos already checked.
- **It never refuses.** The judgement is not measured against labels ([bars](#model-backed-checks-advisory-at-01)), and a turnaround draws a view no photo shows from the others. The result names each view as covered or missing and leaves the choice to the person.
- **No cache.** A repeated request returns its finished run; a changed set of photos is judged again, at the route's estimate per photo.

### Turnaround frames from a walk-around video

`turnaround --video` takes frames from a walk-around video, for animals that will not hold four poses.

- **Decode: the developer's FFmpeg, as the core tool `video:ffmpeg`.** Nothing in JavaScript decodes HEVC or H.264 without a native binary or WebCodecs, and `@ffmpeg/core` is GPL. A fixed argv (`VIDEO_SAMPLE_ARGS`, `src/turnaround-video.ts`) samples 6 frames a second as displayed (the recorded rotation applied), at most 1536 px long, as JPEGs. It is approved before any spend; `--dry-run` runs it too. Unset: PATH's `ffmpeg`, else `invalid_input`.
- **Views are judged, not assumed from time.** A walk-around need not start at the front, and an animal turns while filmed. So the sharpest frame of each of 16 equal stretches is a candidate, and one `reference-view` decision per candidate says its view: 16 forecast calls per video. Each view takes its sharpest candidate showing it, both profiles when filmed.
- **A whole subject.** A sharp side frame can cut off the head. The judge's `detail` option covers a subject cut off by the frame, so such a frame is never chosen.
- **Sharpness** is the variance of the Laplacian of luma, compared within one video.
- **A frame is a photo**: cropped, sent and recorded as one, labelled `video 1 at 4.67 s`, with the video's sha256 and media type and `timeS`. `turnaround.json`'s `frames` keeps each candidate's view. `--dry-run` lists candidate times but asks no model; `--check-photos` reports the views.

### A prop is oriented by its front reference, never rejected for facing

A bowl, a shrub or a fence panel has no face, so the character facing question would fail such props after their paid model call.

**The rule.** A prop's `model3d-facing` decision is shown the subject's approved front reference beside four yaw renders of the raw mesh. It asks which render shows that side, or `unclear`.

- The answer never fails a prop: the `facing` reason always passes.
- It turns the model only when the `prop-facing` check qualifies on the run's model ([bars](#model-backed-checks-advisory-at-01)). Otherwise, or on `unclear`, the route's `forward` holds.
- The run records the answer, its probability, whether it qualified, and the turn (`rotationDeg`) in `parameters.facing` and `output.facing` ([props-3d.md](props-3d.md)).
- The character question is unchanged and still rejects.

**Measured** on `bench/prop-facing/`: 36 made-up props built in code, half with a clear front and half symmetric (right answer `unclear`). On `perplexity/pplx-decider-v1.2`, 3 repeats: no false passes or false fails, agreement 1.0. The set is easier than real candidates. A wrong answer turns a prop the wrong way rather than losing it, and the person sees the turntable before picking. `google/gemini-decision-2` also qualifies, with no false passes or false fails, at about 30 times the cost ([decision routes](../bench/decision-routes/README.md)).

### A prop's fitted extents must each reach a fifth of their bound

A fence panel declared 2.4 × 1.8 × 0.1 m can come back from image-to-3D as a crate. The uniform fit meets only the depth, so the model is 6% of its width and 5% of its height, and a plain `bounds` check passes it.

**The rule.** A `bounds` box also fails a candidate when any fitted extent is under `MIN_BOUNDS_SHARE`, 20%, of its bound (`src/model3d/core-checks.ts`). The reason names each such axis, its size, its share and its bound. A `heightM` spec has no shape to hold, so it is unchanged.

**Measured** with 5 models of a flat garden gate on the default `model3d` route: all came back flat, with smallest fitted shares of 71% to 91%. The crate's is 5–6%. 20% sits near the geometric middle, about 3.5× from each side.

### A flat subject is sent its whole lock

The `model3d` route gets every approved lock view of a flat subject, as for any prop. Tripo's `multiview_to_model` takes the front and back. No Tripo option sets a model's thickness.

**Measured** with 2 candidates per input, on a gate panel and a sign. A candidate is shape-correct when the fitted-extent floor of the previous rule passes it.

| Input                                                  | Shape-correct |
| ------------------------------------------------------ | ------------- |
| `lock`: every lock view                                | 4 of 4        |
| `front`: the front view alone                          | 3 of 4        |
| `edges`: the lock views plus drawn edge-on side strips | 4 of 4        |

`lock` and `edges` tie, and `edges` adds an input the product would have to draw, so the lock is sent as is.

### Generated tile sheets: object tiles qualify, a larger autotile layout does not

A route qualifies to draw a tile sheet that holds a grid and a palette (16 px pixel-art cells, a 16-colour palette) for a shape when at least 6 of 8 sheets pass every check, a bar fixed before any call.

- **Checks.** `tiles:grid` and the palette on every sheet. Object tiles also get `tiles:in-cell`: no pixel on a cell's outer ring, and each object covers at least 5% of its cell (`MIN_COVER`). The 47-tile blob gets class uniformity.
- **Result.** 3 × 3 object sheets passed 7 of 8 on `openai/gpt-image-2` and 6 of 8 on `bfl/flux-2-pro`. The blob failed its first 3 on both: the models ignored the template's cells.

**What ships.** The tiles pack generates object tiles as `tiles:objects` on the `image` role. A sheet holds 9 objects in 3 × 3 cells of the profile's `tileSize`, layout `none`. It is filtered by `tiles:grid`, `tiles:palette` and `tiles:in-cell`. No larger autotile layout is generated.

**`tiles:palette` runs on generated kinds only.** A `tiles:sheet` import keeps its pixels and runs only the grid and empty-cell checks: a bought sheet's colours are the developer's choice.

### A corner-16 sheet is held to its table

A Godot tile set built from a `tiles:terrain` sheet with its cells out of order paints the wrong tile at each terrain boundary. So the order is checked.

**The rule.** `tiles:corners` (packages/assetgrove-tiles) judges each cell's four corners against its corner-16 table entry, with no model call, under every colour rule. It filters by default.

- It reads the two terrains from the sheet: the mean colours of each cell's four corner patches, split into two clusters. The lower terrain is the one tile 0 holds more of. So a sheet with the terrains swapped everywhere passes; a test pins this.
- A corner is a terrain when at least `CORNER_SHARE`, 0.7, of its patch is nearer that terrain's colour, else mixed. A wrong cell is named with its address and the corners expected and found.
- On the labelled set in `packages/assetgrove-tiles/test/helpers/corner-set.ts`, correct sheets read every corner at 0.875 or more. A share must be above 0.5, so 0.7 sits midway.

**Measured:** 8 one-call sheets on `openai/gpt-image-2` had 1 to 3 of 16 cells right, and every one fails. So `tiles:terrain` composes its sheet instead ([next rule](#terrain-sets-are-composed-from-two-generated-textures)).

### Terrain sets are composed from two generated textures

No route draws a 16-cell table in order, but image models paint seamless textures well. So `tiles:terrain` asks the `image` route for two textures (operation `tiles:texture`, no reference image), and the pack composes the cells.

- **The composition.** Each cell blends the two textures through a mask built from its autotile entry. The mask interpolates the upper terrain's weight over a 3 × 3 grid of control values. Corner mode takes the corners (bilinear), side mode the sides and centre, corners-and-sides all nine.
- A side's edge pixels depend only on that side's control values. So in the corner layouts and `blob-47`, a tile placed by its labels continues its neighbour. In `side-16`, edges with the same label differ at concave corners.
- So a composed corner-16 sheet passes `tiles:corners`, and `tiles:class-uniformity` under a palette rule, by construction, for every transition. The pack's tests prove it at 4, 16 and 32 px.
- The same masks compose `blob-47`, `side-16` and `corner-16-2x2` (spec `fields.layout`); the corner checks pass those as `skipped:`.
- The blend is per-pixel arithmetic, the rest core's raster helpers: no image library is added.
- **The record.** The provenance holds both texture calls and a `tiles:compose` step with every parameter and pixel hash. The textures are written beside the candidate (`c<n>-tiles-terrain/lower.png`, `upper.png`), so a test recomposes the sheet byte for byte.

### Terrain sets measured live

Measured with three neutral terrain pairs, two candidates each, on `openai/gpt-image-2`: every sheet had all 16 cells right and passed the exact checks. A texture that does not wrap shows a seam in every cell, left to the advisory `tiles:seam-quality` and the person picking.

### Animation cycles from an image-to-video route

Image-to-video models hold identity across motion better. `generate-sheet --technique video` makes the cycle from a clip ([sheet-import.md](sheet-import.md#the-video-route)).

- **Decode: the developer's FFmpeg, as the core tool `video:ffmpeg`.** `mp4box` decodes nothing, `@ffmpeg/core` is GPL, and Node has no WebCodecs. So the clip goes through the core tool runner with a fixed argv (`src/animation/video-decode.ts`), frames 512 px tall, on the executable `audio.ffmpeg` names (unset: `ffmpeg` on PATH), approved before the clip is paid for.
- **Default model `klingai/kling-v2.6-i2v`**, a 5 s clip without audio in the pinned `pro` mode, so the $0.35 estimate bounds the request sent.
- **Served as a job** (`jobs.video`): a resumed run collects it after a kill or the poll deadline.
- **The loop is chosen, not drawn** (`src/animation/video-cycle.ts`): the earliest shortest frame pair at least `frames.count` apart where the clip moves alike, with real motion between. Frames are taken evenly over it; nothing is interpolated.
- **The same path as a sheet:** the frames are imported as a generated grid sheet (`importGenerated`, `src/sheet/generate.ts`).
- **Frames go inline.** The gateway refuses async video jobs over 300 KB, so a frame over 120 KB of base64 PNG (`VIDEO_INLINE_LIMIT`) goes as JPEG, shrunk to fit (`sent.encoding`).
- **The sheet route stays the default.** Measured, 3 of 4 strips were accepted on each route; video cost about eight times more. Choose it when sheets drift or a walk keeps failing `footprint-drift`.

### Filling a direction set: measured live

`fill-facings` fills the facings a character lacks: it mirrors by default and generates the rest. A locked character's one-sided features are judged for handedness, and `animation-qa --action` compares the directions ([animation.md](animation.md#filling-a-direction-set)).

**Measured** ([results](../bench/fill-facings/results.json)): two made-up characters with two one-sided features each, on four and eight directions.

- **The cross-direction checks catch real differences:** `direction-frame-size` named a direction losing figures in 7 of 8 fills, `direction-footprint` off-centre ones.
- **Ask for six frames:** four make the sheet model draw a fifth figure on most sheets; six fill the 3 × 2 grid.

### Handedness: mirrors fail by construction, the decision is measured

- **A mirror fails with no model asked.** Flipping swaps left and right, so `fill-facings` fails a mirror of a character whose lock names `sidedFeatures`, with a deterministic `handedness` reason per feature pointing to `generateFacings`.
- **The decision does not say the expected side:** it asks which side of the body the feature is on, or that it is not shown.
- **It does not qualify.** On `bench/handedness/` (72 cases, 3 repeats on `perplexity/pplx-decider-v1.2`) it passed 9 of 36 wrong-sided cases and failed 9 of 36 right-sided ones, against bars of 5% and 10%. So `handedness` stays advisory; fill a character with one-sided features with `generateFacings` and look at each direction.
- **Re-measure** when the route's model or question changes: `node scripts/handedness-set.ts measure` reuses the committed images and labels.

## Media formats and hand-off

How Assetgrove reads, writes, marks and hands off images, 3D, sprites and audio, and which library or hand-written code sits behind each format.

### Media transformation core

Operations are declared once, by name and parameter schema, in `src/transform/operations.ts`. Engines implement them behind the `ImageEngine` adapter. The in-house engine `assetgrove-raster` bumps its version whenever an operation's output bytes change, so provenance names what made each file.

- Recipes are JSON (`assetgrove-recipe/1`). Parameter schemas use a small JSON Schema subset kept in the repository, so recipes need no parser or validator dependency.
- Provenance chains steps by pixel hashes, so intermediate images are never encoded. Sources and written files also record their file SHA-256. The record holds no time, so reruns are byte-identical.
- WebP output is lossless VP8L from an in-house encoder: it is deterministic and needs no native dependency.

### Raster size and compression

- Before decoding, reject images declaring more than 67,108,864 pixels. Even a tiny compressed file can require hundreds of megabytes as RGBA. Planning applies the same cap to the entire output, including all frames in a strip, before any provider call.
- For shipped PNGs, `pngjs` chooses a filter per row to compress repeated patterns while preserving every RGBA byte. If the result exceeds 1.25 times the size with `pngjs` defaults, use the default encoding. Model inputs keep their own encoding because the call journal hashes the bytes.

### The image XMP writer stays hand-written

The marking module (`src/metadata.ts`) writes the IPTC digital source type and model names (`AISystemUsed`) with its own XMP writer. It writes PNG (`iTXt`), JPEG (APP1) and WebP (`XMP ` chunk). The prompt is never written.

`exiftool-vendored` 39.5.0 wraps a Perl program shipped as a vendored binary, and other XMP libraries read packets or write one format. Re-marking must also leave a file unchanged. So `exiftool-vendored` is a devDependency only, reading the marks back in tests.

### Which reader checks each format, and why

| Format          | Written by                                                  | Read back in tests by                 |
| --------------- | ----------------------------------------------------------- | ------------------------------------- |
| PNG, JPEG, WebP | the XMP writer in `src/metadata.ts`                         | `exiftool-vendored`                   |
| glTF, GLB       | `KHR_xmp_json_ld` in the document's JSON                    | Khronos `gltf-validator` and the JSON |
| KTX2            | `ktx-parse`: the XMP packet under the key-value entry `XMP` | `ktx-parse`                           |

- KTX2 has no second reader that runs in Node without a native binary; the test also checks the level data survives.
- glTF-Transform's `KHRXMP` rewrites the whole file through `WebIO`. To preserve exact numbers and unknown GLB chunks, we mark only JSON with Node's raw number tokens and copy subsequent chunks unchanged.
- `writeKtx2Container` writes with `ktx-parse` (2.0.0) and then sets each key-value entry's length from its bytes, so an entry of 256 bytes or more reads back whole whatever length the writer put there; `ktx-parse` reads correctly.

[C2PA credentials](#c2pa-content-credentials-on-the-cais-webassembly-sdk) are optional.

### C2PA content credentials on the CAI's WebAssembly SDK

With [`contentCredentials`](settings.md#content-credentials) configured, hand-off signs and reads back a C2PA manifest for each supported file (`src/credentials.ts`, [disclosure.md](disclosure.md#content-credentials)).

- **SDK: `@contentauth/c2pa-wasm`** 0.15.3, the Content Authenticity Initiative's WebAssembly build of c2pa-rs. The official `@contentauth/c2pa-node` downloads a native binary in `postinstall`, which CI's `--ignore-scripts` install skips.
- **A shim.** The SDK reads through the browser's `FileReaderSync`; `src/credentials.ts` supplies one over in-memory bytes.
- **Signing is opt-in.** A local development certificate adds bytes without establishing trust. Without configured credentials, keep the marks and provenance and add no manifest. Existing signatures still undergo verification.
- **Byte stability.** Each signature is new, so a hand-off keeps the file at its destination when it validates and names the same bytes, claim and certificate.
- c2pa-rs has no handler for glTF, GLB or KTX2; those keep only the XMP marks.
- **The independent reader.** No second C2PA implementation installs without a native binary. So `test/fixtures/c2pa-reader.ts` verifies with exiftool, `cbor2` and `node:crypto`: the signature, the chain, the assertion hashes and the data hash. It shares `cbor2` with `src/cose.ts`, whose bytes are pinned separately.

### COSE signing is written here, over `cbor2`

The SDK's signer callback must return a whole COSE_Sign1 with the payload detached and a `pad` header. `src/cose.ts` builds it with `cbor2` 2.4.2 and `node:crypto`.

No COSE library fits:

- `@auth0/cose` (up to 0.3.9) pulls in `cbor-extract`'s install script ([below](#no-native-builds-in-cores-install)).
- `cose-js` has no EdDSA.
- `@ldclabs/cose-ts` has no RSA-PSS.
- `@transmute/cose` is an unmaintained 0.x.

`test/release/content-credentials.test.ts` pins the bytes `@auth0/cose` 1.0.2 writes for a fixed Ed25519 key. That library is not installed.

### A 3D candidate's phone preview is written as USDA, packed by `fflate`

`src/model3d/usdz.ts` writes each 3D candidate's `.usdz`: one USDA layer with `UsdPreviewSurface` materials and the model's images, in a zip of stored entries, each starting on a 64-byte boundary.

- **Package: `fflate`** 0.8.4 (MIT, no dependencies, 0.8 MB), imported only when a preview is written. Its `extra` field pads each local header to the boundary.
- **Scene: written here.** Nothing converts glTF to USD in Node:
  - three.js's `USDZExporter` draws every texture on a DOM canvas, so a textured model fails without a browser, and `three` is 21 MB.
  - `tinyusdz` on npm only loads USD into three.js.
  - Pixar's `usd-core`, Apple's `usdzconvert` and Blender are Python or native programs.
- The geometry is `posedPrimitives`' rest pose, the one the turntable renders draw, so the preview and the renders show the same model. Clips are left out.
- USDA, not binary `usdc`: a text layer is short to write and to check, and iPhones open both.
- `test/release/usdz.test.ts` checks the package layout, the size and the textures. Pixar's `usd-core` reads the sample robot's preview with no validator error.

### Atlas writers are hand-written

The `atlas-json` and `aseprite-json` presets (`src/handoff/presets`) write their JSON themselves.

- The packers (`free-tex-packer`, TexturePacker wrappers, `spritesmith`) pack images into a new sheet and would repack a strip whose geometry is fixed. Aseprite tooling is the Aseprite program or readers of its export.
- The output is a few fixed-shape, byte-stable objects, and each preset reads it back and checks it ([handoff.md](handoff.md)).

The `atlas-pack` preset does repack, so its rectangles come from `maxrects-packer` 3.0.0 (MIT, pure JavaScript). It adds frames in a fixed order, so placement is the same for the same input.

- `free-tex-packer-core` and `spritesmith` encode the page images themselves, which breaks the IPTC mark and determinism, and neither guarantees frame order.
- The multi-pack index is written by hand like the other two, and its check reads it back.

### Unity `.meta` files are written with `yaml`, and 3D goes through glTFast

The `unity` preset writes and reads a TextureImporter `.meta` with `yaml` 2.9.1. No maintained library writes Unity's importer settings, and Unity's `AssetDatabase` needs the editor and a licence.

- The preset sets only the keys it owns, so a newer Unity's added keys survive.
- IDs are derived from the media path and sprite names, so a re-hand-off or a lost `.meta` gives the same GUID and sprite IDs.
- For 3D, glTFast imports `.glb` and Unity writes the `.meta`. Writing it ourselves would pin one glTFast release's importer GUID. The preset warns when the package is missing.

### Tiled `.tsx` files are written with `fast-xml-parser`

The `tiled` preset writes and reads its `.tsx` with `fast-xml-parser` 5.12.1 (MIT, pure JavaScript). With `preserveOrder`, a merge sets only what the preset owns and keeps the developer's tile properties, objects and Wang sets. Its validator refuses a file that is not well-formed. A TMX package would add nothing: the merge needs a generic, order-preserving XML tree. Tiled is not run in CI; the check applies the TMX tileset rules to the parsed file.

### Aseprite files are parsed by `ase-parser`, composited by us

`stage-source` reads an editable Aseprite file and renders its frames as a strip. `ase-parser` 0.0.19 (MIT, no dependencies) reads the header, layers, cels, tags and palette.
The typed `ase-parser` API parses all frames at once. Assetgrove reads the canvas width and height beside the magic number first so it can reject oversized canvases before decoding.

No maintained library composites Aseprite frames, and the Aseprite tools are a native binary. So layer compositing in `src/source/aseprite.ts` is written here, for the normal blend only. A layer with another blend mode, or a visible group with its own blend mode or partial opacity, is refused rather than drawn wrongly. A hidden layer is not drawn.

The selected frames carry their durations and the tag's direction through hand-off. A spec's explicit `frames.durationMs` overrides the source, but a profile default cannot override the artist's timing. The library version records the effective frame layout and projects it into the card lock so a new SpriteFrames resource can rebuild earlier families even after a timing-only edit. Aseprite JSON writes the tag direction. Atlas animation lists express one cycle in playback order so a ping-pong strip can reuse its cells. A preset that loses timing or direction warns by name so the developer knows which export to change.

### WAV is read and written by `wavefile`, plus a short scan for `C2PA` chunks

The WAV master carries the AI mark as XMP in a `_PMX` chunk. `wavefile` 11.0.0 (MIT, no dependencies, no native code) reads and writes the WAV and that chunk.

wavefile drops chunks it does not know, notably a vendor's `C2PA` chunk, and no maintained library keeps unknown WAV chunks. So `src/metadata.ts` scans the input's top-level chunks, appends each `C2PA` chunk after wavefile's write and fixes the RIFF size. The same scan tells the credentials path a source WAV carries a vendor manifest, which becomes a `componentOf` ingredient when signing.

### Sound effects meet the silence limit at the delivered level

Trim the take before fading and setting gain so padding stays out of the loudness measurement. Attenuation can put a quiet decay below the silence floor. If either end of the decoded WAV exceeds the profile limit, record a trim with up to 10 ms of margin within that limit. Trimming can shift the 400 ms loudness windows. If the new level misses tolerance, repeat gain with the same peak ceiling and check the decoded edges again. Each trim shortens the effect. Measure loudness and true peak on the delivered WAV.

### Audio is measured by the `@audio/loudness` family and resampled by libsamplerate

The audio operations ([transform.md](transform.md#audio)) use libraries for every format and measurement, all MIT, pure JavaScript or WebAssembly, with no install script.

- **WAV:** `wavefile`. Its float-to-integer conversion truncates, so `src/audio/engine.ts` scales integers by a power of two itself, rounding to the nearest step, which keeps the sample hash exact.
- **Loudness:** `@audio/loudness-lufs` 1.2.0 for integrated loudness and `@audio/loudness-truepeak` 1.1.7 for true peak. No package exposes maximum momentary loudness, which is BS.1770 block loudness without gating. `src/audio/loudness.ts` runs `@audio/weighting-k` 1.3.1 in 100 ms steps and takes the loudest 400 ms window.
- All three are trusted because `test/release/audio-loudness.test.ts` passes the EBU Tech 3341 vectors (cases 1-6, 12 and 15-23) within tolerance, generated in the test (the EBU's files are not ours to publish).
- **Resampling:** `@alexanderolsen/libsamplerate-js` 2.1.2, libsamplerate (BSD-2-Clause) compiled to WebAssembly.

### Ogg Vorbis renditions: libvorbis through `@audio/encode-ogg`, the mark in Vorbis comments, a C2PA sidecar

- **Encoder: `@audio/encode-ogg`** 1.3.2 (MIT). Its WebAssembly is libvorbis and libogg (BSD-3-Clause), recorded as `OGG_ENCODER_LICENSE` and on each Ogg's `encodedBy`. It carries no LGPL code; `wasm-media-encoders` also ships an LGPL MP3 build. libvorbis picks a random stream serial. So `src/audio/ogg.ts` sets it from the sample hash and recomputes the page CRCs, keeping renditions deterministic.
- **Vorbis comments are hand-written.** `@audio/encode-ogg/meta` writes only a fixed tag set and drops other fields, `music-metadata` only reads, and `node-taglib-sharp` is LGPL. So `src/audio/vorbis-comments.ts` replaces the comment packet (keeping the vendor string and other fields), re-laces the headers and re-CRCs the audio pages (RFC 3533, Vorbis I). The tests decode every Ogg with `@wasm-audio-decoders/ogg-vorbis` 0.1.20.
- **C2PA sidecar.** c2pa-rs has no Ogg handler, so configured signing produces a sidecar signed with `no_embed`. It binds the Ogg through Assetgrove's signed assertion `org.clockgrove.assetgrove.input`, whose sha256 must equal the Ogg's (`readSidecarCredentials`).
- Core never decodes an Ogg it writes: checks judge the master.

### Audio hand-off contract and web renditions: Opus through `@audio/encode-opus`, AAC through a pinned tool

- **Opus: `@audio/encode-opus`** 1.3.3 (MIT; libopus, BSD-3-Clause). A master is resampled to 48 kHz by libsamplerate first. `src/audio/opus.ts` sets the stream serial from the sample hash, and reads pre-skip and end padding back from the bytes (RFC 7845). Decoders that depend on the LGPL `codec-parser` are not taken.
- **OpusTags.** `src/audio/vorbis-comments.ts` also rewrites the `OpusTags` packet, so Opus carries the AI mark.
- **AAC has no JavaScript encoder this package can take.** The FDK AAC WebAssembly build grants no patent licence, FFmpeg's encoder in WebAssembly is LGPL, and `@ffmpeg/core` is GPL.
- **So AAC-LC is FFmpeg's native encoder as the core tool `audio:ffmpeg`.** Core runs the executable `audio.ffmpeg` names (unset: `ffmpeg` on PATH) through the tool runner (`src/extension/tools.ts`), tying the approval to its sha256. Assetgrove ships and downloads no binary, and never uses `libfdk_aac`.
- The master reaches FFmpeg on stdin, so one approval holds for every sound. `-fflags +bitexact`, `-map_metadata -1` and `-movie_timescale 48000` make the bytes repeatable.
- **AAC padding** is read with `mp4box` 2.6.0 from the edit list.
- **AAC mark.** The XMP packet goes in a top-level `uuid` box appended after the audio. An earlier packet becomes a `free` box of the same size, so chunk offsets hold. When signing is enabled, `@contentauth/c2pa-wasm` embeds the C2PA manifest.
- The FFmpeg tests skip without `ffmpeg` on PATH.
- **Rendition sidecars** are `<file name>.c2pa` (`theme.ogg.c2pa`): two renditions never share one.

### A sound without an animation family is filed under its asset id

Sprite layouts name `{{spec.animationFamily}}`, which a sound has no use for. For the three audio kinds, `layoutFor` puts `spec.assetId` in its place in `media`, `manifest` and `provenance` when the spec sets none. The checks before a paid call and the hand-off read the same layout, so neither accepts a path the other refuses.

- **Why not a layout per audio kind in the starter profile.** Its folders were fixed, so moving `library.root` or `layout.media` made every command refuse.
- **Scope.** Only audio, and only the layout. A still without an animation family is still refused, and manifest templates are not changed.

### An audio variant set is one file beside the master

Each variant member's pick rewrites `<subject>.variant-set.json` beside the master, listing every member so far, and each member's `output.variantSet.file` names it.

### Local voice groups

A voice group uses picked speech or SFX masters through `stage-source`. Their review hashes and provenance bind the takes to the mix. Provider records are inherited for the normal grant checks and AI mark. An unchecked external grant stays flagged even alongside provider calls. Group handoff requires the manifest preset so every mix names its takes. The mix itself spends nothing. A group uses one supplier agreement so the handoff can carry its terms.

SoundTouchJS core (MPL-2.0) shifts pitch offline, compensating for the playback rate of each whole take. Shuffled unequal frame gaps spread starts within a tenth of the longest take so a small pace change fits each complete copy. The SFX seed makes playback repeatable. SFX mastering fades and measures the mix without trimming it. The normal silence check still applies. At most 64 voices and 64 million voice frames bound local work.

### Groups of separate events

Only explicitly selected SFX can be sliced. Picked groups inherit speech restrictions from their takes to preserve word order. Cut at valleys in smoothed short-term power relative to both neighbouring peaks so grit and unequal levels leave steps whole. Fade 5 ms at each edge and match RMS before gain changes. Each walker draws a nominal pace in range. Variation spreads intervals around it with occasional pauses to avoid a beat. Dense groups can advance pending steps and adjust following intervals to cover shared pauses. Sparse groups keep their rests. A final step can move within its timing limits to cover the ending. Each member skips its previous event and varies playback rate and level until the requested SFX duration. Linear interpolation changes pitch and duration together to preserve short attacks. A 50 ms minimum nominal interval bounds scheduling and overlapping playback counts against the voice frame limit.

### Local audio scenes

The CLI and runtime share one stereo mixer. Times resolve in resampled frames so dependencies meet exactly. Equal-power pan and inverse distance set relative levels. Stereo pan moves the opposite channel across so hard pans retain both inputs. Speech intervals control one bed envelope so overlapping lines never double attenuation. Only supplied labels enter the transcript. The gain operation refuses an unsafe target because limiting would change the mix.

Scenes use composite AI disclosure, part hashes and caller-supplied provenance. WAV, Ogg and MP4 reuse the metadata writer. MP3 uses the encoder's ID3 comment with the same DigitalSourceType URI. The external dependency `@audio/encode-mp3` bundles LAME WebAssembly (LGPL-2.0-or-later), keeping FFmpeg optional. `@audio/decode-opus` and `@audio/decode-vorbis` decode Ogg inputs in memory. Lossy outputs must pass the profile again after decoding because codecs change levels. The CLI records approved AAC steps including verification. Its shared provenance maps each output path in `binding` to the marked media digest and the common record digest. The runtime takes its FFmpeg path only from the host program and pipes fragmented MP4 to avoid scratch files.

### Sounds you already have: Ogg and M4A are decoded by the approved FFmpeg

`stage-source` takes a sound as a WAV, Ogg or M4A. Core decodes WAV (`wavefile`).

- The JavaScript Vorbis decoders depend on the LGPL `codec-parser`, and the AAC decoders are GPL.
- So Ogg and M4A are decoded by the developer's FFmpeg (`audio.ffmpeg`, unset: `ffmpeg` on PATH) through the tool runner with a fixed argv (`src/audio/ffmpeg-decode.ts`). The file sits in scratch as `file:in`, seekable, outside the hashed paths: one approval holds for every sound. FFmpeg writes a 32-bit float WAV that core reads.
- The decoded sound then goes through the kind's default recipe and exact checks (`masterOf`, `src/audio/kinds.ts`), as a generated master does.

### Lyria's MP3: decoded by mpg123-decoder, its stream read by eventsource-parser

Lyria 4 answers only as a streamed chat completion, and only with an MP3 (a `wav` request is ignored). The MP3 is kept as received; its samples make the kind's master at the profile's rate.

- **Decoder: `mpg123-decoder`** 1.0.3, pinned exactly: mpg123 compiled to WebAssembly by the maintainer of `@wasm-audio-decoders`, with no install script or native binary. Its wrapper is MIT; mpg123 is LGPL-2.1. As with `libheif-js`, core's build bundles no dependency, so it stays a separate, replaceable package, imported only when an MP3 is decoded.
- **Format from the frames.** mpg123 gives two channels at the last frame's rate, and `music-metadata` reads only the first frame, so every frame header is read here; frames that disagree are refused. mpg123's console errors go into that refusal. Samples are copied to the engine's 64-bit planes: about 0.5 GB at peak for 307 s of stereo.
- **Not taken:** `@audio/decode-mp3` wraps the same decoder; `minimp3-wasm` (Apache-2.0) has a fixed browser loader; `@modplayjs/stream-audio` is a tracker player's port; `minimp3` is a native binding; FFmpeg would make every Lyria call need an approved `audio.ffmpeg`.
- **Stream: `eventsource-parser`** 3.1.1 (MIT, no dependencies), already under the AI SDK, parses the server-sent events. The chat request itself is written here (`src/gateway/openrouter.ts`): `@ai-sdk/openai-compatible` reads no `delta.audio`.

### Audio adapters: ElevenLabs through its SDK, Stability over REST

- **ElevenLabs** uses its official SDK, `@elevenlabs/elevenlabs-js` 2.81.0, with core's guarded `fetch` and retries off: it never repeats a paid call.
- **The SDK is an optional peer dependency.** It is about 30,000 files, 83% of a cold install's files. As a dependency it made a cold `npx` start of `assetgrove mcp` take 27 s on a WSL2 box (6 s without), against Claude Code's 30 s MCP startup limit. Only the direct `elevenlabs` adapter uses it. Without it, a call exits 2 `not_ready` and `doctor` reports the install line, both before any request.
- **Stability** publishes no JavaScript SDK for its REST API; its Python SDK targets the retired gRPC API. So `src/gateway/stability.ts` speaks the documented REST API over the guarded `fetch`. Stable Audio 2.5 is one multipart POST; 3.0 a POST returning a job id, then a GET of `/v2beta/results/{id}`.

### A loop master's `smpl` end is the loop length, as Godot reads it

The ambience and music-loop kinds write one forward loop into the master's RIFF `smpl` chunk (`encodeWav`'s `loop` option, `src/audio/engine.ts`). `dwStart` is 0 and `dwEnd` is the loop length in frames. `readWavLoop`, `wavLoop` and `godot:audio`'s check read it back as written.

- Godot's WAV importer (loop mode Detect From WAV) takes `dwEnd` as `loop_end`, and its playback treats it as exclusive. So with the length, Godot loops every frame. The pack's CI asserts `loop_end` is the frame count on the pinned Godot.
- The RIFF convention reads `dwEnd` as the last frame, inclusive; so written, Godot would drop each cycle's last frame: a click, and drift against the tempo. A reader following the convention sees an end one frame past the data, and must stop at the data's end.
- Changing it means rewriting `dwEnd` in every loop master and `godot:audio`'s check together.

### Loop previews are H.264 MP4 through an optional peer

- **MP4, not animated WebP.** The Claude iPhone app plays an H.264 MP4 (yuv420p, index first) when tapped, and shows no animated WebP, GIF or APNG. So a 3D clip's `<clip>-preview.mp4` and a prop's `turntable-preview.mp4` are MP4. Animation QA's sprite loops stay WebP: they keep pixel art sharp and are no pick's preview.
- **The encoder is `h264-mp4-encoder`** 1.0.12, an optional peer dependency. It is MIT, minih264 and minimp4 compiled to WebAssembly: no native binary and no WebCodecs, about 7 MB unpacked. FFmpeg's wasm build is 30 MB or more and GPL; `mp4-wasm` only muxes, encoding through WebCodecs, which Node lacks. Core writes the index first itself.
- **Without it, loops are skipped, said.** A candidate gets a passed `loop-preview` reason with the install line, and the run's result and the pick list it under `previewsSkipped`.

### KTX2 textures: Basis Universal through `ktx2-encoder`'s WebAssembly build

- **Library: `ktx2-encoder`** 0.6.0, pinned exactly (MIT; it bundles a WebAssembly build of Basis Universal, Apache-2.0). Binomial publishes no npm encoder, and `@loaders.gl/textures` fetches its WebAssembly from a CDN. three.js and glTF-Transform ship the transcoder only. The KTX-Software tools and `basisu` are native.
- **Its module, not its wrapper.** The build prints progress to stdout, corrupting `--json` output. So `src/image/ktx2.ts` instantiates the bundled `dist/basis/basis_encoder.js` with output silenced. That path is not in the package's `exports`; the exact pin keeps it.
- **Determinism.** The build is single-threaded: same pixels and settings, same bytes. `KTX2_ENCODER` records the version in each entry.
- **The check.** Each texture's full-size level is transcoded by the same build and compared with its source (RMSE over RGBA). The limit is `textures.ktx2.maxRmse`, by default 4 for UASTC and 12 for ETC1S (`DEFAULT_MAX_RMSE`). A texture above it is refused before anything is written. Mip levels are not compared.
- KTX2 carries the AI mark in its `XMP` key-value entry and takes no C2PA manifest.

### Compressed 3D hand-off: meshopt and KTX2 through glTF-Transform

- **Libraries.** glTF-Transform's `EXTMeshoptCompression` (4.5.1) with meshoptimizer's WebAssembly (1.3.0), and `KHRTextureBasisu` with the `ktx2-encoder` build above. `gltfpack` optimises the whole scene, so the file checked would not be the file handed off; `@gltf-transform/functions` quantizes and shells out to native tools.
- **Lossless.** Meshopt without quantization or filters, so QA stays true to the file handed off.
- **Only material textures** become KTX2: a material slot gives the colour space.
- **The self-check.** Each compressed `.glb` is validated and measured against the uncompressed file, each texture compared by RMSE; a file that differs is refused before anything is written.
- glTF-Transform drops an image's `uri`, `MSFT_lod` and `asset.generator`; the hand-off restores them.

### Staging a list checks every file before publishing runs

A person can review images, strips, sounds and models together. `stage-source` checks every entry and reports all failures before staging any candidate. Even for one file, unknown origin or missing digital source type exits 2 so every candidate has provenance. AI source types and a human declaration establish origin. Other files need an explicit origin.

A batch requires a shared or per-entry target. It reuses intact runs even after a pick, so editing one file stages only its new version. It returns one entry per distinct run in input order because `pick --batch` takes one candidate per run. Only the pick asks for confirmation and writes to the target.

### Staging checks the original still before decoding

A crop, mask or rotation can discard metadata. So `stage-source` inspects the original first. A single 8-bit PNG cannot preserve 16-bit PNG samples, animation in PNG or WebP, or a non-sRGB colour space without conversion. These inputs exit 2 with export guidance. Candidate reasons describe decoding or compositing without promising pixel identity.

The [container walks](#metadata-is-removed-at-the-container-exif-reader-reads-the-orientation) expose depth, animation and colour chunks before decoders discard them. `icc` 4.0.0 (Apache-2.0) reads the colour space and profile description, including multilingual descriptions. A name alone cannot establish sRGB. `icc` omits the matrix and transfer curves, and LittleCMS needs a native library. A bounded tag comparison therefore accepts only the known sRGB matrix and curves from LittleCMS’s `cmsCreate_sRGBProfile`, refusing unverified profiles and alternative transforms. EXIF interoperability index R03 identifies Adobe RGB even with an uncalibrated colour space. PNG profile inflation stops at 16 MiB to bound memory. Unspecified colour primaries or transfer characteristics keep decoder defaults.

`op`, `recipe` and `import` apply EXIF orientation once on input, like staging, so stripping the tag leaves the picture upright. Internal rasters and library media still use stored coordinates.

### WebP stills are decoded by libwebp through `@jsquash/webp`

`stage-source` takes a still as a PNG (`pngjs` 7.0.0), JPEG (`jpeg-js` 0.4.4) or WebP.

- **WebP: `@jsquash/webp`** 1.5.0, pinned exactly (Apache-2.0), Squoosh's WebAssembly build of libwebp. `src/image/webp-decode.ts` hands it the package's own `.wasm`, so it fetches nothing.
- Not `sharp` (a native binary), nor a hand-written VP8/VP8L decoder while a library fits.
- The decoded pixels are staged as a PNG, so every raster path takes the still. `sourceFile.sha256` keeps the original file's hash.

### HEIC and HEIF images are decoded by libheif through `libheif-js`

A HEIC or HEIF, a phone's default photo format, is read wherever a source or reference image is (`src/image/decode.ts`).

- **Decoder: `libheif-js`** 1.23.7, pinned exactly (LGPL-3.0): libheif and libde265 as WebAssembly, about 9 MB unpacked, with no install script, native binary or dependency. `src/image/heif-decode.ts` imports it only when such a file is read.
- **LGPL.** The audio rules pass over LGPL packages where a permissive one fits; none does here. Core's build bundles no dependency, so it stays a separate, replaceable package. A bundler of the CLI should leave it external.
- **Not the MIT decoders**, measured on libheif-written files and phone photos: `@stacksjs/ts-heic` 0.0.4 ignores the crop box (`clap`) and refuses 10-bit files; `@ohah/heic` 0.2.0 mirrors on the other axis from libheif and FFmpeg. Each is under three months old.
- **Not `heic-decode`**, the usual wrapper: it leaves `libheif-js` unpinned and uses its `HeifDecoder` class, which prints a failure to standard output, where a command's JSON and the MCP server's messages go. Core calls libheif's own functions.
- **As displayed.** libheif applies the file's rotation, mirror and crop (`irot`, `imir`, `clap`), not the EXIF orientation. References lose the profile. For staging, libheif’s WebAssembly getters expose the primary image’s ICC or `nclx` profile so Display P3 is refused.

### A HEIC or HEIF reference goes on as a JPEG, its region as a PNG

No provider, contact sheet or raster path reads a HEIC or HEIF file itself, so its decoded pixels go on (`readSourceImage`, `loadReference`).

- A region or mask gives a lossless PNG, as any image's does. So does a whole image a command takes as the asset (`stage-source`, `import --sheet`).
- A whole image a model is sent or a bible keeps (a photo, an anchor, a reference) is written as a JPEG at quality 92, or as a PNG when a pixel is not opaque, which a JPEG cannot hold (`encodeDisplayed`).
- Measured on a 12-megapixel phone photo of 1.3 MB: 1.7 MB as that JPEG, 31.7 MB as a PNG (`encodePng`), which a provider may refuse for its size.
- Records keep the file's own sha256 and media type; a call's reference hash is of the bytes sent.

### Edge fringe against the matte's background

`edge-halo` measures a soft edge pixel against nearby opaque colours. That misses a pale fringe on a pale subject and fails painterly soft edges, so a matted frame gets a second measure.

**The measure.** A frame's provenance may record the background its matte removed: the last `matte` step with `mode: "unmix"`, or `stage`'s `parameters.matteBackgrounds`. The check then counts edge pixels strictly closer to that background than to every opaque interior colour within 4 px. A frame fails when that share is over `animation.thresholds.edgeFringeShare`. It is exact.

- A frame with no recorded background keeps the `edgeHaloShare` measure on the paths that run it (sheet writes, `animation-qa`, `fix-frame`). The two measures differ, so each has its own threshold.
- **The default, 0.08**, comes from `test/fixtures/fringe.ts`: a backdrop fringe measures 21.7%, clean mattes and painted soft strokes 0%. Changing it means re-measuring them (`test/release/animation-fringe.test.ts`).

**Binary alpha.** Under a binary-alpha style, `stage` and `apply` measure each frame as the matte left it, at the model's resolution. On the styled, scaled-down strip, a dark outline counts as fringe on a dark backdrop. `animation-qa` and `fix-frame` read an already-styled strip, so under binary alpha they measure no fringe.

### The credits report's Markdown is written by hand

- `credits.report.json` is written with `JSON.stringify`. `credits.report.md` (a heading, a list and one table) is written by hand with the library's `escapeText` (`src/library/folder.ts`), as `index.md` and `log.md` are. One escaping rule means a credit cannot forge a link.
- `markdown-table` or mdast would add dependencies for twenty lines.
- `library check` compares the JSON; the Markdown is never parsed beyond its table rows.
- The names are `credits.report.*`, not `credits.*`: `credits` is a natural asset id, whose card would be `credits.md`.

### The Three.js load test runs Three.js's loaders in Node, with no browser

The release suite proves a hand-off loads with Three.js's own loaders ([release.md](release.md#the-release-suite)). `scripts/three-load.ts` loads every item of a hand-off directory. `test/release/three-load.test.ts` runs it on a synthetic hand-off.

- **No browser.** The repository pins none, and one would add a download to CI. The loaders run in Node given the browser services they call.
- **What Node is given:** a Web `Worker` on `worker_threads` for the Basis transcoder; `self` and `ProgressEvent`; `createImageBitmap` through core's decoders (`pngjs`, `jpeg-js`); `decodeAudioData` through `@audio/decode` 4.4.0. A format these do not decode (WebP) fails, named.
- **Offline.** `three` (0.187.0) and `@audio/decode` are exact dev dependencies. Files reach the loaders as `blob:` URLs; non-local URLs are refused.
- **Items, by file name:** glTF and GLB (failing when a declared texture fails), an `atlas-pack` index with its pages and frames, PNG and JPEG with any strip frames, KTX2 and audio. Any other media file fails, named.
- `release-suite.yml` takes a `three-handoff` input directory, which the test loads too (`ASSETGROVE_THREE_HANDOFF`).

### The Three.js guide's calls are the example page's module

[threejs.md](threejs.md) shows the calls of `docs/examples/sample-set/threejs/character.js`. The example page imports that module, and `test/release/threejs-guide.test.ts` runs it in Node, so the sample is code that ran.

- **The fixture is a real hand-off.** `rig` fits a shipped four-legged rig with a walk, an idle and a one-shot, and `pick` writes it. The test loads the picked `.glb` and its manifest, plays each clip and compares the file's loop flags and size with the manifest's. It also loads the sample set's robot when Git LFS has fetched it.
- **No new dependency.** The test uses the load test's pinned `three` and its browser services (above). Core and the packs import nothing from Three.js.
- **The page takes Three.js from jsDelivr**, at an exact version in its import map. A static page has no install step, and Three.js's installation guide shows this route. The repository's `node_modules` would need `pnpm install` and a server at the repository root.
- **Plain JavaScript.** A browser loads the module as it is, so it has no types; the test declares the two functions it calls.

## Extensions and packs

How extensions load, what contract packs speak and how packs run tools and reach the network. The Godot pack's rules sit at the end.

### Extensions load only from developer settings

An extension is code, so the only input that may name one is the developer settings' `extensions` array. Shared files travel between developers and must never steer code.

- The CLI warns once per unresolved package with its install command so unrelated work and installation can proceed. Listing all extensions requires the complete registry. Installed packs still undergo all checks. Doctor reports pack problems in its prerequisites.
- A `<ext>:<name>` id in a shared file loads nothing; it exits 2 `extension_unavailable` when that extension is not loaded. A package.json dependency alone loads nothing either.
- A package whose entry file a Git work tree at or above it tracks is refused (`extension_refused`). A project must never make Assetgrove run its code.
- The manifest (`assetgrove.api`, the peer range on `@clockgrove/assetgrove`, `entry` inside the package) is read from package.json before any import.
- Core registers its own kinds, presets and adapters through the same contract.

### Packs speak a versioned contract, checked before import

A pack's package.json declares the contract it speaks (`assetgrove.api`) and the core releases it targets (`peerDependencies["@clockgrove/assetgrove"]`). Core reads both before importing anything.

- Core refuses (`extension_refused`) a pack whose `api` it does not speak, or whose range is missing, not a semver range, or excludes core's version. The message names the api versions core speaks and its version.
- The range is checked with `semver`, pre-releases included, so a pre-release core inside a pack's bounds loads it.
- Core speaks api 3 only (`EXTENSION_APIS` in `src/extension/api.ts`).

### A pack's network goes through the injected fetch

An adapter declares its hosts (`fixedHosts`, and the settings `baseURL` when `endpointFromSettings`). `AdapterContext.fetch`, and `ExtensionContext.http` for the same hosts, is a `fetch` that refuses any other host and checks each redirect hop before requesting it.

- It guards provider-steered URLs (a download link, a redirect), not pack code: a pack can still reach the global `fetch`. So a pack's SDK must take the injected `fetch`.
- An SDK that cannot is an exception, recorded under this heading. The record names the pack, the SDK, what it examined and why it does not fit. None is recorded.
- Core's own adapters keep their SDKs' default fetch; their hosts are core's and tested here.
- The conformance suite (`@clockgrove/assetgrove/testing`) traps the global `fetch`, so a pack that bypasses `http` in what the suite exercises fails it.

### A pack's redirect loop is hand-written

The redirect loop of a pack's `http` (`src/extension/http.ts`) is the Fetch standard's HTTP-redirect fetch, plus a host check before each hop:

- It follows statuses 301, 302, 303, 307 and 308, at most 20 hops.
- A 303, or a 301 or 302 after a POST, drops the body and becomes a GET; a HEAD stays a HEAD.
- A change of origin drops `authorization`, `proxy-authorization` and `cookie`.
- `redirect: "manual"` and `"error"` are honoured.

Why it is hand-written:

- undici's dispatcher interceptors would check each hop, but Node does not expose its bundled undici. Adding it means a second HTTP stack whose dispatcher Node's `fetch` accepts only while versions agree.
- A dispatcher also guards only undici's `fetch`, while this guard wraps whichever `fetch` it is handed.

`test/release/extension-http.test.ts` runs it against loopback servers.

### A pack registers its QA checks; an undeclared reason never filters

Every kind declares each check its reasons name in `checks` (`exact` or `model`, with an optional `operation`, `version` and `source`). A kind may ship `stability` entries for its model checks, validated when the pack loads. Otherwise a pack's model-backed check could filter unmeasured.

- A reason naming a check neither its own kind nor core declares is advisory (`shadow`, cause `undeclared`) and never filters; `stage` names it.
- A kind's reasons are judged by core's declarations and entries and the kind's own, never another pack's.
- A pack that declares a check id core declares (or a family covering one) is refused at load. So no pack changes core's filtering.
- Where two of a kind's declarations cover a reason, the model-backed one wins.
- `facing` and `identity-lock` have a mode `gated` only core may use: core gates those decisions by its own rules.

### A kind's exact checks make no call

An exact check is deterministic and free. Core runs it under a `Caller` that refuses every call (`RefusingCaller`, which records each attempt). The conformance suite runs each one twice: a call, or a different answer the second time, fails the suite. A `model` check runs under the candidate's `Caller`, reserved and recorded like every call.

### A pack runs its own tools in scratch under approval, and downloads only pinned files

Packs go through core to run an engine headless or download files they do not ship.

- **Declared, from settings.** A pack lists its tools (`tools: [{ id: "<name>:<id>", setting }]`). The executable's path is in its `extensionSettings` block, so the developer names the program. Core's FFmpeg is the exception: with `audio.ffmpeg` unset it uses `ffmpeg` from PATH. A preset runs one only through its context's `run`.
- **Approved by bytes** (kind `tool`). The hash covers the tool id, the argv relative to scratch and the executable's sha256. It also covers every file the argv names, or lies under a named directory. Identity is read from bytes, never by running the program. Unnamed per-asset data is not hashed, so one approval holds across assets.
- **Scratch, never the project.** A game resource can embed a script, so no target file reaches scratch unread. The tool runs key-free in a temp directory outside the project, and its output returns under core's usual path checks and confirmation.
- **The record.** A tool run in `write` is a provenance `commands` step; every run is listed in `handoff[i].tools`.
- **Pinned downloads.** `assetgrove extensions setup <name>` runs the pack's `setup(ctx)`, which fetches only through `ctx.download` with a shipped version and sha256 (or `sha512`). On a mismatch it deletes the file and fails, and tries no other host.

### Godot builds the Godot pack's resources in its headless editor

Godot's exit codes do not report import errors, and a hand-written `.tres` with a wrong UID breaks silently. So `@clockgrove/assetgrove-godot` writes no Godot resource itself: Godot 4.7.2 builds each one with its API and loads it back.

- **The editor.** Godot writes a UID into `ext_resource` lines only through its editor's file system. So the pack's script is an editor plugin of a scratch project, run as `godot --headless --editor`. The project and plugin files follow `--`, so their bytes enter the approval hash.
- **The game only as data.** The scratch project is the pack's own `project.godot`, never the game's, which can name autoloads and plugins. Strips, existing `.import` files and resource UIDs reach it as data.
- **Errors by output.** An `ERROR` line or a failed build result ends the hand-off immediately (exit 6 `handoff_check_failed`). Godot can stop without either and succeed on a second try. Only when both the result file and error lines are absent does the pack repeat the same build once in fresh scratch. If that fails, the error reports both attempts, the second exit code and the end of the second run’s output.
- An existing `.import` is never returned, so it is never touched.
- **Libraries.** The setup unpacks Godot's release zip with `fflate`. The Godot text lines the pack reads are parsed with small regular expressions: no maintained JavaScript library reads Godot's text formats.

### The Godot pack sets new 2D files' import options and warns of a linear texture filter

A pixel-art game wants sprites imported lossless, without mipmaps, and filtered nearest-neighbour. Godot keeps the first two per file in `.import` and the filter in `project.godot`.

- `godot:sprite-frames` and `godot:tile-set` take `import`, as `godot:gltf` does. The build script sets those options on each new source's `.import` through `ConfigFile` and reimports it.
- The pack never writes `project.godot`. For a pixel-art profile (`style.edges` `crisp`, `style.color.rule` `palette`), a filter other than Nearest is a warning under `handoff[i].warnings`.

### The Godot pack merges into the developer's SpriteFrames and refuses overwriting their edits

A developer keeps working on a handed-off SpriteFrames: new animations, scenes, retimed frames. A new export must keep that and never silently undo an edit.

- **The existing resource reaches scratch as data**, with every file it references, and the build script merges into it. Scenes and `.import` files are never returned.
- **The project's code never runs.** Godot's editor runs a resource's tool script on load. So the pack first reads the resource and each text resource it references, and refuses (exit 2) any script resource or `script` property. References reach scratch only from an allow-list of images and `tres`/`tscn` text resources; anything else, including binary `.res` or `.scn`, is refused.
- **The merge.** The preset owns the animations named after the families handed off; everything else is the developer's.
- **The record.** The resource's metadata `assetgrove_godot` holds each family animation's texture, frame count, frame size, speed and loop.
- **A conflict** is a family animation whose speed, loop, frame count or frames differ from the record. It fails the hand-off (exit 6 `handoff_check_failed`, a problem starting `conflict:`), and nothing is written. To keep the edit, rename the animation; to take the preset's, delete it.

### The Godot pack shows where scenes and resources use an asset before it is replaced

Replacing an asset's media changes every scene and resource that refers to it, so `pick`'s confirmation shows which.

- The pack's presets implement `usage`. It reads the asset's UID from its `.import`. It then scans the project's `.tscn` and `.tres` files as text for references by path or UID. A UID wins over a path, as in Godot. Unresolved and unreadable files are listed as such.
- The scan's cache is in `<stateDir>/cache/usage/`, never the target, reused only while a file's size, mtime and ctime hold at the same Git revision.
- Core calls `usage` only for `pick`'s replacement preview, outside the digest. A `usage` that throws shows as unknown and never stops the pick.

## Scene pieces

A sheet holds as many profile frames as its route guarantees. For tiered images, the minimum area and ratio tolerances bound each dimension. Price the actual prompts and allow the longest cell descriptions on each repair sheet. Every pass uses the same grid and later sheets take the first as a style reference. All states of a subject use the smallest whole-cell scale across its sheets and a bottom-centre anchor to preserve growth. Vision identifies cells independently because drawing order can drift. The first usable copy wins. One budgeted repair pass recomputes missing names before each sheet so a bad sheet cannot start an open-ended retry loop.

A double hyphen between slugs keeps subject and state unambiguous in a single still asset ID. Separate staged runs share sheet provenance and one batch pick so the person can review the whole set before hand-off.

### Piece visibility

When the profile gives a minimum display size, check the registered frames together after repairs. Keep the frame padding and edge filter because both affect the displayed silhouette. Composite over each ground once and embed those pixels in the review. The 64 px and eight-ground limits bound work across up to 32,640 pairs per ground.

For each pixel take the largest absolute RGB channel difference. Average over pixels with nonzero resampled alpha in either frame so shared empty space cannot hide a difference. Compare against the ground alone for visibility. Flag means at or below 24 (about a tenth of the channel range) to tolerate small tint and edge changes. Empty silhouettes also flag. A small distinctive detail can fall below that threshold, so the findings guide a human pick and never reject or approve a piece.

### Restyling picked pieces

The inventory selects current library stills by subject and state. Verify each version hash and frame size before planning. Rebuild a grid from the corresponding picks in request order for every sheet, including repairs. This keeps identity separate from the new bible, optional palette painting and first newly drawn sheet. Price and record the references with the draw. A redraw stages candidates under the same IDs so replacement still needs a batch pick.

## Light and weather sets

Each named edit starts from the picked version so a bad edit cannot shift later ones. The author marks lettering because a prompt cannot guarantee spelling. Check layout before restoring those pixels so a bright text patch in a dark scene does not create a false edge. Only equal dimensions reach pick, and only a passing layout score reaches the batch pick file.

Cosine distance between horizontal and vertical gradients of a 24 by 24 grid of mean premultiplied RGBA values discounts exposure and fine detail. Smaller axes keep their native resolution. On six real scene and sign fixtures, cooling and dimming with rain scored at most 0.01367. Adding a horizontal shift of one sixteenth of the width scored at least 0.33905. The cutoff splits that gap equally (`test/release/weather-layout.test.ts`). This screen can miss small local changes and flag strong shadows. On a painted farm stand, dusk scored 0.082, rain 0.069 and thick snow 0.221 with the layout unchanged in all three. So a high score flags the picture for a person instead of discarding it.

### Style recipes are opt-in hand-off snapshots

A [style recipe](handoff.md#portable-style-recipes) serves an external art tool. The profile supplies public style words because a prompt may include private subject details. Only structured image settings and verified target references and palettes travel. Source hashes identify files even when a model receives stripped bytes. The last writer reads the library under its lock after pick-time approval and refuses incomplete scans so restricted media and sidecars stay private. The hand-off journal covers the snapshot too. Built-in JSON and Zod produce the versioned document and its published schema.
