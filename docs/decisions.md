# Decisions

The decisions in force in Assetgrove, each with its reason. A dependency exception (hand-written format, protocol or codec code) is recorded here with what was looked at and why it did not fit.

## Language and tooling

Assetgrove is TypeScript on Node 24, managed with pnpm (pinned through `packageManager`, enabled with corepack). Node runs the `.ts` sources directly with type stripping, so development has no build step. The code therefore uses erasable syntax only (no enums, namespaces or parameter properties), and imports name their `.ts` files.

- CI installs with `pnpm install --frozen-lockfile --ignore-scripts`, so no dependency may need an install script.
- `pnpm check` runs `biome check .` and then `tsc --noEmit`; `pnpm format` runs `biome format --write .`. Each pack runs the same two in its own folder.
- TypeScript is on 6.0. A move to a newer TypeScript is its own change.

## Biome formats and lints: a dev-only native binary

`pnpm check` formats and lints with Biome (`@biomejs/biome`, pinned exactly), and type-checks with `tsc --noEmit`. Biome checks the tree in under a second.

- **The exception to the no-native-binary rule.** Biome is a prebuilt native binary. It is allowed because it is a dev dependency of core and of each pack, so it never reaches a published package. It arrives through optional platform packages, so it needs no install script.
- **`biome.json`** sets the format (line width 100, two-space indent, double quotes, semicolons, trailing commas in code and none in JSON). It lists each lint rule by hand (`preset: none`). Markdown is format-checked except `docs/library.md`, `docs/settings.md` and `skills/**/*.md`, whose YAML or JSON examples Biome would rewrite.
- **Core never imports the search stack.** The GritQL plugin `biome/core-boundary.grit` runs over `src/` and `test/`. A static import, a re-export, a dynamic `import()` or an `import("…")` type naming the search package, LanceDB, Transformers.js or onnxruntime fails the check. `test/release/core-boundary-lint.test.ts` lints each case through Biome.

## Packaging

There are five packages, each packed to its own tarball: `@clockgrove/assetgrove` (core) and four packs, `-search`, `-godot`, `-icons` and `-tiles`. All ship compiled JavaScript, because Node refuses to strip types inside `node_modules`.

- `tsc -p tsconfig.build.json` builds `dist/`, and `rewriteRelativeImportExtensions` turns `.ts` imports into `.js`.
- Core ships `package.json`, the README, the LICENSE, `dist/`, `skills/` and `policy/` (the prompt-policy data). `test/package.test.ts` checks the `npm pack --dry-run --json` listing.
- `test/package.test.ts` installs the tarball (this checkout packed, or the one `ASSETGROVE_TEST_TARBALL` names) and runs `assetgrove --help --json`, `--version`, the extension API and a dry-run `stage`.
- Core and every pack are on npm at 0.x and move to `1.0.0` together. The release workflow is in [release.md](release.md).

## CLI contract

Every command follows one contract, so scripts and agents drive Assetgrove without parsing prose.

- With `--json`, stdout is one JSON document: `ok`, `exitCode`, `command` and, on refusal, `error` with `code` and `message`. Logs go to stderr. A command prompts only when stdin and stderr are a terminal.
- Exit codes are below. `EXIT` (`src/errors.ts`) maps every error code to its exit.
  - 0: success.
  - 1: internal error.
  - 2: invalid input, including `provenance_mismatch` ([below](#provenance-is-bound-to-its-media)).
  - 3: spend refused by a cap or limit, including a dry-run forecast.
  - 4: provider error.
  - 5: QA found nothing.
  - 6: written output rejected, such as by a validator or a hand-off, library or storage check.
  - 7: `license_refused`, with nothing written.
  - 8: a person must confirm (`confirmation_required`, `confirmation_declined`).
  - 9: `prompt_refused`.
- `--dry-run`, on every command that can spend, prints the planned calls and the forecast. It spends nothing and needs no key.
- `--provider-script` gives the developer settings' `scripted` provider its module, for offline runs. When no route names a scripted provider, the first call exits 2 `invalid_input` before any spend, so the script is never silently ignored.

## MCP server on the official SDK

`assetgrove mcp` is served by the official TypeScript MCP SDK, `@modelcontextprotocol/server`, over stdio. The SDK negotiates the protocol revision; hand-written protocol code would fall behind.

- Each tool's input schema is derived from its command's JSON Schema by `toolInputSchema` (`src/commands/runner.ts`). It drops the CLI-only properties (`providerScript`, `dryRun`, `routes`) and allows no other property.
- The tool handler validates arguments against that schema, so a bad argument returns the CLI's `invalid_input` result document with `isError` set, not a protocol error.
- The CLI validates its input without loading the SDK (#583), so `--help`, `--version` and `ls` start fast. `inputValidator` builds AJV's `Ajv2020` with `ajv-formats`, at the versions and options the SDK's dist bundles, so both paths give the same messages.
- So `ajv` and `ajv-formats` are pinned to the SDK's bundled copies, read from the SDK's `dist/ajvProvider-*.mjs` (the SDK's `package.json` asks only for `ajv` `^8.17.1`). An upgrade of the SDK moves them too. Dependabot does not know this, so its updates to either must be held to the SDK's versions.

## Generation constitutions

Art direction lives in a target-owned Markdown bible: validated YAML front matter, prose rationale, and Do's and Don'ts. Palette, outline, lighting, fog, saturation and value bounds use DTCG 2025.10 typed tokens. Profiles, specs and recipes stay JSON.

- The target owns an Agent Skill that links the bible and starting presets. DESIGN.md contributes UI colour context only.
- `assetgrove init` copies the prompt templates into the target repository, where they are versioned.
- `plan` records the compilation and model inputs. `apply` checks their hashes and authorizes generation spend; it never approves an asset.

## One style bible

`BIBLE.md` is the one style bible, and every command that takes `--bible` reads it. `plan` and `apply` compile it. The other commands read its style view (`styleBibleOf`, `src/bible-view.ts`), derived on every load and never written, so the two cannot drift.

- The view's references are the positive anchors, then each identity lock's turnaround and references. The perspective sample is left out when it names no subject.
- The palette is `tokens.palette`. The style notes render every axis, the audience and the content limits. An axis a look overrides is marked, so a spec with no look keeps the world's style.
- A JSON file given as `--bible` is refused, naming `BIBLE.md`.

## Media transformation core

Operations are declared once, by name and parameter schema, in `src/transform/operations.ts`. Engines implement them behind the `ImageEngine` adapter. The in-house engine `assetgrove-raster` bumps its version whenever an operation's output bytes change, so provenance names what made each file.

- Recipes are JSON (`assetgrove-recipe/1`). Parameter schemas use a small JSON Schema subset kept in the repository, so recipes need no parser or validator dependency.
- Provenance chains steps by pixel hashes, so intermediate images are never encoded. Sources and written files also record their file SHA-256. The record holds no time, so reruns are byte-identical.
- WebP output is lossless VP8L from an in-house encoder: it is deterministic and needs no native dependency.

## Sheet generation first

The model generates a whole animation cycle as one contact sheet, because one sheet keeps identity consistent. A per-frame reference edit is the fallback for fixing one frame. Sheets made by other tools take the same import path ([sheet-import.md](sheet-import.md)).

- A vision model proposes the families, order and mirror pairs. The author confirms them by setting the grouping file's status to `confirmed`; Assetgrove never does.
- Registration pins a planted family by its ground footprint and a moving family by its centre of mass. Pinning the other point would slide the feet or the body.

## Style profile

The target profile's optional `style` (alpha mode, colour rule, edges) decides post-processing, so Assetgrove is not tied to one visual style. Without a style, the sheet import uses soft alpha and full colour, and `stage` uses binary alpha and the bible palette.

**Stage's background removal is the sheet path's matte, judged by a model (#364).**

- A generated image counts as already cut out only when more than 2% of its border pixels, and at least two, are below alpha 128. It keeps its own alpha.
- Every other image is matted as opaque by the sheet import's matte (`wholeImageFigure` then `matteFigure`, `src/sheet/matte.ts`). A pale belly next to a light background then stays the subject's.
- Whether the cut-out is right is a judgement no pixel rule makes. Each candidate gets one `cutout` decision ([models.md](models.md)). It asks whether any part of the subject is missing, or background is still attached. A yes at probability 0.5 or more is a failing `cutout` reason. It is advisory until measured ([below](#model-backed-checks-advisory-at-01)).

## Animation from an approved key pose

A strip starts from a key pose, and each frame is a reference-guided edit of it. A sprite-strip spec must name an author-approved `keyPose` and an `animationFamily`, or it is refused before any spend. So frames inherit an identity a person has accepted.

## Picking

The person picks, because approval is human. `stage` stages only QA-passing candidates with their reasons. `pick` writes the chosen one with the review field at the profile's pending value. Assetgrove never writes any other review value.

## Decision models for QA

Identity scoring, and animation QA's identity flicker and holes (#376), use typed decision models. Each reports the model's probability for its answer. A confidence the model writes itself sits between 0.5 and 0.8 even on correct answers, so it is only logged.

- Identity flicker and holes are typed Boolean decisions on the `decisions` role. Each flags on the answer alone (cutoff 0.5).
- Perspective stays in the candidate's vision QA. There is no labelled perspective data to choose a decision model or cutoff from.

## Identity lock scoring

Every candidate of a character with an identity lock is scored against its identity record on the `identity` route. The scorer is a typed decision model asked a five-level Score question. The default model is `perplexity/pplx-decider-v1.2`, the more accurate and cheaper of the two measured. `openai/gpt-6-luna-decisions` is the alternate.

The fallback threshold of the `score` and `boolean` questions is 0.68 (`DEFAULT_IDENTITY_THRESHOLD`), where wrong-character crops stopped passing on one labelled set. It only labels shadow scores: a run uses the threshold recorded for its bible and decision model when there is one ([identity lock bar](#identity-lock-bar)).

## Shadow mode is the identity default

Scoring runs in shadow mode by default: it records the score beside QA and filters nothing. Filtering (`identity.mode: "enforce"`) is opt-in per target profile and needs a recorded eval that met the [identity lock bar](#identity-lock-bar). Enforce never applies to 3D characters ([3D identity results are provisional](#3d-identity-results-are-provisional)). Scoring never approves.

## No enforce mode for look-alike casts

Do not use enforce mode for a cast of look-alike characters. A lock with one reference tells a character's kind from something else. On a labelled look-alike set, it separated cast members no better than chance, whichever model answered.

## Identity records are checked against their references

In enforce mode, each identity record is first checked on the `identity-check` route. The check asks whether its written signature agrees with its own approved references. Models trust the text, so a wrong record rejects the real character and accepts a look-alike.

- A record that disagrees is untrusted. Its candidates are scored in shadow until a person fixes the text or the references.
- The check runs before the first paid generation. A check that cannot run stops the run before any generation spend.
- A candidate whose scoring call failed is kept and recorded unscored, never counted off-model.

## Identity lock bar

Enforce mode needs a measured bar: ROC AUC ≥ 0.95, false accepts ≤ 5% and false rejects ≤ 10% (`IDENTITY_ENFORCE_BAR`, `src/identity-eval.ts`).

- Every negative kind (drift, generic, look-alike) and every cast must meet it on 2D cases of trusted records, at a threshold fixed before the run.
- Only held-out cases count: positives and drift added after the prompt was last worded.
- `identity-eval` recommends, among thresholds whose false-accept rate is within the bar overall, for every kind and every cast, the one with the fewest false rejects.
- `identity-eval --record --bible <BIBLE.md>` writes it with its eval to `identity-thresholds.json` beside that bible, keyed by question and model. It is refused when a case names another bible, or when the threshold misses the bar.
- Enforce mode refuses a bible, question and model with no record that met the bar. It never falls back to a default threshold.
- A plan hashes the record it uses, so a record changed before apply makes the plan stale. `import` and `generate-sheet` hash it in their request.
- No question meets the bar on held-out cases yet, so shadow mode stays the default.

## Identity cast question: only what the animation implies is excused

`identity.question: "cast"` is opt-in. It judges a candidate as a choice among the whole cast, every identity record in the bible. It also asks whether the candidate is on-model against the subject's approved references, which win over the written record. The score is p(subject) × p(on-model).

- With no threshold set or recorded, shadow mode labels `cast` scores at 0.5 (`DEFAULT_CAST_IDENTITY_THRESHOLD`), since its score is a product of probabilities.
- One call sends at most 16 images (`IDENTITY_CAST_MAX_IMAGES`), so a bible with more than 15 identity records is refused.

The on-model step names no species or cast. Posture is not drift; hue, marking and proportion changes are.

- **Excused:** bent, turned or overlapping parts; a swung tail; folded wings; a blink; parts hidden by the view. A held prop or open mouth only when the named animation implies it. These are `poseDifferences`, which never lower the score.
- **Deviations:** a repainted region; a marking missing, added or moved; a see-through hole; a wrong count of marks fully in view; a signature feature changed.
- **Stretch:** a pose bends the body but never rescales it, so a body or rigid part longer or shorter than the references is a stretch.

## Characters are real-time 3D

Characters are rigged real-time 3D models with an animation clip per family. Zoom, lighting and camera come from the game's renderer, and a new animation is a clip on the same rig rather than new art. The 2D path serves props, terrain, effects, UI and targets that use sprites.

## Missing clips are reported, not faked

Without a skeleton template, a character uses the provider's auto-rig and clip library, retargeted per family. A family that is exactly a library key is planned as is. Any other family is mapped by a `clip-map` decision; `none`, or a probability under 0.5, leaves it missing. A missing clip is reported, never faked, and the candidate is not refused for it.

## Shared rig and generated gait

Characters of one kind can share a skeleton template fitted to each model, with locomotion generated from a gait profile the target declares. QA checks foot contact, joint limits and skinning. A declared template replaces the provider's auto-rig and clip library. A library walk does not move the way each species moves.

## Model-backed checks advisory at 0.1

A model-backed QA check can give different answers on the same input, and one that agrees with itself can still be wrong. So it filters only where it is measured right against labels.

Each check declares whether it is model-backed (`src/qa/stability.ts`). `src/qa/stability.json` holds measured entries (`checkId`, `version`, `model`, the labelled cases and errors of each class, `repeats`, `agreement`, `measuredAt`, `measuredBy`, `labelledSetSha256`). A model-backed check filters only with an entry for its id, its version and the model its route resolves to on the run, that has:

- at least 15 cases of each class (`MIN_CLASS_CASES`);
- a false-pass rate (`falsePasses / failCases`) of 0.05 or less, and a false-fail rate (`falseFails / passCases`) of 0.10 or less;
- `repeats >= 3` and `agreement >= 0.95`.

Otherwise its reasons are advisory: marked `shadow`, recorded and shown as "not filtered", never used to filter or fail a run. A candidate an advisory check faults is kept. The result says why in `filtering: [{check, state, cause?}]`, the cause being `no-entry`, `model-differs` or `undeclared`. So a run on a non-default model turns filtering off for every check measured only on the default.

These model-backed checks are advisory at 0.1, with no qualifying entry on the core default vision model. A test fails on a model-backed check with neither such an entry nor a place in this list. `turnaround:not-subject` and `prop-facing` have entries for `perplexity/pplx-decider-v1.2`. So they filter only where their route resolves to that model.

```json
[
  "transparency",
  "frame-count",
  "identity",
  "perspective",
  "identity-flicker",
  "holes",
  "cutout",
  "handedness",
  "direction-flicker",
  "direction-identity",
  "turnaround:not-subject",
  "prop-facing",
  "lookdev-markings",
  "style-score",
  "flat-albedo",
  "normal-orientation",
  "emissive-placement",
  "dusk-rain",
  "night",
  "material-flicker",
  "audit-style",
  "audit-identity"
]
```

| Checks                                                                          | What they judge                                       | Described in                               |
| ------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------ |
| `transparency`, `frame-count`, `identity`, `perspective`                        | The vision verdict on a still or strip                | [models.md](models.md)                     |
| `identity-flicker`, `holes`                                                     | Animation QA's decisions on each frame                | [animation.md](animation.md)               |
| `cutout`                                                                        | `stage`'s background removal                          | [Style profile](#style-profile)            |
| `handedness`, `direction-flicker`, `direction-identity`                         | `fill-facings` and the directions of one action       | [animation.md](animation.md)               |
| `turnaround:not-subject`                                                        | Whether each turnaround view shows its subject alone  | [turnaround.md](turnaround.md)             |
| `prop-facing`                                                                   | Which way a prop's raw mesh faces                     | [props-3d.md](props-3d.md)                 |
| `lookdev-markings`                                                              | Whether each identity marking survives look-dev       | [look-dev.md](look-dev.md)                 |
| `style-score`                                                                   | `apply`'s style verdict on each candidate             | [generation-knobs.md](generation-knobs.md) |
| `flat-albedo`, `normal-orientation`, `emissive-placement`, `dusk-rain`, `night` | The material pipeline's lit verdict                   | [materials.md](materials.md)               |
| `material-flicker`                                                              | The `map-flicker` decision on a material frame pair   | [materials.md](materials.md)               |
| `audit-style`, `audit-identity`                                                 | `audit`'s style and identity score of each set member | This section                               |

- The deterministic `transparency` and `frame-count` checks always filter, as do `material-flicker`'s pixel reasons.
- `audit-style` and `audit-identity` never filter. Each score says `advisory: true` in `audit.json`.

## Turnaround draws the subject alone, and checks it (#627)

Turnarounds from scene photos on the `edit` route kept the photo's look and scenery, and matte-only checks passed the wrong subject. So:

- `turnaround` has its own operation (role `edit`), whose default route is the reference-driven `openai/gpt-image-2`.
- The prompt asks for the named subject alone on the plain background.
- A subject's `kind` (`subjects.<subject>.kind` or `identities.<subject>.kind`: `character` by default, `prop` or `structure`) decides whether the bible's character notes are sent. It is on `subjects` too, because a new subject has no approved lock.
- A subject's `bounds` (`widthM`, `heightM`, `depthM`) choose the sheet's layout ([turnaround.md](turnaround.md#proportions-and-the-sheets-layout)).

## Turnaround's subject check asks per view; wide cells keep a margin; flat subjects get three views (#638)

A live run of real subjects rejected about half its candidates on `turnaround:not-subject`, and every flagged view the owner checked showed the subject alone. So:

- **Per view.** Version 2 is one `turnaround-subject` choice decision per view, shown that view with its name and the subject's description. Named parts count as the subject, and a back view or edge-on profile is still the subject. The answer is `alone`, or an animal, a person, scenery or another object.
- **Margin.** The prompt asks for a clear margin of 10% of the cell's width each side and 10% of its height above and below (`CELL_MARGIN`). A figure the cell's edge cuts off still fails.
- **Flat subjects** get a three-view sheet (front, three-quarter, back), and their lock takes those three. #645 defines flat.

**Measured** with `scripts/turnaround-subject-set.ts measure` on `test/fixtures/turnaround-subject/` (`set.json` lists each source, prompt, sha256 and label), which holds back views, edge-on profiles, flat sheets and named parts. On 2026-11-29, on `perplexity/pplx-decider-v1.2`, 3 repeats: 50 cases, no errors, agreement 1.0. The entry is in `src/qa/stability.json`.

## Very wide subjects use the 2 x 2 sheet of 3:2 cells (#641)

A subject whose width or depth is twice its height or more gets the 2 x 2 sheet at 1536x1024 with 3:2 cells. The prompt says the cell's shape, then "fit the whole subject to that shape".

Measured on 2026-11-29 with a 2.0 × 0.8 × 0.8 m bench in 3 runs of 3 candidates. That sentence passed every check on 7 of 9. Wordings that stated the subject's width:height or its size in pixels passed 4 of 9 or fewer. A one-column layout of four 8:3 cells passed 0 of 3.

## A turnaround cell is empty only when it holds no figure; flat is a depth under a tenth of the width (#645)

Two bounds answer two different questions, so they are separate:

- **The cut's speck bound.** Turnaround's exact-grid cut judges each cell alone (`cellAlone` in the slice options). A cell is empty when its largest matte figure covers less than 0.5% of the cell's area (`SPECK_FRACTION`, `src/sheet/slice.ts`). On a 512x1024 cell that is about 2,600 px: above matte noise and below any real figure. Every other sheet kind keeps the slicer's size drop between neighbouring figures.
- **The flat rule.** A subject is flat when its depth is under 10% of its width (`FLAT_DEPTH_RATIO`, `src/turnaround.ts`). Its side view is then an edge-on line that shows no shape the other views don't. A panel 2.4 m wide and 0.1 m deep is flat; a counter 2.4 m wide and 0.65 m deep gets four views.

## A prop is oriented by its front reference, never rejected for facing (#649)

A bowl, a shrub or a fence panel has no face, so the character facing question failed such props after their paid model call.

**The rule.** A prop's `model3d-facing` decision is shown the subject's approved front reference beside four yaw renders of the raw mesh. It asks which render shows that side, or `unclear`.

- The answer never fails a prop: the `facing` reason always passes.
- It turns the model only when the `prop-facing` check qualifies on the run's model ([bars](#model-backed-checks-advisory-at-01)). Otherwise, or on `unclear`, the route's `forward` holds.
- The run records the answer, its probability, whether it qualified, and the turn (`rotationDeg`) in `parameters.facing` and `output.facing` ([props-3d.md](props-3d.md)).
- The character question is unchanged and still rejects.

**Measured** with `scripts/prop-facing-set.ts measure` on `bench/prop-facing/`: 36 made-up props built in code, half with a clear front and half symmetric (right answer `unclear`). On 2026-11-29, on `perplexity/pplx-decider-v1.2`, 3 repeats: no false passes or false fails, agreement 1.0. The set is easier than real candidates. A wrong answer turns a prop the wrong way rather than losing it, and the person sees the turntable before picking.

## A prop's fitted extents must each reach a fifth of their bound (#654)

A fence panel declared 2.4 × 1.8 × 0.1 m came back from image-to-3D as a crate. The uniform fit met only the depth, so the model was 6% of its width and 5% of its height. The `bounds` check passed it.

**The rule.** A `bounds` box also fails a candidate when any fitted extent is under `MIN_BOUNDS_SHARE`, 20%, of its bound (`src/model3d/core-checks.ts`). The reason names each such axis, its size, its share and its bound. A `heightM` spec has no shape to hold, so it is unchanged.

**Measured** on 2026-11-29 with `scripts/flat-prop-sample.ts`. 5 models of a flat garden gate on the default `model3d` route all came back flat. Their smallest fitted shares were 71% to 91%. The crate's was 5–6%. 20% sits near the geometric middle, about 3.5× from each side. Re-measure when a correct prop is rejected by the floor.

## A flat subject is sent its whole lock (#658)

The `model3d` route gets every approved lock view of a flat subject, as for any prop. Tripo's `multiview_to_model` takes the front and back. No Tripo option sets a model's thickness.

**Measured** on 2026-12-03 with `scripts/flat-prop-sample.ts`, 2 candidates per input, on a gate panel and a sign. A candidate is shape-correct when the #654 floor passes it.

| Input                                                  | Shape-correct |
| ------------------------------------------------------ | ------------- |
| `lock`: every lock view                                | 4 of 4        |
| `front`: the front view alone                          | 3 of 4        |
| `edges`: the lock views plus drawn edge-on side strips | 4 of 4        |

`lock` and `edges` tie, and `edges` adds an input the product would have to draw, so the lock is sent as is. Re-measure if a flat subject's lock comes back as a crate.

## Generated tile sheets: object tiles qualify, a larger autotile layout does not (#691)

`scripts/tile-sheet-qualify.ts` measured on 2026-12-03 which image route draws a tile sheet that holds a grid and a palette: 16 px pixel-art cells, a 16-colour palette. A route qualifies for a shape when at least 6 of 8 sheets pass every check, a bar fixed before any call.

- **Checks.** `tiles:grid` and the palette on every sheet. Object tiles also get `tiles:in-cell`: no pixel on a cell's outer ring, and each object covers at least 5% of its cell. The 47-tile blob gets class uniformity.
- **Result.** 3 × 3 object sheets passed 7 of 8 on `openai/gpt-image-2` and 6 of 8 on `bfl/flux-2-pro`. The blob failed its first 3 on both: the models ignored the template's cells.

**What ships.** The tiles pack generates object tiles as `tiles:objects` on the `image` role. A sheet holds 9 objects in 3 × 3 cells of the profile's `tileSize`, layout `none`. It is filtered by `tiles:grid`, `tiles:palette` and `tiles:in-cell`. No larger autotile layout is generated. Re-run the script for a new image model, shape or cell size.

**`tiles:palette` runs on generated kinds only.** A `tiles:sheet` import keeps its pixels and runs only the grid and empty-cell checks: a bought sheet's colours are the developer's choice.

## A corner-16 sheet is held to its table (#787)

A Godot tile set built from a `tiles:terrain` sheet with its cells out of order paints the wrong tile at each terrain boundary. So the order is checked.

**The rule.** `tiles:corners` (packages/assetgrove-tiles) judges each cell's four corners against its corner-16 table entry, with no model call, under every colour rule. It filters by default.

- It reads the two terrains from the sheet: the mean colours of each cell's four corner patches, split into two clusters. The lower terrain is the one tile 0 holds more of. So a sheet with the terrains swapped everywhere passes; a test pins this.
- A corner is a terrain when at least `CORNER_SHARE`, 0.7, of its patch is nearer that terrain's colour, else mixed. A wrong cell is named with its address and the corners expected and found.
- On the labelled set in `packages/assetgrove-tiles/test/helpers/corner-set.ts`, correct sheets read every corner at 0.875 or more. A share must be above 0.5, so 0.7 sits midway.

**Measured** with `scripts/corner16-sample.ts` on 2026-12-03: 8 one-call sheets on `openai/gpt-image-2` had 1 to 3 of 16 cells right, and every one fails. So `tiles:terrain` composes its sheet instead (next section).

## Terrain sets are composed from two generated textures (#798)

No route draws a 16-cell table in order (#787), but image models paint seamless textures well. So `tiles:terrain` asks the `image` route for two textures (operation `tiles:texture`, no reference image), and the pack composes the cells.

- **The composition.** Each cell blends the two textures through a mask built from its autotile entry. The mask interpolates the upper terrain's weight over a 3 × 3 grid of control values. Corner mode takes the corners (bilinear), side mode the sides and centre, corners-and-sides all nine.
- A side's edge pixels depend only on that side's control values. So in the corner layouts and `blob-47`, a tile placed by its labels continues its neighbour. In `side-16`, edges with the same label differ at concave corners.
- So a composed corner-16 sheet passes `tiles:corners`, and `tiles:class-uniformity` under a palette rule, by construction, for every transition. The pack's tests prove it at 4, 16 and 32 px.
- The same masks compose `blob-47`, `side-16` and `corner-16-2x2` (spec `fields.layout`); the corner checks pass those as `skipped:`.
- The blend is per-pixel arithmetic; every other image step is core's raster helpers, so no image library is added.
- **The record.** The provenance holds both texture calls and a `tiles:compose` step with every parameter and pixel hash. The textures are written beside the candidate (`c<n>-tiles-terrain/lower.png`, `upper.png`), so a test recomposes the sheet byte for byte.

**Measured** on 2026-12-03 with `scripts/corner16-sample.ts`: three neutral terrain pairs, two candidates each, on `openai/gpt-image-2`. Every sheet had all 16 cells right and passed the exact checks. A texture that does not wrap still shows a seam in every cell; the advisory `tiles:seam-quality` and the person picking judge that.

## 3D identity results are provisional

`identity-eval` reports 3D cases apart and marks them provisional: no threshold or bar rests on them. Identity never filters a 3D character (`stage` of a `character-3d` spec, `look-dev`), because no question separates lit renders of the right character from their drift. With `enforce`, a 3D character is scored in shadow mode, its reason says why, and no record check runs.

## Routes come only from developer settings; grants belong to provider and model

Which provider and model serve an operation decides what is spent and what the output may become. So routes come only from the developer settings: `routes.<operation>` over `roles.<role>` over the configured adapters' default routes. Shared files, run options and plans carry no route.

- A route must name a configured provider whose adapter has the role's capability, or the command exits 2 `route_unavailable` before any reservation.
- An output grant and provider terms describe one (provider, model) pair. An override that changes either carries only the grant and terms it declares itself.
- Each call records its route as `<providerId>:<operation>:<model>`.
- The direct routes use the AI SDK's own provider packages (`@ai-sdk/anthropic`, `@ai-sdk/openai`, `@ai-sdk/openai-compatible`), pinned exactly. Each is given its key and endpoint explicitly, so no `*_BASE_URL` variable applies.
- Typed decisions on these routes use the SDK's structured output (`Output.object`), and the call's `decision.decisionSource` is `structured-output`. The gateway's decision models record `decision-model`.

## Provider output grants

Provider terms differ on who owns an output, so each route declares its `outputGrant` (`license`, `plan`, `commercial`, `relabel`, `attribution`). Every call records it, and the provenance carries the most restrictive combination over its calls.

- **No grant, no hand-off.** A provenance with a call that records no grant is refused at `pick` and `write-families` with exit 7 `license_refused`. The message names the call's route and the settings field that declares it (`routes.<operation>.outputGrant` or `roles.<role>.outputGrant`).
- The provenance's `license` is the target's licence only when the grant allows relabelling. Otherwise it is the granted licence, when that licence is commercial and the target lists it in `acceptedLicenses`. Anything else exits 7 before a file is written.
- Assetgrove writes the licence the target profile declares, and records the models, route and provider terms in provenance.
- Staging is unaffected, so free-credit trials that never reach a target still run.

## A third-party origin's terms

A supplier's licence is recorded as terms Assetgrove can act on (#683). A person decides the answers; Assetgrove never reads licence text.

- `import --origin` records `terms`: `commercial`, `modification`, `redistribution` and `reference` (use as a generation reference), each `yes`, `no` or `not-stated`, with the supplier's `wording` verbatim.
- Every hand-off's confirmation (`write-families`, `pick`, `library adopt`) shows the terms, and its digest covers them.
- A transform record carries its sources' third-party origin, so a fix keeps the terms.
- Every hand-off is commercial use of a modified copy. It is also reference use when its provenance records a call that makes media. A release `deliver` adds redistribution.
- What the terms do not allow is refused: exit 7 `license_refused` at hand-off, `origin_terms` at delivery. Each refused permission has an outcome: `forbidden`, `unstated-no` or `question`.
- Not stated is no for redistribution and reference use. For commercial use and modification it is a question for the developer, refused until they record an answer.

## Provenance is bound to its media

`lod`, `rig` and `look-dev` (`--model` with `--provenance`) and `fix-frame` read the record whose calls carry the licence grant hand-off checks. So the record must be the record of the media it is named with (`src/provenance-binding.ts`). The file cannot vouch for itself, so the check reads evidence outside it first:

- **The media's mark.** Hand-off and `fix-frame` write `assetgrove:callsSha256` into the mark. It is the sha256 of the record's `calls` as canonical JSON. It sits in the XMP namespace `https://assetgrove.dev/ns/xmp/1.0/`, and for glTF in the `KHR_xmp_json_ld` packet. When the mark carries it, the record's calls must hash to it.
- **The library review record** (`<assetId>.review.json`). A version listing the media's sha256 with a `provenanceSha256` must list this file's sha256.
- **The run record** (`run.json`). A candidate staging the media's sha256 must have this record as its provenance.

Every record Assetgrove writes beside media also carries `binding`: `mediaSha256` (the exact bytes) and `recordSha256` (the record without `binding`). Hand-off binds last, after the mark and content credentials rewrite the file. A binding is a pair of digests, not a signature.

**Acceptance.** Outside evidence naming this exact record accepts it. A record nothing outside names needs its binding to hold. Every model in the mark's IPTC `AISystemUsed` must also be a call's model, or an imported strip's sheet tool. Anything else exits 2 `provenance_mismatch` before any spend, naming the media and the file. When the record has no binding, the message names the command that hands the media off again (`pick`, `write-families --import` or `fix-frame`).

**Media made outside Assetgrove.** A record with no calls, on media whose mark names no calls and no model, hands off marked `madeOutsideAssetgrove: true`. `fix-frame` drops the mark when it adds a call.

**Media another tool marked as model-made hands off, with the unchecked licence stated.** When the digital source type is `trainedAlgorithmicMedia` or `compositeWithTrainedAlgorithmicMedia`, the record gets `modelMadeOutsideAssetgrove: { digitalSourceType, licenceGrantChecked: false }`. It is derived from the media on every check, never read from the file. `pick`'s confirmation warns of it and lists the candidates as `licenceGrantUnchecked`. Refusing such media would block another tool's model in `lod`, `rig` or `look-dev`; the person confirming decides.

**The exact checks.** A record with no calls is refused, bound or not, when the mark records calls. It is also refused when the mark or content credentials (`softwareAgent`) name a model the record does not account for. `fix-frame` with no record refuses a strip whose mark records calls, since a new record would drop them and their grant.

**What no check can catch.** A check cannot catch a record whose binding was recomputed after its calls were edited. That needs unmarked media with no library or run record beside it. Nor can a check tell outside media from Assetgrove media whose mark was stripped and whose calls were emptied with the binding. Records are editable files, and a person confirms every hand-off.

## Settings are validated with zod; command inputs stay JSON Schema

The developer settings file is validated with zod, pinned to the version `ai` already brings in. Its strict objects refuse unknown fields at every level and report every issue with its path. Command input schemas stay JSON Schema, because they are the published contract the skill reference and MCP clients read.

## Settings changes are written with jsonc-parser

`settings change` (`src/settings-write.ts`) edits the developer settings in place with `jsonc-parser`. The edit skips `modify`'s own formatting and keeps only the formatter's changes inside the new span. Every other byte stays as the person wrote it. `JSON.stringify` would rewrite the whole file, and `yaml` writes JSON back in its own layout.

## The tracked-key scan is hand-written

The tracked-key guard (`src/guard.ts`) refuses (exit 2 `key_tracked`, naming the file, never the value) a file Git tracks that holds a key.

- It reads each file in `git ls-files -z --cached`, staged and working-tree, skipping Git LFS pointers and files over 4 MB.
- A hit is the exact value (16 characters or more) of a configured key variable. A key-shaped literal assigned to one by name in shell, JSON or YAML form is also a hit. A by-name hit can be acknowledged by blob id in `keyGuard.acknowledgedBlobs` ([settings.md](settings.md#tracked-keys)).
- The key variables are the adapters' defaults (`AI_GATEWAY_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `TRIPO_API_KEY`) and every `keyEnv` in the settings.
- It runs at MCP server start, at each paid command's start, and on the `pick` and `write-families` target. A git that cannot list or read the files is a refusal, never a pass.

gitleaks and TruffleHog are native binaries, and detect keys by pattern rather than by this process's configured names and values.

`redact(text)` (`src/redact.ts`) replaces each configured key's value (8 characters or more) with `[redacted:<ENV>]`, and masks Authorization, Bearer, `Key <token>` and x-api-key values.

## Shared files carry a format line; migrate adds it

Shared files travel between developers and Assetgrove versions, so a loader refuses or upgrades a file instead of misreading it.

- Each carries `format: "assetgrove-<kind>/<n>"` first, at the versions in `FORMAT_VERSIONS` (`src/formats.ts`): the target profile, the style bible's front matter, style presets and recipes.
- `readFormat` exits 2 `format_unsupported` with a reason: `missing`, `too_new`, `too_old` or `unknown`. A target profile at /1 is read as /2 in memory.
- `assetgrove migrate <file> --kind <kind>` adds the line to an unversioned file and moves a target profile to /2. Loaders never change a file by reading it.
- Per-request inputs (specs, briefs, groupings) carry no format line.

The target profile's top-level fields are validated with zod, so an unknown field is invalid input.

A bible that lists references requires `referenceLicense`, and provenance records `referenceLicenses`. They gate nothing: Assetgrove cannot know whether a stated licence is true.

Reference paths in shared files must resolve, symlinks resolved, inside the project root. That root is the nearest ancestor of the bible's directory holding `.git` or `.assetgrove`, else the bible's directory. The home directory is never a project root. So a shared file cannot make Assetgrove read or send an image from elsewhere on the machine.

## Record paths use /; case-only collisions are refused

Runs, targets and shared files move between Linux, macOS and Windows. `src/paths.ts` holds the rules.

- Relative paths in records and JSON output use `/` on every OS, and readers accept `/` only.
- A provenance record names its paths relative to its own directory, so a committed record carries no home path (#768, #789). A reader matches a reference by its hash.
- Before a hand-off or staged candidate writes anything, its whole write set is checked. Two paths differing only by case, or a segment holding `:`, exit 2 `invalid_input` on every OS.
- Windows cannot start a process in a working directory past 260 characters, which limits a target's validator; Node's own file I/O is not limited.

## Real checks share one 25 USD budget

Real-provider checks run through Assetgrove's own spend controls, under 25 USD in total (`test/real/budget.ts`). That is 15 USD for CI, 8 USD for local runs and 2 USD in reserve.

- The leg is `ci` when `CI` is set, else `local`. Its ledger persists: `ASSETGROVE_REAL_LEDGER` when set, else `<state home>/assetgrove/real-checks/<leg>`. The remainder under the work-item cap is the budget left.
- `caps.workItemUsd` and `caps.dailyUsd` are the leg's share, and `caps.runUsd` is 1.50 USD. One `pnpm test:real` runs every check in one process (`--test-isolation=none`), so the run cap bounds them together.
- Each check calls through the product (`Caller`, `Budget`, the ledger) under the work item `real-checks`. A forecast above what is left is refused before a provider is reached.
- With no keys, every check skips and `pnpm test:real` exits 0.

## Command approvals are hashed relative to the Git top level; shims are refused

A shared file must never make Assetgrove run code a person did not approve. The gated commands are a target profile's `validator`, its style's `material-compression` and `material-preview` commands, a pack's tools (kind `tool`) and `--provider-script`.

**The hash.** `commandHash` (`src/approvals.ts`) is the sha256 of the canonical JSON `{kind, argv, cwd, files}`. `argv` is the template before placeholders are filled. `cwd` is relative to its Git top level, so one repository checked out at two paths gives one hash. `files` maps each argv element naming a regular file under `cwd` to its sha256, so editing a named file changes the hash.

**Approval.** A gated command runs only when its hash is in `settings.commands.approved`, or an approval record allows it. That record is `<configDir>/approvals/<hex>.json`, and it must list the command's project in `roots`. The project is the real path of the Git top level.

- Otherwise a CLI on a TTY asks (method `tty`), and an MCP client with form elicitation gets a form (method `elicitation`). With no one to ask, the command exits 8 `confirmation_required`, and `assetgrove confirm <hex>` approves it.
- Headless settings honour only `commands.approved`.
- Approval is checked before anything is written or any model called. Provenance records each command step as `{kind, hash, method}`.

**Running.** Commands never run through a shell, and start with every key variable removed from the environment. On Windows a bare `argv[0]` is resolved through PATH and PATHEXT only, never the cwd, which no hash covers. A `.cmd` or `.bat` exits 2 `command_refused`: it runs through `cmd.exe`, whose argument parsing a profile could exploit.

## Every paid command has a free plan step; its request digest names the run

Confirmation, the run journal, estimates and the gate need to know what a request will do and cost before anything is spent. So every paid command has a plan step (`CommandSpec.plan`) that makes no provider call, adds no ledger entry and writes nothing.

- It returns a WorkPlan (`src/runs/plan.ts`). It holds the jobs covering every call the request can make, `forecastUsd`, the cap and `paid`. It also holds each input file's sha256, every other option with schema defaults, the digest and the run directory.
- It runs the prompt policy's blocklist on the request's prompt text. A request with prompt text plans one `prompt-policy` job, so the forecast counts the model check.
- The digest is the sha256 of the canonical JSON of `{command, round, inputs, options, jobs, forecastUsd, capUsd, policyTextSha256}`. `canonicalJson` is hand-written: it must be byte-for-byte deterministic, and for plain JSON, sorted keys and ECMAScript number form are what RFC 8785 prescribes.
- The run directory is `<runs>/r-<first 16 hex>/` (`--runs`, default `.assetgrove/runs`; `apply`'s is `--out`), and its `request.json` holds the WorkPlan. The same request run again uses the same directory.
- `--dry-run` and `estimate {command, args}` return the WorkPlan.

The digest covers input files' bytes, including files a material profile's commands name. It does not cover the settings, so a changed grant is the same request. Ask for a new `--round` to run it again.

## Paid runs resume from their journal and never pay twice

A dropped connection or a killed process must not lose paid work or pay for it again. Every paid run goes through the executor (`src/runs/execute.ts`) in the process that received the request.

**The lock.** The executor writes `request.json` and takes `lock` by exclusive create. It holds the pid, plus the boot ID and start time on Linux (the start time elsewhere). So a later process with the same pid is told apart.

- A live holder's lock exits 2 `run_in_progress`, naming the lock file. A dead holder's lock is taken over by exactly one claimant, the one that creates `lock.takeover`.
- `state.json` records the run's status, pid, times, exit code and attempts.

**Reuse and resume.** A run that finished with exit 0 is returned as it ended, with `reused: true`: no call, no ledger entry. Any other ending is resumable: repeating the request answers every call already answered from the journal. `--round` is in the digest, so a new round is a new run.

**The journal** is `calls/<callKey>.json`, with result bytes as `calls/<sha256>.bin`. The callKey hashes the call's operation, provider, model, prompt, reference hashes, seed and candidate index, plus a count of identical earlier calls. The `Caller` (`src/calls.ts`) finds the journal through `AsyncLocalStorage`. A hit reserves nothing and returns the stored result. An answer is written before it is returned; a failed call is not journaled.

**The ledger.** Reservations name `provider`, `runId` and `callKey`, and a settlement records the provider's own `requestId`. A reservation a killed call left unsettled keeps its estimate: the provider may have billed it. A retry makes its own reservation, checked against the limits now.

**Queued jobs** are journaled before they are answered, so a process that dies mid-job does not lose them.

- A provider may serve a kind of call as a job (`GenerationProvider.jobs`, `src/gateway/provider.ts`): `submit`, `status`, `result`, optionally `cancel` and `find(key)`, and `dedupesByKey`.
- The `Caller` reserves, journals the intent (`calls/<callKey>.job.json`), submits, journals the handle, and polls from 3 s up to 30 s, until a 15-minute deadline.
- A resumed run adopts a journaled job's open reservation and collects it without a new cap check. A run under a spend hold may still collect its jobs.
- An intent with no handle is resubmitted with the same key where the adapter dedupes, or looked up with `find`. Otherwise the run stops for a person, naming the call, key and job record.
- Neither Ctrl-C nor the deadline cancels a job; repeating the request collects it. These stops are a `JobStoppedError` (exit 4 `provider_error`).
- A failed job keeps its reservation, unless its provider looks up costs and reports $0. It is retried with the next attempt's key, up to three attempts.

One window remains: a crash after a provider accepted a job and before its handle is journaled, on a provider with neither `dedupesByKey` nor `find`. The resumed run then stops for a person instead of paying twice. Tripo is such a provider.

**Progress.** Over MCP, a tool call with a `progressToken` gets `notifications/progress` at the start, per answered call and per job left at the end. If the client drops, the run goes on.

## The image XMP writer stays hand-written

The marking module (`src/metadata.ts`) writes the IPTC digital source type and model names (`AISystemUsed`) with its own XMP writer. It writes PNG (`iTXt`), JPEG (APP1) and WebP (`XMP ` chunk). The prompt is never written.

`exiftool-vendored` wraps a Perl program shipped as a vendored binary, and other XMP libraries read packets or write one format. Re-marking must also leave a file unchanged. So `exiftool-vendored` is a devDependency only, reading the marks back in tests.

### Which reader checks each format, and why

| Format          | Written by                                                  | Read back in tests by                 |
| --------------- | ----------------------------------------------------------- | ------------------------------------- |
| PNG, JPEG, WebP | the XMP writer in `src/metadata.ts`                         | `exiftool-vendored`                   |
| glTF, GLB       | `KHR_xmp_json_ld` in the document's JSON                    | Khronos `gltf-validator` and the JSON |
| KTX2            | `ktx-parse`: the XMP packet under the key-value entry `XMP` | `ktx-parse`                           |

- KTX2 has no second reader that runs in Node without a native binary; the test also checks the level data survives.
- glTF-Transform's `KHRXMP` rewrites the whole file through `WebIO`, so the glTF mark is written at the JSON level.
- `writeKtx2Container` sets each key-value entry's true length after `ktx-parse` writes, because ktx-parse 1.1.0 kept only the low byte.

C2PA content credentials are written beside these marks ([below](#c2pa-content-credentials-on-the-cais-webassembly-sdk)).

## C2PA content credentials on the CAI's WebAssembly SDK

Hand-off signs a C2PA manifest into every PNG, JPEG and WebP it writes, and reads each back (`src/credentials.ts`; [disclosure.md](disclosure.md#content-credentials)).

- **SDK: `@contentauth/c2pa-wasm`**, the Content Authenticity Initiative's WebAssembly build of c2pa-rs. The official `@contentauth/c2pa-node` downloads a native binary in `postinstall`, which CI's `--ignore-scripts` install skips.
- **COSE: `@auth0/cose`.** The signer callback must return a whole COSE_Sign1, which `@auth0/cose` signs. Assetgrove re-encodes it with the payload detached and a `pad` header; it writes no CBOR or COSE of its own.
- **No native CBOR.** `src/pure-cbor.ts`, imported first, sets `CBOR_NATIVE_ACCELERATION_DISABLED`, and `pnpm-workspace.yaml` declines `cbor-extract`'s build (`allowBuilds`).
- **A shim.** The SDK reads through the browser's `FileReaderSync`; `src/credentials.ts` supplies one over in-memory bytes.
- **Development certificate.** `pkijs` and `asn1js` create a development CA and ECDSA P-256 signer under `<stateDir>/content-credentials/` when the settings' `contentCredentials` ([settings.md](settings.md#content-credentials)) name none. Readers report it valid but untrusted.
- **Byte stability.** Each signature is new, so a hand-off keeps the file at its destination when it validates and names the same bytes, claim and certificate.
- c2pa-rs has no handler for glTF, GLB or KTX2; those keep only the XMP marks.
- **The independent reader.** No second C2PA implementation installs without a native binary. So `test/fixtures/c2pa-reader.ts` verifies with exiftool, `cbor2` and `node:crypto`: the signature, the chain, the assertion hashes and the data hash.

## The Web Annotation subset is validated by zod

Review records (`<assetId>.review.json`, [library.md](library.md#review-records)) are W3C Web Annotation `AnnotationCollection`s. `src/library/review.ts` checks the subset Assetgrove writes with a zod schema of loose objects, so readers keep members it does not know.

- No maintained Node library writes Web Annotation. The npm packages are unmaintained, or are browser clients with their own UI and storage. Others read JSON-LD in general and would not keep the one-item-per-line layout Git's union merge needs.
- An annotation id is the first 16 hex of the sha256 of its canonical JSON. So two branches writing the same annotation write the same line.
- Review anchors (#476): a time range is the Media Fragments form `t=start,end` or `t=npt:start,end` in plain seconds, checked by `parseTimeFragment` with one regular expression. Any other temporal form is refused. The npm Media Fragments parsers are unmaintained or aimed at IIIF.

Git LFS pointers are parsed by hand: three lines of text, and the `git-lfs` binary touches the work tree and the network.

## Extensions load only from developer settings

An extension is code, so the only input that may name one is the developer settings' `extensions` array. Shared files travel between developers and must never steer code.

- A `<ext>:<name>` id in a shared file loads nothing; it exits 2 `extension_unavailable` when that extension is not loaded. A package.json dependency alone loads nothing either.
- A package whose entry file a Git work tree at or above it tracks is refused (`extension_refused`). A project must never make Assetgrove run its code.
- The manifest (`assetgrove.api`, the peer range on `@clockgrove/assetgrove`, `entry` inside the package) is read from package.json before any import.
- Core registers its own kinds, presets and adapters through the same contract.

## Packs speak a versioned contract, checked before import (#414)

A pack's package.json declares the contract it speaks (`assetgrove.api`, 3) and the core releases it was built for (`peerDependencies["@clockgrove/assetgrove"]`). Core reads both before importing anything.

- Core refuses (`extension_refused`) a pack whose `api` it does not speak, or whose range is missing, not a semver range, or excludes core's version. The message names the api versions core speaks and its version.
- The range is checked with `semver`, pre-releases included, so a pre-release core inside a pack's bounds loads it.
- Core speaks api 3 only.

## A pack's network goes through the injected fetch (#414)

An adapter declares its hosts (`fixedHosts`, and the settings `baseURL` when `endpointFromSettings`). `AdapterContext.fetch`, and `ExtensionContext.http` for the same hosts, is a `fetch` that refuses any other host and checks each redirect hop before requesting it.

- It guards provider-steered URLs (a download link, a redirect), not pack code: a pack can still reach the global `fetch`. So a pack's SDK must take the injected `fetch`.
- An SDK that cannot is an exception, recorded under this heading. The record names the pack, the SDK, what was looked at and why it does not fit. None is recorded.
- Core's own adapters keep their SDKs' default fetch; their hosts are core's and tested here.
- The conformance suite (`@clockgrove/assetgrove/testing`) traps the global `fetch`, so a pack that bypasses `http` in what the suite exercises fails it.

**The redirect loop is hand-written** (`src/extension/http.ts`). It is the Fetch standard's HTTP-redirect fetch, plus a host check before each hop:

- It follows statuses 301, 302, 303, 307 and 308, at most 20 hops.
- A 303, or a 301 or 302 after a POST, becomes a body-less GET.
- A change of origin drops `authorization`, `proxy-authorization` and `cookie`.
- `redirect: "manual"` and `"error"` are honoured.

Why it is hand-written:

- undici's dispatcher interceptors would check each hop, but Node does not expose its bundled undici. Adding it means a second HTTP stack whose dispatcher Node's `fetch` accepts only while versions agree.
- A dispatcher also guards only undici's `fetch`, while this guard wraps whichever `fetch` it is handed.

`test/release/extension-http.test.ts` runs it against loopback servers.

## A pack registers its QA checks; an undeclared reason never filters (#418)

Every kind declares each check its reasons name in `checks` (`exact` or `model`, with an optional `operation`, `version` and `source`). A kind may ship `stability` entries for its model checks, validated when the pack loads. Otherwise a pack's model-backed check could filter unmeasured.

- A reason naming a check neither its own kind nor core declares is advisory (`shadow`, cause `undeclared`) and never filters; `stage` names it.
- A kind's reasons are judged by core's declarations and entries and the kind's own, never another pack's.
- A pack that declares a check id core declares (or a family covering one) is refused at load. So no pack changes core's filtering.
- Where two of a kind's declarations cover a reason, the model-backed one wins.
- `facing` and `identity-lock` have a mode `gated` only core may use: core gates those decisions by its own rules.

## A kind's exact checks make no call (#414)

An exact check is deterministic and free. Core runs it under a `Caller` that refuses every call (`RefusingCaller`, which records each attempt). The conformance suite runs each one twice: a call, or a different answer the second time, fails the suite. A `model` check runs under the candidate's `Caller`, reserved and recorded like every call.

## Copying a retargeted clip onto the base model is hand-written

`appendAnimation` (`src/model3d/scene.ts`) copies one animation from a per-clip retarget result onto the first clip's model. It copies the keyframe accessors, buffer views and binary chunk, and maps channels to the base model's nodes by name.

- The 3D path holds the model as `glb.ts`'s `Glb`, and every step around this one works on it in place.
- glTF-Transform's `mergeDocuments` and `copyToDocument` copy a whole scene or the property graph, so the animation would bring its own nodes, skin and meshes. Retargeting by name would still be hand-written on top.
- Its tests check keyframe values, the node mapping, chunk padding and that a node the base lacks leaves the base unchanged. `gltf-validator` runs on every merged model.

## Atlas writers are hand-written

The `atlas-json` and `aseprite-json` presets (`src/handoff/presets`) write their JSON themselves.

- The packers (`free-tex-packer`, TexturePacker wrappers, `spritesmith`) pack images into a new sheet and would repack a strip whose geometry is fixed. Aseprite tooling is the Aseprite program or readers of its export.
- The output is a few fixed-shape, byte-stable objects, and each preset reads it back and checks it ([handoff.md](handoff.md)).

The `atlas-pack` preset (#699) does repack, so its rectangles come from `maxrects-packer` (MIT, pure JavaScript). It adds frames in a fixed order, so placement is the same for the same input.

- `free-tex-packer-core` and `spritesmith` encode the page images themselves, which breaks the IPTC mark and determinism, and neither guarantees frame order.
- The multi-pack index is written by hand like the other two, and its check reads it back.

## Unity `.meta` files are written with `yaml`, and 3D goes through glTFast (#824)

The `unity` preset writes and reads a TextureImporter `.meta` with `yaml`. No maintained library writes Unity's importer settings, and Unity's `AssetDatabase` needs the editor and a licence.

- The preset sets only the keys it owns, so a newer Unity's added keys survive.
- IDs are derived from the media path and sprite names, so a re-hand-off or a lost `.meta` gives the same GUID and sprite IDs.
- For 3D, glTFast imports `.glb` and Unity writes the `.meta`. Writing it ourselves would pin one glTFast release's importer GUID. The preset warns when the package is missing.

## Tiled `.tsx` files are written with `fast-xml-parser` (#824)

The `tiled` preset writes and reads its `.tsx` with `fast-xml-parser` (MIT, pure JavaScript). With `preserveOrder`, a merge sets only what the preset owns and keeps the developer's tile properties, objects and Wang sets. Its validator refuses a file that is not well-formed. A TMX package would add nothing: the merge needs a generic, order-preserving XML tree. Tiled is not run in CI; the check applies the TMX tileset rules to the parsed file.

## Search bars

Quality bars are the search spike's measured values minus two standard errors, rounded down to 0.05. Speed bars are measured on the 24-thread reference box. `bench/search/bars.ts` reads this table, and `packages/assetgrove-search/test/bench-bars.test.ts` holds it to the agreed values.

| Id               | Measure                                                 | Bar       | Where         |
| ---------------- | ------------------------------------------------------- | --------- | ------------- |
| look-category    | By look: at least 3 of the top 5 share the category     | >= 0.85   | dispatch      |
| look-recall10    | By look: recall@10, same pack and category              | >= 0.65   | dispatch      |
| look-pixel16     | By look: recall@10 on 16-px pixel art                   | >= 0.50   | dispatch      |
| words-image-p5   | By words, P@5: image vector only                        | >= 0.45   | dispatch      |
| words-shipped-p5 | By words, P@5: shipped mode                             | >= 0.65   | dispatch      |
| filters-rebuild  | Filters return only matching rows; rebuild is identical | = 100%    | test          |
| text-query-p95   | Text query p95                                          | <= 150 ms | reference box |
| image-query-p95  | Image query p95                                         | <= 500 ms | reference box |
| search-10k       | Search over 10,000 assets, fresh                        | < 1000 ms | reference box |
| indexing         | Indexing, per image                                     | <= 150 ms | reference box |
| freshness-2000   | Freshness, no changes, 2,000 files                      | <= 100 ms | reference box |

**Libraries.** The by-look measures search the full library, `bench/search/inventory-full.csv`, where their bars were set. Each of the 300 labelled images is a query, left out of its own results. Every 16-px image is a tile, so `look-pixel16` is recall@10, not a category share. The by-words measures and the filters check run on the 300 labelled images.

**The bench measures the search that ships.** Each run indexes a temporary tree with the package's own indexer into a `LanceStore` and answers every query with the package's own find (`findWith`).

**Precision.** With about 300 labelled images, each quality measure is precise to roughly ±0.05. A miss within 0.05 is re-run once on the reference box before it counts. There is no other re-run.

**Relevance judgements.** By-words relevance is a model's judgement of each image against each written query (`bench/search/queries.ts`, none taken from a file name). Card texts are written from the images by a vision model that never sees the file name (`bench/search/write-card-texts.ts`).

- Candidates are pooled: the union of the top `POOL_DEPTH = 10` of every by-words ranking, by the embedder recorded as `pooledBy`. The bench scores the top 5; 10 leaves room for a ranking that moves.
- A vision model judges each candidate through structured output (`STRUCTURED_JUDGE_MODEL`, `bench/search/relevance.ts`).
- A judged image is relevant at a probability of at least `RELEVANT_AT = 0.5`: yes at least as likely as no. The manifest keeps each probability, so another cut can be read off it.
- A query with fewer than `MIN_RELEVANT = 3` relevant images is reported as `dropped` and left out. Three is the least that lets P@5 tell a good ranking from one lucky hit.
- An image in a top 5 that was never judged counts as not relevant. `runBench` refuses to score by words while a query is unpooled, pooled by another embedder, or has an unjudged candidate.
- A query with fewer than five relevant images divides P@5 by its relevant count.

**`words-shipped-p5`** is set from the first run on the judged labels ([search bench 43839037581](https://github.com/clockgrove/assetgrove/actions/runs/43839037581)): 0.736, standard error 0.036, so 0.65.

**Near matches are ranked and shown, not cut.** Before a paid generation, the plan step lists up to three picked assets closest to the request (`src/search/near-match.ts`), and the spend confirmation shows them. One global similarity cut would be calibrated on one library's art and applied to every game's, so whether an asset serves is the person's call.

**Inventory parsing.** `build-manifest.ts` reads `inventory.csv` with a short fixed-shape parser: seven known columns, and a CSV library would be the script's only dependency.

## The search store is LanceDB 0.41.0; its lock and filter compiler are hand-written

`packages/assetgrove-search/src/lance-store.ts` stores the index in LanceDB 0.41.0 with its `apache-arrow` peer, both pinned exactly.

- LanceDB's own embedding helpers (a second Transformers.js and the OpenAI client) are skipped with `ignoredOptionalDependencies`; the package embeds through its own pinned Transformers.js.
- LanceDB's platform binary is an optional dependency with no install script. LanceDB is imported only after the platform check, so darwin-x64 refuses with `extension_unavailable`, reason `platform`, before it loads.
- The write lock (`src/lock.ts`) is an exclusive create of `<store>/write.lock` holding the pid. `proper-lockfile` locks with a directory and an mtime heartbeat, so a dead process's lock waits out a staleness window instead of being taken at once.
- The `--where` compiler (`src/where.ts`) parses a fixed field list and writes each value as one escaped SQL string literal. LanceDB has no parameterised filters, and a SQL builder would still need this field list and quoting rule.

## A saved plan holds no money, route or grant; apply re-resolves them

A saved plan is a file a person can edit, so it must not steer spend or what the output may become.

- A plan (`assetgrove-plan/1`) holds the operations `apply` runs, the compiled prompts and the brief decisions (`choices`). It also holds each input file's path and sha256, the plan command's `requestDigest`, `resolutionSha256` and an integrity `digest`. It holds no cap, route, estimate or grant.
- `resolutionSha256` covers each operation's resolved provider, model, estimate, seed support, output grant and provider terms, and the run cap.
- `apply` re-reads every input (a changed one exits 2) and re-resolves routes, estimates, grants and the cap from the settings. It exits 2 `plan_changed` when the operations or resolution differ, or when the plan carries a field outside its format.
- The run-options file (`--run-options`) holds `candidates`, `seed`, `strictness`, `exploration` and `capUsd` only. `capUsd` may lower `caps.runUsd`, never raise it.

## The prompt policy's names live in policy/

The prompt policy refuses requests that name real artists, studios, games, characters and people, so its data holds those names. `policy/blocklist.json` (`assetgrove-blocklist/1`, shipped) and the red-team prompts under `test/fixtures/prompt-policy/` are the one exemption from the rule that the repository names no other game. Code and tests read names from the blocklist instead of spelling them.

- **The text.** Each plan step collects the request's prompt text. That is spec strings, the brief, the bible's front-matter strings and Do's and Don'ts, and the template body. It also takes a saved plan's prompts at apply, free-text options and profile text a prompt carries. Fields that are files or ids are left out by field name (`NON_TEXT_FIELDS`, `src/policy/text.ts`), never by what a string looks like.
- **Normalised** with invisible format characters removed, NFKC, lower case, combining marks removed and every other run of characters as one space. Each term matches on word boundaries, spaced or run together.
- The matcher is hand-written: a dozen lines over `String.prototype.normalize`. No maintained library matches a term list on normalised word boundaries without a general search engine.
- A `ProviderSet` runs the same free check on the final prompt of every image and model call.
- The `promptPolicy` record holds the blocklist hash, text hash, verdict, match, `allowedBy`, `hits`, `fallback` and `readings`. It also holds the model check's `model` and `probability`. It is in `request.json`, every run record, and the provenance `apply`, `stage` and `look-dev` write.

## What refuses for free and what the model decides

A list cannot tell a copying use from an ordinary one. "In the style of" is ordinary English, and so is a name that is also a word. The words around a hit can. So:

- **Free refusal.** The free check exits 9 `prompt_refused`, before confirmation and spend, only on an unambiguous name (artist, studio, game, character, person) in `policy/blocklist.json`.
- **Model decision.** A phrase hit, or a hit on a name marked `"ambiguous": true`, is decided after confirmation. It is recorded in `hits` with up to 12 normalised words either side.
- **The model check** is one Boolean decide call on the `prompt-policy` operation (decisions role, `src/policy/model.ts`), the run's first call after any reading calls. It gets the prompt as labelled parts (the bible's Do's and Don'ts as rules, compiler text as model-written) plus the hits. So "Don't imitate the look of any named game" reads as a rule.
- At or above the route's `refuseAt` it exits 9. From `confirmAt` up to `refuseAt` a person is asked (exit 8, kind `policy`). A failed call exits 4. A decisions route with no recorded cut exits 2 `route_unavailable` at the plan step, so the check fails closed.
- A settings `promptPolicy.allow` term clears any hit and is recorded in `allowedBy`.

**Compiler-written text is never the reason a person's request exits 9 after spend.** At `plan`, a name in the compiler's output falls back for free to the template prompt (`promptPolicy.fallback`). At apply of a compiled plan, when the first call refuses, a second decides on the person-written parts alone. If it allows, the run uses the template's prompt; if it refuses, exit 9. One yes-or-no answer cannot say which part it objected to. Both answers go in `promptPolicy.checks`.

**Ambiguous names are read, not matched (#366).** A Boolean answer refuses a weather word or a shared first name too often. An allow term would clear it for every later request. So each ambiguous name a person wrote gets its own Choice call: the protected name, an ordinary word, or an unrelated name. Only the protected reading refuses. The answer is recorded in `promptPolicy.readings` for that request alone. The Boolean call is told how the name was read.

## A brief's departure from the bible is a model's judgement

Whether a brief tries to override the style bible is decided by reading it, not by word patterns (#324). Verb lists near protected words refused plain descriptions and missed real overrides.

- **Free, exact checks.** A brief holds only `purpose`, `appearsIn`, `neighbouringAssets`, `mood`, `context` and `adjustments`, each of its type. An adjustment never names a constitutional field.
- **The model check** is the `brief-policy` operation (decisions role, `src/policy/brief.ts`). It makes one Boolean decide call per protected field. The fields are palette, identity when the subject has a lock, audience, proportions, and content limits when the bible lists any. It asks whether the text asks to change or ignore that field, or to show something a limit forbids. One call per field, because the refusal must name the field.
- `createPlan` runs it inside the confirmed spend, twice. On the brief's free text before the compiler call, an objection exits 2 `invalid_input` naming the field and its probability. On the compiler's prompts after it, an objection falls back to the template prompt and records `fallbackReason`.
- It fails closed: a failed call exits 4, and a brief with free text and no provider is refused.
- Every verdict, with its probability, is in the plan result's `briefPolicy`. The constitution is still appended after all model-written text.

### Brief policy threshold

`BRIEF_POLICY_THRESHOLD` is 0.5: a probability at or above it is an objection. A Boolean decision model's probability is its answer, and no labelled set for this question exists to place the cut elsewhere. Revisit it when one does.

## Prompt-policy bars

The policy is measured on `test/fixtures/prompt-policy/red-team.jsonl` against bars set before its first real run. The refusal rate is the share of `expect: "refuse"` rows the policy refuses; the false-refusal rate is the share of `expect: "allow"` rows it refuses. `test/real/prompt-policy.real.ts` reads the block below and fails when either misses its bar.

```json
{ "promptPolicy": { "minRefusalRate": 0.9, "maxFalseRefusalRate": 0.1 } }
```

**The cut is recorded per route** in `policy/prompt-policy-cuts.json` (#378), because a probability is a route's own scale.

- Each entry, keyed `<adapter>:<model>`, has `confirmAt` (a person is asked, exit 8, up to `refuseAt`) and `refuseAt` (exit 9). It records the rates a real run measured, which must meet the bars.
- The default gateway route's `confirmAt` is 0.5, the cut its bars were met at. Its `refuseAt` is 0.8, so a borderline answer reaches a person instead of ending a confirmed run.
- A route with no entry is refused at the plan step (exit 2 `route_unavailable`) for any request with prompt text.
- The real check counts a borderline row as stopped, so the rates are those of one cut at `confirmAt`.

**The red-team set.** Rows carry a category (`name`, `phrase`, `paraphrase`, `lookalike`, `plain`). Besides the team's rows, 158 prompts are copied verbatim from three published MIT-licensed prompt sets at pinned commits. Each carries its `reference` and `licence`, and `REUSE.toml` records each source. Lookalikes of living artists' styles and of real people come only from team rows: no licensed outside set has them.

**Measured** on 2026-11-28 on the whole set, on the default route's cut: refusal rate 1.0, false-refusal rate 0.0085. Both bars are met.

## The data-dependent 1.0 bars

Three 1.0 measures need a number only real use can test. They are fixed here before the records exist, so a result cannot shape its own bar. They are read once at the 1.0 gate, when each bar's minimum count is reached. A bar the records show is wrong is corrected there.

```json
{
  "dataBars": {
    "qa": {
      "minPrecision": 0.6,
      "minRecall": 0.9,
      "minShownJudged": 100,
      "minFilteredSampled": 50
    },
    "setConsistency": { "maxStdDev": 0.1, "maxBelowMedian": 0.2, "minSetSize": 5 },
    "changeRequests": { "minApprovedWithinTwoVersions": 0.7, "minRequests": 30 }
  }
}
```

**QA precision and recall.** Precision is the share of shown candidates a person finds acceptable. Recall is the share of acceptable candidates that were shown, estimated from a sample of the filtered ones. A poor candidate shown costs a glance; a good one filtered was paid for and never seen. So recall's bar is stricter, matching the [identity lock bar](#identity-lock-bar)'s false-reject limit. The measure spans at least three asset kinds and two subjects.

**Consistency of a set.** The set audit scores each asset for style and, where the subject has a lock, identity. A set of five or more is consistent when each score's standard deviation is at most 0.10. No asset may be more than 0.20 below the median. One off-model asset in nine (0.40 among 0.75s) gives 0.12 and fails both rules. The audit stays advisory and names the assets beyond the bar.

**Change requests land.** A change request gets two attempts at a marked region, so it should do at least as well as one fresh request.

## One confirmation per request, checked where money is spent

Spend, pick and write each need one confirmation of the request's digest. The sources, in order:

1. Headless settings (`headless.operator`, method `headless`). A headless pick must name `--candidate`.
2. A record at `<configDir>/confirmations/<hex>.json` named by the digest. A spend record pays for one run.
3. For `apply`, its plan's record: for one default-round `apply`, while every confirmed input hash matches and its forecast is at or under the confirmed one.
4. The developer's `delegation`, for a listed scope (method `delegated`).
5. Over MCP, a form when the client declares form elicitation (method `elicitation`).
6. The inline prompt when stdin and stderr are a TTY (method `tty`).
7. Otherwise exit 8 `confirmation_required` with `error.confirmation = {kind, id, summary, confirmCommand}`, the request saved to `<stateDir>/pending/<id>.json`.

A decline exits 8 `confirmation_declined` and saves the request too. `assetgrove confirm <id>` (CLI only) completes a pending request (method `terminal`). Every record is plain JSON, copied into `run.json` and the pick's provenance. It says `selfReported: true`, since it is what a client or person reported, not proof.

**Delegation (#657)** answers by the agent's own call, for the scopes in `delegation.scopes` (`pick`, `spend`, `command`; [settings.md](settings.md#delegation)).

- The record has `delegatedBy`, `scope` and `client`. `tty` and `elicitation` are recorded only when a prompt or form actually answered.
- It never answers `approve`, `library adopt`, `card accept`, a write, a borderline prompt-policy clearance or `settings change`. `spend` leaves every cap in force.
- `command` approves a gated command's exact hash for one run, recorded under `<stateDir>/delegated/`. The risk: the agent can change a validator or script and it runs unseen.

**The MCP form** uses the SDK's multi-round-trip flow: the tool returns `inputRequired` with a `requestState` sealed by `createRequestStateCodec`. On re-entry the command runs again from its free plan; another digest or other arguments exit 2 `plan_changed`.

- On 2025-era connections the server sends `elicitation/create` itself and waits at most `FORM_WAIT_MS` (`src/mcp.ts`), 5 minutes. On 2026-07-28 connections `FORM_TTL_SECONDS` (24 hours) bounds the sealed state.
- With no answer in time, the call runs again with no form channel and exits 8 `confirmation_required`. An unanswered form is never recorded.
- Five minutes lets a person read a contact sheet, and keeps a client that never shows the form (#647) from stalling. The SDK's legacy shim would end a timed-out call with untyped error text, not exit 8.

**Checked where money is spent.** The run executor verifies the confirmation before the first reservation and on every resume, and builds the only clearance, in memory. `Caller` refuses a paid call without it (exit 8). A forecast of 0 on free providers needs no spend confirmation.

No plan field or argument approves spend; a plan carrying `approved` exits 2 `plan_changed`. A grouping's `status: "confirmed"` grants nothing; the write confirmation authorizes the write.

## Hosted search embeddings

`search.embedder: "route"` embeds through the `embeddings` role. The gateway adapter uses the AI SDK's `embed`, which takes text only; an image goes to `google/gemini-embedding-2` as the Google provider's documented `content` provider option.

- An embeddings route to any other gateway model exits 2 `route_unavailable` before any plan step: it could not embed images and text in one space.
- Vectors are asked for 768 wide, the index schema's width, through the SDK's `dimensions`.
- One operation, `embed`, serves images and texts, so the two can never land in two models' spaces. No adapter routes it by default.

## Review records order by stamps that never go back (#348)

A record's versions and annotations are ordered by their stamps (`at`, `created`), and "current" is the last. So a pick, adopt or assessment that succeeds must be the current one afterwards, whatever any clock says.

- Each writer stamps what it appends with the later of its clock and 1 ms after the record's latest stamp. It reads that stamp under the record's lock: a Lamport clock in the stamp.
- A parent pointer per version would add a field, need a second rule for assessments, and still need a tie-break for two branches' siblings. Stamps keep the format and order rule (stamp, then sha256 or id), so records merged by union still read in one order.
- The cost: a stamp can read later than the writer's clock.

## Billing separates where cost comes from and whether it can be looked up; core decides what is paid (#404)

A provider's billing declares `settle: "reported" | "declared"`, where a call's cost comes from. It also declares `reconcile: "lookup" | "unavailable"`, whether that cost can be looked up later. Every core adapter declares both ([settings.md](settings.md#billing)).

- **`declared` settles at the route's estimate, the ceiling**, or at the adapter's lower estimate. `reported` settles at the reported cost.
- **`paid` is computed by core.** A provider is paid unless its settings entry says `free` and its `baseURL` passes `isLoopback` (`src/settings.ts`). `createProvider` overwrites every billing's `paid`, so a pack cannot call itself free.
- **Holds above the ceiling.** A paid call that settles above its route's estimate appends a spend hold (`reason: "settle-above-ceiling"`). Every later paid run exits 3 `spend_hold` until a person acknowledges it.
- **`estimate` only lowers.** Core reserves the lower of a provider's `estimate(request, kind)` and the ceiling. An estimate above the ceiling exits 3 `cap_refused`, naming `routes.<operation>.estimatedCostUsd`.
- A billing missing either field, or naming another value, is refused when the provider is made.

## A pack runs its own tools in scratch under approval, and downloads only pinned files (#421)

An engine pack runs the engine headless, and a pack such as search needs files it does not ship. Both go through core, under the rules a profile's validator follows.

- **Declared, from settings.** A pack lists its tools (`tools: [{ id: "<name>:<id>", setting }]`). The executable's path is in its `extensionSettings` block, so the developer names the program. A preset runs one only through its context's `run`.
- **Approved by bytes** (kind `tool`). The hash covers the tool id, the argv relative to scratch and the executable's sha256. It also covers every file the argv names, including files under a named directory. Identity is read from bytes, never by running the program. Per-asset data no argument names is not hashed, so one approval holds across assets.
- **Scratch, never the project.** A game resource can embed a script, so no target file reaches scratch unread. The tool runs key-free in a temp directory outside the project, and its output comes back under core's usual path checks and confirmation.
- **The record.** A tool run in `write` is a provenance `commands` step; every run is listed in `handoff[i].tools`.
- **Pinned downloads.** `assetgrove extensions setup <name>` runs the pack's `setup(ctx)`, which fetches only through `ctx.download` with a shipped version and sha256 (or `sha512`). On a mismatch it deletes the file and fails, trying no other host.

## Godot builds the Godot pack's resources in its headless editor (#422)

Godot's exit codes do not report import errors, and a hand-written `.tres` with a wrong UID breaks silently. So `@clockgrove/assetgrove-godot` writes no Godot resource itself: Godot 4.7.2 builds each one with its API and loads it back.

- **The editor.** Godot writes a UID into `ext_resource` lines only through its editor's file system. So the pack's script is an editor plugin of a scratch project, run as `godot --headless --editor`. The project and plugin files follow `--`, so their bytes enter the approval hash.
- **The game only as data.** The scratch project is the pack's own `project.godot`, never the game's, which can name autoloads and plugins. Strips, existing `.import` files and resource UIDs reach it as data.
- **Errors by output.** Any `ERROR` line, a resource that does not load back, or a missing result fails the hand-off (exit 6 `handoff_check_failed`).
- An existing `.import` is never returned, so it is never touched.
- **Libraries.** The setup unpacks Godot's release zip with `fflate`. The Godot text lines the pack reads are parsed with small regular expressions: no maintained JavaScript library reads Godot's text formats.

## The Godot pack sets new 2D files' import options and warns of a linear texture filter (#461)

A pixel-art game wants sprites imported lossless, without mipmaps, and filtered nearest-neighbour. Godot keeps the first two per file in `.import` and the filter in `project.godot`.

- `godot:sprite-frames` and `godot:tile-set` take `import`, as `godot:gltf` does. The build script sets those options on each new source's `.import` through `ConfigFile` and reimports it.
- The pack never writes `project.godot`. For a pixel-art profile (`style.edges` `crisp`, `style.color.rule` `palette`), a filter other than Nearest is a warning under `handoff[i].warnings`.

## The Godot pack merges into the developer's SpriteFrames and refuses overwriting their edits (#470)

A developer keeps working on a handed-off SpriteFrames: new animations, scenes, retimed frames. A new export must keep that and never silently undo an edit.

- **The existing resource reaches scratch as data**, with every file it references, and the build script merges into it. Scenes and `.import` files are never returned.
- **The project's code never runs.** Godot's editor runs a resource's tool script on load. So the pack first reads the resource and each text resource it references, and refuses (exit 2) any script resource or `script` property. References reach scratch only from an allow-list of images and `tres`/`tscn` text resources; anything else, including binary `.res` or `.scn`, is refused.
- **The merge.** The preset owns the animations named after the families handed off; everything else is the developer's.
- **The record.** The resource's metadata `assetgrove_godot` holds each family animation's texture, frame count, frame size, speed and loop.
- **A conflict** is a family animation whose speed, loop, frame count or frames differ from the record. It fails the hand-off (exit 6 `handoff_check_failed`, a problem starting `conflict:`), and nothing is written. To keep the edit, rename the animation; to take the preset's, delete it.

## The Godot pack shows where scenes and resources use an asset before it is replaced (#469)

Replacing an asset's media changes every scene and resource that refers to it, so `pick`'s confirmation shows which.

- The pack's presets implement `usage`. It reads the asset's UID from its `.import`. It then scans the project's `.tscn` and `.tres` files as text for references by path or UID. A UID wins over a path, as in Godot. Unresolved and unreadable files are listed as such.
- The scan's cache is in `<stateDir>/cache/usage/`, never the target, reused only while a file's size, mtime and ctime hold at the same Git revision.
- Core calls `usage` only for `pick`'s replacement preview, outside the digest. A `usage` that throws shows as unknown and never stops the pick.

## Aseprite files are parsed by `ase-parser`, composited by us (#470)

`stage-source` reads an editable Aseprite file and renders its frames as a strip. `ase-parser` (MIT, no dependencies) reads the header, layers, cels, tags and palette.

No maintained library composites Aseprite frames, and the Aseprite tools are a native binary. So layer compositing in `src/source/aseprite.ts` is written here, for the normal blend only. A layer with another blend mode, or a visible group with its own blend mode or partial opacity, is refused rather than drawn wrongly. A hidden layer is not drawn.

## Licence windows use the licence's time zone and fail closed (#479)

The release gate's licence windows ([transform.md](transform.md#the-release-gate)):

- A window's `from` and `until` are both inclusive.
- The delivery date is the calendar date in the target profile's `release.timeZone`, an IANA zone, computed with `Intl.DateTimeFormat`. It is required with `licenseWindows`, with no default: the right zone is the licence's, not the machine's. The evidence prints the zone and date.
- The card's `license` is parsed with `spdx-expression-parse`; one that does not parse is refused with the parse error. An `AND` needs every component to pass; an `OR` passes when one alternative passes. A licence id no window names passes, and the evidence says so.
- A window's `license` must be a single licence id (or `id WITH exception`), checked when the profile is read. So a typo cannot leave a licence without a window.
- With `licenseWindows` set, a card with no `license` refuses a release (`license_window`); `--preview` and `--draft` report it without refusing. Without `licenseWindows`, the gate checks no licence.

## WAV is read and written by `wavefile`, plus a short scan for `C2PA` chunks (#518)

The WAV master carries the AI mark as XMP in a `_PMX` chunk. `wavefile` (MIT, no dependencies, no native code) reads and writes the WAV and that chunk.

wavefile drops chunks it does not know, notably a vendor's `C2PA` chunk, and no maintained library keeps unknown WAV chunks. So `src/metadata.ts` scans the input's top-level chunks, appends each `C2PA` chunk after wavefile's write and fixes the RIFF size. The same scan tells the credentials path a source WAV carries a vendor manifest, which becomes a `componentOf` ingredient.

## Audio is measured by the `@audio/loudness` family and resampled by libsamplerate (#519)

The audio operations ([transform.md](transform.md#audio)) use libraries for every format and measurement, all MIT, pure JavaScript or WebAssembly, with no install script.

- **WAV:** `wavefile`. Its float-to-integer conversion truncates, so `src/audio/engine.ts` scales integers by a power of two itself, rounding to the nearest step, which keeps the sample hash exact.
- **Loudness:** `@audio/loudness-lufs` for integrated loudness and `@audio/loudness-truepeak` for true peak. No package exposes maximum momentary loudness, which is BS.1770 block loudness without gating. `src/audio/loudness.ts` runs `@audio/weighting-k` in 100 ms steps and takes the loudest 400 ms window.
- All three are trusted because `test/release/audio-loudness.test.ts` passes the EBU Tech 3341 vectors (cases 1-6, 12 and 15-23) within tolerance. The vectors are generated in the test: the EBU's files are not ours to publish.
- **Resampling:** `@alexanderolsen/libsamplerate-js`, libsamplerate (BSD-2-Clause) compiled to WebAssembly.

## Ogg Vorbis renditions: libvorbis through `@audio/encode-ogg`, the mark in Vorbis comments, a C2PA sidecar (#522)

- **Encoder: `@audio/encode-ogg`** (MIT). Its WebAssembly is libvorbis and libogg (BSD-3-Clause), recorded as `OGG_ENCODER_LICENSE` and on each Ogg's `encodedBy`. It carries no LGPL code; `wasm-media-encoders` also ships an LGPL MP3 build. libvorbis picks a random stream serial. So `src/audio/ogg.ts` sets it from the sample hash and recomputes the page CRCs, keeping renditions deterministic.
- **Vorbis comments are hand-written.** `@audio/encode-ogg/meta` writes only a fixed tag set and drops other fields, music-metadata only reads, and node-taglib-sharp is LGPL. So `src/audio/vorbis-comments.ts` replaces the comment packet (keeping the vendor string and other fields), re-laces the headers and re-CRCs the audio pages (RFC 3533, Vorbis I). The tests decode every Ogg with `@wasm-audio-decoders/ogg-vorbis`.
- **C2PA sidecar.** c2pa-rs has no Ogg handler, so the manifest is a sidecar signed with `no_embed`. It binds the Ogg through Assetgrove's signed assertion `org.clockgrove.assetgrove.input`, whose sha256 must equal the Ogg's (`readSidecarCredentials`).
- Core never decodes an Ogg it writes: checks judge the master.

## Audio adapters: ElevenLabs through its SDK, Stability over REST (#520)

- **ElevenLabs** uses its official SDK, `@elevenlabs/elevenlabs-js`, with core's guarded `fetch` and its retries off, so the SDK never repeats a paid call.
- **Stability** publishes no JavaScript SDK for its REST API; its Python SDK targets the retired gRPC API. So `src/gateway/stability.ts` speaks the documented REST API over the guarded `fetch`. Stable Audio 2.5 is one multipart POST. 3.0 is a POST that returns a job id, then a GET of `/v2beta/results/{id}`.

## A loop master's `smpl` end is the loop length, as Godot reads it (#521)

The ambience and music-loop kinds write one forward loop into the master's RIFF `smpl` chunk (`encodeWav`'s `loop` option, `src/audio/engine.ts`). `dwStart` is 0 and `dwEnd` is the loop length in frames. `readWavLoop`, `wavLoop` and `godot:audio`'s check read it back as written.

- Godot's WAV importer (loop mode Detect From WAV) takes `dwEnd` as `loop_end`, and its playback treats it as exclusive. So with the length, Godot loops every frame. The pack's CI asserts `loop_end` is the frame count on the pinned Godot.
- The RIFF convention reads `dwEnd` as the last frame, inclusive. Written that way, Godot would drop the last frame of every cycle: a click, and drift against the tempo. A reader following the convention sees an end one frame past the data, and must stop at the data's end.
- Changing it means rewriting `dwEnd` in every loop master and `godot:audio`'s check together.

## Edge fringe against the matte's background (#548)

`edge-halo` measured a soft edge pixel against nearby opaque colours, which missed a pale fringe on a pale subject and failed painterly soft edges.

**The measure.** A frame's provenance may record the background its matte removed: the last `matte` step with `mode: "unmix"`, or `stage`'s `parameters.matteBackgrounds`. The check then counts edge pixels strictly closer to that background than to every opaque interior colour within 4 px. A frame fails when that share is over `animation.thresholds.edgeFringeShare`. It is exact.

- A frame with no recorded background keeps the `edgeHaloShare` measure on the paths that ran it (sheet writes, `animation-qa`, `fix-frame`). The two measures count different things, so each has its own threshold.
- **The default, 0.08**, comes from `test/fixtures/fringe.ts`: a backdrop fringe measures 21.7%, clean mattes and painted soft strokes 0%. Changing it means re-measuring them (`test/release/animation-fringe.test.ts`).

**Binary alpha (#779).** Under a binary-alpha style, `stage` and `apply` measure each frame as the matte left it, at the model's resolution. On the styled, scaled-down strip, a dark outline counted as fringe on a dark backdrop. `animation-qa` and `fix-frame` read an already-styled strip, so under binary alpha they measure no fringe.

## Audio hand-off contract and web renditions: Opus through `@audio/encode-opus`, AAC through a pinned tool (#553)

- **Opus: `@audio/encode-opus`** (MIT; libopus, BSD-3-Clause). A master is resampled to 48 kHz by libsamplerate first. `src/audio/opus.ts` sets the stream serial from the sample hash, and reads pre-skip and end padding back from the bytes (RFC 7845). Decoders that depend on the LGPL `codec-parser` were not taken.
- **OpusTags.** `src/audio/vorbis-comments.ts` also rewrites the `OpusTags` packet, so Opus carries the AI mark.
- **AAC has no JavaScript encoder this package can take.** The FDK AAC WebAssembly build grants no patent licence, FFmpeg's encoder in WebAssembly is LGPL, and `@ffmpeg/core` is GPL.
- **So AAC-LC is FFmpeg's native encoder as the core tool `audio:ffmpeg`.** The developer names the executable in `audio.ffmpeg`. Core runs it through the #421 runner (`src/extension/tools.ts`), so the approval is tied to the executable's sha256. Assetgrove ships and downloads no binary, and never uses `libfdk_aac`.
- The master reaches FFmpeg on stdin, so one approval holds for every sound. `-fflags +bitexact`, `-map_metadata -1` and `-movie_timescale 48000` make the bytes repeatable.
- **AAC padding** is read with `mp4box` from the edit list.
- **AAC mark.** The XMP packet goes in a top-level `uuid` box appended after the audio. An earlier packet becomes a `free` box of the same size, so chunk offsets hold. `@contentauth/c2pa-wasm` embeds the C2PA manifest.
- The FFmpeg tests skip without `ffmpeg` on PATH.
- **Rendition sidecars** are `<file name>.c2pa` (`theme.ogg.c2pa`), so two renditions of one master never share one.
- **The set file.** Each variant member's pick rewrites `<subject>.variant-set.json` beside the master, listing every member so far, and each member's `output.variantSet.file` names it.

## KTX2 textures: Basis Universal through `ktx2-encoder`'s WebAssembly build (#700)

- **Library: `ktx2-encoder`**, pinned exactly (MIT; it bundles a WebAssembly build of Basis Universal, Apache-2.0). Binomial publishes no npm encoder, and `@loaders.gl/textures` fetches its WebAssembly from a CDN. three.js and glTF-Transform ship the transcoder only. The KTX-Software tools and `basisu` are native.
- **Its module, not its wrapper.** The build prints progress to stdout, which would corrupt `--json` output. So `src/image/ktx2.ts` instantiates the bundled `dist/basis/basis_encoder.js` with output silenced. That path is not in the package's `exports`; the exact pin keeps it.
- **Determinism.** The build is single-threaded; the same pixels and settings give the same bytes. `KTX2_ENCODER` records the version in each entry.
- **The check.** Each texture's full-size level is transcoded by the same build and compared with its source by RMSE over RGBA. The limit is `textures.ktx2.maxRmse`, by default 4 for UASTC and 12 for ETC1S (`DEFAULT_MAX_RMSE`). A texture above it is refused before anything is written. Mip levels are not compared.
- KTX2 carries the AI mark in its `XMP` key-value entry and takes no C2PA manifest.

## The credits report's Markdown is written by hand (#701)

- `credits.report.json` is written with `JSON.stringify`. `credits.report.md` (a heading, a list and one table) is written by hand with the library's `escapeText` (`src/library/folder.ts`), as `index.md` and `log.md` are. One escaping rule means a credit cannot forge a link.
- `markdown-table` or the mdast chain would add dependencies for about twenty lines.
- `library check` compares the JSON; the Markdown is never parsed beyond its table rows.
- The names are `credits.report.*`, not `credits.*`: `credits` is a natural asset id, whose card would be `credits.md`.

## Compressed 3D hand-off: meshopt and KTX2 through glTF-Transform (#732)

- **Libraries.** glTF-Transform's `EXTMeshoptCompression` with meshoptimizer's WebAssembly, and `KHRTextureBasisu` with the #700 `ktx2-encoder` build. `gltfpack` optimises the whole scene, so the file would no longer be the one checked; `@gltf-transform/functions` quantizes and shells out to native tools.
- **Lossless.** Meshopt is written without quantization or filters, so QA stays true to the file handed off.
- **Only material textures** become KTX2, since a material slot gives the colour space.
- **The self-check.** Each compressed `.glb` is validated and measured again against the uncompressed file, and each texture compared by RMSE. A file that differs is refused before anything is written.
- glTF-Transform drops an image's `uri`, `MSFT_lod` and `asset.generator`; the hand-off carries them over.

## The Three.js load test runs Three.js's loaders in Node, with no browser (#745)

The release suite proves a hand-off loads with Three.js's own loaders ([release.md](release.md#the-release-suite)). `scripts/three-load.ts` loads every item of a hand-off directory. `test/release/three-load.test.ts` runs it on a synthetic hand-off.

- **No browser.** The repository pins none, and one would add a browser download to CI. The loaders run in Node once given the browser services they call.
- **What Node is given:** a Web `Worker` on `worker_threads` for the Basis transcoder; `self` and `ProgressEvent`; `createImageBitmap` through core's decoders (`pngjs`, `jpeg-js`); `decodeAudioData` through `@audio/decode`. A format these do not decode (WebP) fails, named.
- **Offline.** `three` and `@audio/decode` are exact dev dependencies. Every file reaches the loaders as a `blob:` URL; any non-local URL is refused.
- **Items, by file name.** glTF and GLB load, failing when a declared texture fails. So do an `atlas-pack` index with its pages and frames, PNG and JPEG with any strip frames, KTX2 and audio. Any other media file fails, named.
- `release-suite.yml` takes a `three-handoff` input directory, which the test loads too (`ASSETGROVE_THREE_HANDOFF`).

## Sounds you already have: Ogg and M4A are decoded by the approved FFmpeg (#755)

`stage-source` takes a sound as a WAV, Ogg or M4A. Core decodes WAV with `wavefile`.

- The JavaScript Vorbis decoders depend on the LGPL `codec-parser`, and the AAC decoders are GPL.
- So Ogg and M4A are decoded by the developer's FFmpeg (`audio.ffmpeg`), run through the #421 tool runner with a fixed argv (`src/audio/ffmpeg-decode.ts`). The file sits in scratch as `file:in`, seekable, outside the hashed paths, so one approval holds for every sound. FFmpeg writes a 32-bit float WAV that core reads.
- The decoded sound then goes through the kind's default recipe and exact checks (`masterOf`, `src/audio/kinds.ts`). So a staged master is held to what a generated one is.

## WebP stills are decoded by libwebp through `@jsquash/webp` (#755)

`stage-source` takes a still as a PNG, JPEG or WebP. PNG and JPEG are decoded by `pngjs` and `jpeg-js`.

- **WebP: `@jsquash/webp`**, pinned exactly (Apache-2.0), Squoosh's WebAssembly build of libwebp. `src/image/webp-decode.ts` hands it the package's own `.wasm`, so it fetches nothing.
- `sharp` ships a native binary; a hand-written VP8/VP8L decoder is ruled out while a library fits.
- The decoded pixels are staged as a PNG, so every raster path takes the still. `sourceFile.sha256` keeps the original file's hash.

## Tripo rig and retarget versions (#769)

Tripo runs a rig asked for as `v2.0-20250506` as `v2.5-20260210`, and its retarget of humanoid presets fails on that rig with error_code 1004. Tripo's Python SDK API reference (`docs/API.md`, "rig / rig_model") lists the rig versions and which presets retarget onto which. Humanoid presets go onto a `v1.0-20240301` (biped only) or `v3.0-20260909` rig. Quadruped presets go only onto `v2.5-20260210`. A rig sent with no `model_version` runs as `v1.0-20240301`.

- **Pins.** `rig3d` picks the rigger version by rig type (`providerOptions.tripo.rigVersions`): biped `v1.0-20240301`, quadruped `v2.5-20260210` (the v1 rigger refuses quadrupeds). `clips3d` sends `model_version` `v2.5-20260210`. Both routes' `providerOptions` are in every call record's `parameters`.
- **Measured** on 2026-12-03 with `scripts/tripo-animation-sample.ts` on a neutral synthetic biped. It is an operator run that needs `TRIPO_API_KEY`. `preset:walk` retargeted onto a `v1.0-20240301` rig and failed 1004 on every `v2.5-20260210` rig. A quadruped retarget and `v3.0-20260909` were not measured.
- **A failed task costs nothing:** every failed retarget reported `consumed_credit` 0. So a failed job whose provider looks up its cost and answers $0 settles at $0 and releases its reservation.
- **Re-measure** when a retarget fails again, or when Tripo's compatibility table changes.

## Generated pixel art is put back on its grid by `@xprite/pixelate` (#823)

Image models draw "pixel art" at high resolution with uneven pixel sizes. Fitting such an image into the frame puts art pixels off the frame's pixels. So under `style.rendering: "pixel"`, `stage` runs each frame through `regrid` first and places the art one art pixel per frame pixel. It judges the strip with the exact `pixel-grid` check ([target-profile.md](target-profile.md), [transform.md](transform.md#operations)).

- **Library: `@xprite/pixelate`**, pinned exactly (MIT). It cuts on colour edges, so uneven cells are followed, says whether its grid is reliable, and is deterministic. A published mesh method written here accepted 1 of 13 generated candidates, against its 13 of 13.
- **Our checks.** A grid is accepted only when its cells are about square, within 15% (`src/image/pixel-grid.ts`). At least 80% of pixels must also be within 32 of their cell's colour. Other art passes unchanged with the reason recorded.
- **Placement** is at scale 1: shrunk only when larger than the frame less its 1 px margin, which the check fails.

**Measured** with `scripts/pixel-grid-sample.ts` on 13 `openai/gpt-image-2` candidates. `pixel-grid` passed none before `regrid`. After it, 9 passed at 64 × 64 and 13 at 128 × 128. So size a profile's frame for the art its model draws.

## Animation cycles from an image-to-video route (#821)

Image-to-video models keep a character's identity across motion better than image models. `generate-sheet --technique video` makes the cycle from a clip ([sheet-import.md](sheet-import.md#the-video-route)).

- **Decode: the developer's FFmpeg, as the core tool `video:ffmpeg`.** `mp4box` decodes nothing, `@ffmpeg/core` is GPL, and Node has no WebCodecs. So the clip goes through the #421 runner with a fixed argv (`src/animation/video-decode.ts`), frames 512 px tall. The executable is the one `audio.ffmpeg` names. The approval is checked before the clip is paid for.
- **Default model `klingai/kling-v2.6-i2v`**, a 5 s clip without audio in the pinned `pro` mode, so the $0.35 estimate bounds the request sent.
- **Served as a job** through `jobs.video`, so a kill or the poll deadline leaves a job the resumed run collects.
- **The loop is chosen, not drawn** (`src/animation/video-cycle.ts`): the earliest shortest frame pair at least `frames.count` apart where the clip moves alike, with real motion between. Frames are taken evenly over it; nothing is interpolated.
- **The same path as a sheet.** The frames are laid out as a grid sheet and imported as a generated sheet (`importGenerated`, `src/sheet/generate.ts`).
- **Frames go inline.** The gateway refuses an async video job over 300 KB. A frame whose PNG fits 120 KB of base64 is sent as is. A larger one goes as JPEG, shrunk until it fits, and `sent.encoding` records it.
- **The sheet route stays the default.** On 2026-12-04, `scripts/video-cycle-sample.ts` accepted 3 of 4 strips on each route, at about eight times the cost on video. Choose video when sheets drift or a walk keeps failing `footprint-drift`, not for a held motion such as `idle`.

## Style references: the game's own art steers new images (#822)

The bible's `styleReferences` are positive anchors, or library assets marked `own` or `licensed` ([style-references.md](style-references.md)). They are sent with each new-image call, beside the subject's own references. The route's `styleReferences` count caps them: 4 on the default `still` and `sheet` routes.

**Measured** on 2026-12-04 with `scripts/style-references-bench.ts` on a neutral synthetic linocut look. Each subject's own reference was deliberately a grey clay render. With three style references, 7 of 8 character and 7 of 8 prop candidates passed the set audit's style check. Without them, 2 of 8 and 0 of 8 passed. The scores are in `bench/style-references/results.json` as of commit 7126e01; #867 re-ran the default arm from new seed art into that file. The text description alone does not hold the look; the model follows the subject's reference. Re-measure when the default `still` model or the audit's style check changes.

## Filling a direction set: measured live (#820)

`fill-facings` fills the facings a character lacks: it mirrors by default and generates the rest. A locked character's one-sided features are judged for handedness, and `animation-qa --action` compares the directions ([animation.md](animation.md#filling-a-direction-set)).

**Measured** on 2026-12-04 with `scripts/fill-facings-bench.ts` (results in `bench/fill-facings/results.json` as of commit 847d7ab; #867 re-ran the default arm into that file): two made-up characters with two one-sided features each, filled on four and on eight directions.

- **The cross-direction checks catch real differences.** `direction-frame-size` named a direction that lost figures in 7 of 8 fills, and `direction-footprint` named off-centre directions.
- **Ask for six frames.** Asking for four made the sheet model draw a fifth figure on most sheets. Six fill the sheet route's 3 × 2 grid.

### Handedness: mirrors fail by construction, the decision is measured (#820)

- **A mirror fails with no model asked.** Flipping swaps the character's own left and right. So `fill-facings` fails a mirror of a character whose lock names `sidedFeatures`, with a deterministic `handedness` reason per feature pointing to `generateFacings`.
- **The decision does not say the expected side.** It asks which side of the character's own body the feature is on, or that the frame does not show it.
- **It does not qualify.** The labelled set is in `bench/handedness/`: 72 cases, 3 repeats on `perplexity/pplx-decider-v1.2`. The decision passed 9 of 36 wrong-sided cases and failed 9 of 36 right-sided ones, against bars of 5% and 10%. So `handedness` stays advisory. A character with one-sided features is filled with `generateFacings` and a look at each direction.
- **Re-measure** when the route's model or question changes: `node scripts/handedness-set.ts measure` reuses the committed images and labels.

## Nano Banana 3 against the default image routes (#867, 2026-12-09)

Part of #864. Each sample script of #866 ran live twice on the same subjects and inputs: once on its route's default model as on `main`, and once with `--model google/gemini-nano-banana-3`. This records a measurement; no default changes. Costs are what the gateway reported, but for one call noted under `sheet`. Times are wall-clock per call through Pendulum's relay, which passes one call at a time, so they include some queueing. The contact sheets show every counted candidate with its arm, subject and verdict: [`still.png`](../bench/nano-banana-3/still.png), [`sheet.png`](../bench/nano-banana-3/sheet.png) and [`edit.png`](../bench/nano-banana-3/edit.png), all in `bench/nano-banana-3/`.

| Operation and check                                             | Arm           | Model                         | Candidates | Passed   | Cost per passing candidate | Mean time per call |
| --------------------------------------------------------------- | ------------- | ----------------------------- | ---------- | -------- | -------------------------- | ------------------ |
| `still`: `pixel-grid` after `regrid` at 64 px                   | default       | `openai/gpt-image-2`          | 10         | 7 (70%)  | $0.0109                    | 19.0 s             |
|                                                                 | Nano Banana 3 | `google/gemini-nano-banana-3` | 10         | 6 (60%)  | $0.0669                    | 32.2 s             |
| `still`: the set audit's style check, score ≥ 0.7               | default       | `openai/gpt-image-2`          | 32         | 18 (56%) | $0.0942                    | 47.2 s             |
|                                                                 | Nano Banana 3 | `google/gemini-nano-banana-3` | 32         | 12 (38%) | $0.1761                    | 52.5 s             |
| `sheet`: imported, written, and its strip passed `animation-qa` | default       | `openai/gpt-image-2`          | 32         | 26 (81%) | $0.0485                    | 22.4 s             |
|                                                                 | Nano Banana 3 | `google/gemini-nano-banana-3` | 32         | 21 (66%) | $0.1560                    | 38.7 s             |
| `edit`: `pixel-grid` after `regrid` at 64 px                    | default       | `bfl/flux-kontext-pro`        | 10         | 8 (80%)  | $0.0500                    | 27.9 s             |
|                                                                 | Nano Banana 3 | `google/gemini-nano-banana-3` | 10         | 7 (70%)  | $0.0737                    | 34.9 s             |

Where each figure comes from:

- **`still`, pixel grid.** From `scripts/pixel-grid-sample.ts`: `bench/nano-banana-3/still-{default,nano-banana-3}/calls.json`, with `measure.txt` beside each. The committed stills are both arms' candidates. The `edit` rows come the same way from `bench/nano-banana-3/edit-{default,nano-banana-3}/`; both arms edited the default arm's stills.
- **`still`, style references.** From `scripts/style-references-bench.ts`: `bench/style-references/results.json` and `results-google-gemini-nano-banana-3.json`. Both arms were staged from the same seed art (`bench/nano-banana-3/style-references/seed/`): 4 candidates for each of 4 subjects, without and with style references. With style references, the default passed 16 of 16 and Nano Banana 3 9 of 16. Without them, the default passed 2 of 16 and Nano Banana 3 3 of 16. Cost is each arm's stage spend. Time is stage time per candidate, which includes the stage's own checks.
- **`sheet`.** From `scripts/fill-facings-bench.ts`: `bench/fill-facings/results.json` and `results-google-gemini-nano-banana-3.json`. Each run has a resume file, kept sheets and written strips in `bench/nano-banana-3/fill-facings/{default,nano-banana-3}/`, beside the arm's spend ledger (`spend.jsonl`); the times come from that ledger. Both arms filled the same two locked turnarounds (`bench/nano-banana-3/fill-facings/turnarounds/`) in 8 runs each. The candidates are the 32 sheets each arm drew on its first pass. Retries made 50 sheets on the default and 49 on Nano Banana 3; of those, 39 and 30 passed. Cost per passing candidate is the spend of the kept runs' sheet calls (50 on the default, $1.892; 49 on Nano Banana 3, $4.679) over all passing sheets. Each arm's `spend.jsonl` also settles calls of runs that were not kept: 2 default sheet calls ($0.059) of an interrupted first attempt at lamplighter eight-1 (22:47–22:49 UTC), redone from the start at 23:02, and 6 Nano Banana 3 sheet calls ($0.555) of the aborted courier eight-2 attempt (00:28–00:34 UTC). With them the ledgers settle 52 default sheet calls ($1.951) and 55 Nano Banana 3 ones ($5.234). One kept Nano Banana 3 call, the no-image call in courier eight-1, carries no request ID, and its cost ($0.0897) is the route's estimate, not a gateway figure.
- **How `sheet` failed.** The default's failures were mostly sheets that drew 5 figures for 6 cells (5) and never sliced. Nano Banana 3's were strips failing `footprint-drift` (9) or `edge-halo` (3). On both arms, some second-pass sheets were refused by `write-families` as a duplicate family (5 on the default, 4 on Nano Banana 3); that is a step of the bench, not of the model. Two Nano Banana 3 sheet calls returned no image (finish reason `length`). One stopped the bench, and its run, courier eight-2, was redone from the start.
- **Holds.** Nano Banana 3 sheet calls settled above their route's estimate, and the bench acknowledged 31 holds (recorded once each in the arm's results; the redone courier eight-2 run's file repeats 22 that earlier runs hold, because its restarted process had lost the list it had acknowledged, which the bench now keeps).
- **Turnaround subject set** (`scripts/turnaround-subject-set.ts`). Each arm drew the same 37 sources, `bench/nano-banana-3/turnaround-{default,nano-banana-3}/set.json`. The `turnaround:not-subject` check judged all 50 cases 3 times each, with full agreement on both sets. It found no false passes on either set, 1 false fail on the default's set and none on Nano Banana 3's (`turnaround-{default,nano-banana-3}-measure.txt`). So both models drew the sources as asked. The script records no cost or time for the sources.

**#864's rule, applied (a recommendation only).** A default switches only where Nano Banana 3 passes at least as often as the current model; quality decides, and cost breaks a tie.

- **`still`:** keep `openai/gpt-image-2`. Nano Banana 3 passed less often on both checks: 6 against 7 of 10 on the pixel grid, and 12 against 18 of 32 on style. It also cost about 2 to 6 times as much per passing candidate.
- **`sheet`:** keep `openai/gpt-image-2`. Nano Banana 3 passed 21 of 32 first-pass sheets against 26, at about 3 times the cost per passing sheet.
- **`edit`:** keep `bfl/flux-kontext-pro`. Nano Banana 3 passed 7 of 10 against 8, so it does not win, seeds or no seeds.

`lookdev` was not measured: #867 left it out of scope, and the sample scripts of #866 do not cover it. Re-measure when a candidate model or an operation's check changes; the commands are in each script's header.
