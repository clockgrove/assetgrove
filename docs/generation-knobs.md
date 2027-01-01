# Generation knobs

`plan` compiles a reviewable plan file; `apply` spends against that exact file. Both need a person's spend confirmation. Generated assets stay pending human review.

## Start a world

Run in the target repository:

```sh
assetgrove init --directory . --profile-preset sprite-32 --style-preset cozy-storybook --world "Example World" --json
assetgrove bible describe --bible .assetgrove/art-direction/BIBLE.md --json
```

Profile presets are `sprite-32`, `sprite-64`, `painted` and `model-3d`. Style presets are `cozy-storybook` (soft painterly storybook), `flat-cartoon-kids` (bold outlines, flat shading) and `dark-gritty-isometric` (restrained colour, worn surfaces, isometric camera).

`init` writes, among other files, `.assetgrove/profile.json`, `.assetgrove/art-direction/BIBLE.md` with copies of the style presets in `.assetgrove/art-direction/presets/`, `.assetgrove/prompts/default.md`, and the `assetgrove`, `assetgrove-art-direction` and `assetgrove-make` skills in `.claude/skills/` and `.agents/skills/`. Commit them.

To switch the look of later plans:

```sh
assetgrove bible preset --bible .assetgrove/art-direction/BIBLE.md --preset flat-cartoon-kids --json
```

It reads `presets/<preset>.md` beside the bible, replacing look, tone and their token bounds and keeping the world's name, palette, anchors, identity locks and prose. Plans made before the switch become stale.

## Four layers

**The bible.** `BIBLE.md`'s front matter declares the axes, tone, anchors, DTCG typed tokens, adjustable bounds, looks and identity locks. [bible-format.md](../skills/assetgrove-art-direction/references/bible-format.md) describes each field; [target-profile.md](target-profile.md#style-bible), what reaches the model. A brief cannot rewrite the audience, palette, identity, rendering or content limits. A spec's `look` plans it with that bible look's axes and anchors. Every plan for a character with an identity lock attaches its approved turnaround and fingerprint ([Identity lock scoring](#identity-lock-scoring)).

**The asset spec** describes the asset ([target-profile.md](target-profile.md#asset-spec)).

**The brief** supplies purpose and context:

```json
{
  "purpose": "portrait icon",
  "appearsIn": "night scene after a storm",
  "neighbouringAssets": ["den", "wet lantern"],
  "mood": "mildly eerie",
  "context": "the character is waiting for the rain to stop"
}
```

- `adjustments` may request only fields in the bible's `adjustable` bounds. A number outside its bounds is clamped.
- A mood outside the bible's moods, or an enumerated adjustment outside its values, is mapped to the closest allowed value by one `brief-clamp` decision. The clamp is recorded with the requested and applied values.
- Whether the free text asks to depart from the bible is a model's judgement ([design decision](decisions/prompt-policy.md#a-briefs-departure-from-the-bible-is-a-models-judgement)). `plan` makes one `brief-policy` decision per protected field: palette, identity, audience, proportions and content limits. A departure exits 2 naming the field. The compiler's own text gets the same check; text it fails is replaced by the template prompt, with the reason in `fallbackReason`.
- Named-style imitation is the [prompt policy](prompt-policy.md)'s: `policy/blocklist.json` phrases in the spec, brief, bible, template or compiler output exit 9 `prompt_refused`.
- A project `DESIGN.md`'s `colors` join the prompt for an interface asset. The brief's `ui` boolean says whether it is one; without it, one `ui-asset` decision asks.

`plan` saves `brief-clamp` and `ui-asset` answers as the plan's `choices`; `apply` reuses them.

**The run options** (`--run-options`) hold only `candidates`, `seed`, `strictness`, `exploration` and `capUsd`:

```json
{ "candidates": 2, "strictness": 0.8, "exploration": 0.1 }
```

- `strictness` (0 to 1, default 0.8) reaches the prompt template's `{{settings}}`.
- `exploration` runs from exact (`0`) to exploring within the constitution (`1`).
- `seed` needs a route that supports seeds.
- `capUsd` can only lower the run's cap below the settings' `caps.runUsd` ([settings.md](settings.md#caps-and-ledger)).

Routes come from the developer settings' [roles and routes](settings.md#roles-and-routes) ([route options](settings.md#route-options)): `still` (or `edit` for a strip), `compiler` and `style-verdict`.

**The style verdict** is one `style-verdict` decision per candidate in `apply`: does it violate the constitution or spec? 0.5 or more is a violation. It filters only once the route's model has a qualifying stability entry; until then the reason is advisory ([design decision](decisions/model-checks.md#model-backed-checks-advisory-at-01)).

## Plan, inspect and apply

```sh
assetgrove plan --spec spec.json --bible .assetgrove/art-direction/BIBLE.md \
  --profile profile.json --brief brief.json --run-options run-options.json --out plan.json --json
assetgrove apply plan.json --out .assetgrove/runs --json
```

`plan` generates no images; the compiler model writes the final positive and negative prompts. Without the compiler's key the template prompt applies, recorded as `template-fallback`; malformed or unsafe compiler output is refused. The plan file (`assetgrove-plan/1`) holds the operations, prompts, brief `choices`, each input's path and sha256, and the request digest. It also holds an integrity `digest` and `resolutionSha256`, a hash of the routes, estimates, grants and run cap.

The template supports `{{constitution}}`, `{{spec}}`, `{{brief}}`, `{{settings}}` and `{{family}}`. Edit it, or pass another with `--template`.

`apply` re-reads and hashes every input the plan names, so any changed file invalidates the plan. It then resolves the routes, estimates, grants and run cap again; a difference, or a hand-edited plan, exits 2 `plan_changed`. It runs the prompt policy on the plan's prompts (exit 9). The plan's spend confirmation covers one `apply` of the default round; `apply --round n` and a second `--out` ask again ([commands.md](../skills/assetgrove/references/commands.md)).

The run's `contact.png` shows beside each candidate only references with roles starting `identity:`, `key-pose:` or `positive:`.

Credentials come from each provider's key variable ([settings.md](settings.md#providers)). Offline, pass `--provider-script module.mjs` instead. Its default export supplies `image` and `vision`, a hook per decision below, and `decide` for the rest. The compiler call reaches `vision` and must return JSON with `prompt`, `negativePrompt`, `violations` and `clamps`, plus `framePrompts` (one per frame) for a strip. `decide(request, index)` answers the type the request's `question` asks: `{ answer: { type: "score", score } }`, `{ answer: { type: "boolean", probability } }` or `{ answer: { type: "choice", choice } }`, `choice` being a key of `question.options`.

### Decisions a provider script answers

`test/decision-table.test.ts` checks coverage. Hooks never advance the `decide` index. Unhooked decisions use `decide`, as do omitted hooks where indicated.

| Operation            | Question                                                            | Options                                                                            | Hook                                                                             | What an answer changes                                                                                                                                                             |
| -------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `identity`           | `score`, or `boolean` when the identity question setting is boolean | — (a score over the five identity levels)                                          | none: `decide`                                                                   | The candidate's identity score against the lock's threshold; under it, the identity check fails.                                                                                   |
| `prompt-policy`      | `boolean`; `choice` for an ambiguous name's reading                 | `protected`, `word`, `other-name` (the reading)                                    | `promptPolicy` (without it, probability 0); `promptReading` (without it, `word`) | The check's probability against the route's cut: allowed, confirmed by a person, or refused with exit 9 `prompt_refused`; a `protected` reading keeps a flagged name in the check. |
| `brief-policy`       | `boolean`                                                           | —                                                                                  | `briefPolicy` (without it, probability 0)                                        | A departure from a protected bible field refuses the brief with exit 2 naming the field, or drops the compiler's text for the template prompt.                                     |
| `reference-view`     | `choice`                                                            | `front`, `left`, `right`, `back`, `three-quarter`, `sheet`, `detail`               | `referenceView`, else `decide`                                                   | Which view a 3D reference is used as (unasked when its bible entry declares `view`), or a `turnaround --check-photos` photo covers.                                                |
| `model3d-facing`     | `choice`                                                            | `0`, `90`, `180`, `270` (the yaw of the render that shows the front), `unclear`    | `facing`, else `decide`                                                          | An answer other than the model3d route's facing (`0` is `+z`) leaves the model unrigged ("the model was not rigged").                                                              |
| `lookdev-marking`    | `choice`                                                            | `kept`, `drifted`, `missing`                                                       | `marking`, else `decide`                                                         | `drifted` or `missing` names the marking as drifting in the `lookdev-markings` reason.                                                                                             |
| `bible-staleness`    | `boolean`                                                           | —                                                                                  | none: `decide`                                                                   | `library judge-stale`: a probability of 0.5 or more marks the asset to redo under the current bible.                                                                               |
| `validator-decide`   | `boolean`                                                           | —                                                                                  | none: `decide`                                                                   | The validator uses the probability to choose its verdict on the image being picked.                                                                                                |
| `motion-template`    | `choice`                                                            | each motion template's name, `none`                                                | `motionTemplate` (required: without it the call is refused)                      | The template the family's strip is checked against; `none` makes the template checks not applicable.                                                                               |
| `cutout`             | `boolean`                                                           | —                                                                                  | `cutout` (without it, probability 0)                                             | `stage`: 0.5 or more fails `cutout`.                                                                                                                                               |
| `puppet-facing`      | `choice`                                                            | `left`, `right`                                                                    | `decide`                                                                         | Read facing before painting or placing joints.                                                                                                                                     |
| `landmark`           | `score`                                                             | —                                                                                  | none: `decide`                                                                   | `stage`: an advisory `landmark` reason.                                                                                                                                            |
| `handedness`         | `choice`                                                            | `left`, `right`, `hidden`                                                          | none: `decide`                                                                   | `fill-facings`: the side opposite the lock's is a failing `handedness` reason naming the feature.                                                                                  |
| `turnaround-subject` | `choice`                                                            | `alone`, or `<view>:<what>` for each view and `animal`, `person`, `scene`, `other` | `turnaroundSubject` (without it, `alone`)                                        | `turnaround`: any answer but `alone` is a failing `turnaround:not-subject` reason naming the view and what else it shows.                                                          |
| `sheet-blob`         | `choice`                                                            | `figure`, `part`, `label`, `speck`                                                 | `sheetBlob` (without it, `label`)                                                | Sheet import: a figure is a frame, a part joins the figure next to it, a label or speck is dropped.                                                                                |
| `style-verdict`      | `boolean`                                                           | —                                                                                  | `styleVerdict` (without it, probability 0)                                       | `apply`: a violation in the `style-score` reason.                                                                                                                                  |
| `brief-clamp`        | `choice`                                                            | the bible's allowed moods, or an enumerated adjustment's allowed values            | `briefClamp`, else `decide`                                                      | `plan` applies the chosen value in place of the brief's out-of-bounds one and records the clamp.                                                                                   |
| `ui-asset`           | `boolean`                                                           | —                                                                                  | `uiAsset` (without it, probability 0)                                            | `plan`: 0.5 or more makes the asset UI, so DESIGN.md's colours join the prompt.                                                                                                    |
| `map-flicker`        | `choice`                                                            | `same`, `follows-pose`, `flickers`                                                 | `mapFlicker` (without it, `flickers`)                                            | `materials`: `flickers` fails the channel for that frame pair.                                                                                                                     |
| `clip-map`           | `choice`                                                            | each library clip key of the route, `none`                                         | `clipMap` (without it, `none`)                                                   | The library clip retargeted for a requested 3D animation family; `none` leaves the family missing.                                                                                 |
| `flicker`            | `boolean`                                                           | —                                                                                  | none: `decide`                                                                   | `animation-qa`: at or above `flickerCutoff`, the frame pair is flagged in `identity-flicker`.                                                                                      |
| `holes`              | `boolean`                                                           | —                                                                                  | none: `decide`                                                                   | `animation-qa --import`, strips, `nativeAlpha` cut-out stills: at or above `holeCutoff`, the frame is flagged.                                                                     |
| `fix-scale`          | `choice`                                                            | the distinct candidate scales among `area`, `height`, `head`                       | none: `decide`                                                                   | `fix-frame`: the edited frame is registered at the chosen scale.                                                                                                                   |
| `vision`             | `score` on a decision model route                                   | — (five style levels)                                                              | none: `decide`                                                                   | `audit`'s style score.                                                                                                                                                             |

## Identity lock scoring

A character with an identity lock (`identities.<subject>`) has an identity record: the approved turnaround, any further `references`, and the fingerprint a model checks: `signatureFeatures`, `proportions` and `palette`. Bump the lock's `version` when you change it. Every score names the lock version and the hash of the whole lock.

Every candidate of a locked character is scored against its record on the `identity` route ([models.md](models.md#default-routes)). The question sets how:

| `identity.question` | The call                                                                                                    | The score                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `score` (default)   | A score question over five levels, from "a different character" to "the same character".                    | The answer's position over the levels, 0 to 1.          |
| `boolean`           | Is the candidate the same character?                                                                        | The probability of yes.                                 |
| `cast`              | One vision call on the `identity-cast` route: which cast member, or "neither", is this, and is it on-model? | The subject's probability, normalised, times `onModel`. |

Images under 384 px on a side are upscaled before the call.

**The cast question** judges the candidate against every identity record in the same bible, so a look-alike scores low. The on-model part compares it with the subject's approved references. Differences the pose, view or named animation explain are excused and listed in `poseDifferences`. One call sends at most 16 images (`IDENTITY_CAST_MAX_IMAGES`, the candidate included), so a bible with more than 15 identity records is refused.

The target profile sets the mode:

```json
{ "identity": { "mode": "shadow", "threshold": 0.68, "question": "score" } }
```

- `shadow` (default) scores every candidate and filters nothing. `run.json` counts its agreement with QA (`identity.agreement`).
- `enforce` filters a candidate below the threshold, as other QA failures are filtered. It needs a threshold recorded by `identity-eval --record` for this bible, question and model whose eval met the enforce bar, and refuses to run without one. A candidate whose scoring call failed is kept, marked `unscored: true`, and counted in `identity.unscored`.
- `off` skips scoring.

The threshold is the profile's `threshold`, else the recorded one. In shadow mode with neither, it is 0.68 for `score` and `boolean` and 0.5 for `cast`; these only label scores. The plan hashes the record file, so re-recording makes a plan stale.

A 3D character (`character-3d` and `look-dev`) is never filtered on identity: under `enforce` it is scored in shadow mode, with `shadowReason` saying why ([design decision](decisions/identity.md#3d-identity-results-are-provisional)).

`plan --identity-mode <off|shadow|enforce>` overrides the profile for one plan; the forecast counts one identity call per candidate. `import` and `generate-sheet` take `--lock-bible <BIBLE.md>` and `--identity-mode`; in enforce mode below the threshold, `write-families` refuses the sheet. Characters without a lock are never scored.

Scores land in each candidate's `fields.identity` and `provenance.identity`. Scoring filters and explains; it never approves.

### A record that disagrees with its references

A record's written features, proportions and palette must agree with its approved references; the references win. The `identity-check` route compares them.

- `assetgrove identity-check --bible BIBLE.md [--subject <name>]... [--json]` checks every record, or the named ones, and exits 1 when any conflicts or could not be checked.
- In enforce mode, a run checks each record once before its first paid generation and records it in `run.json` (`identity.recordCheck`). A conflicting record's candidates are scored in shadow mode until a person fixes it. A check that could not run stops the run with exit 4 `provider_error`. Shadow mode makes no check.
- `identity-eval` checks every record its cases use, and reports cases on a conflicting or unchecked record as their own group, outside the threshold and the bar.

### Choosing the threshold

```sh
assetgrove identity-eval --bible BIBLE.md --cases cases.json --profile profile.json \
  --log identity-eval.jsonl --json
```

`cases.json` is a local labelled set: `[{ "image": "a.png", "subject": "fern", "same": true, "qa": true }, ...]`, paths relative to the file, `qa` the current QA verdict when known. Optional fields:

- `kind`: `same`, `drift` (wrong markings, colours, proportions or a missing feature), `generic` (on-style, nobody in particular) or `lookalike` (another cast member).
- `cast`: the cast it belongs to. Default: the bible's `world`.
- `medium`: `2d` (default) or `3d`.
- `bible`: the bible holding its records, relative to the cases file; then `--bible` is optional.

It logs one JSON line per case to `--log` and reports ROC AUC and error rates per kind, cast and medium. Only 2D cases count toward the recommended threshold. Among thresholds within the bar's false-accept rate for every kind and cast, it picks the one with the fewest false rejects. 3D results are reported apart and marked provisional. The report checks the enforce bar (`IDENTITY_ENFORCE_BAR`, [design decision](decisions/identity.md#identity-lock-bar)) and lists what falls short; a group with no cases to measure fails it.

`--record` writes the recommendation to `identity-thresholds.json` beside the bible, one entry per question and model. It records nothing when no threshold is recommended or the bar is not met. Keep the cases and the log out of the repository; they may hold a game's private art.

`node test/fixtures/identity-set/build.ts <out-dir>` writes the repository's synthetic acceptance set and its `cases.json`. `--held-out <run>` writes only that run's held-out positives and drift, plus every generic and look-alike negative; the enforce bar counts only held-out cases.

## MCP

```sh
assetgrove mcp --provider-script scripted-provider.mjs
```

The server speaks MCP over stdio ([design decision](decisions/commands.md#mcp-server-on-the-official-sdk)). Every command except `mcp`, `confirm` and `keys` is a tool named in snake case (`look-dev` is `look_dev`); [commands.md](../skills/assetgrove/references/commands.md) names the file that lists each tool's arguments. `--read-only` serves only tools that never spend or write ([library.md](library.md#read-only-mcp-mounting)).

- Arguments outside a tool's schema return `invalid_input`; an unknown tool is JSON-RPC error `-32602`.
- A tool that needs a confirmation asks through a form when the client supports form elicitation. Decline exits 8 `confirmation_declined`; a request that changed while the form was open exits 2 `plan_changed`; a client without forms gets exit 8 `confirmation_required`. No argument can supply a confirmation.
- Tools that spend, pick or write carry `_meta["anthropic/requiresUserInteraction"]` unless the settings are headless or delegate them ([settings.md](settings.md#delegation)). `destructiveHint` marks `pick` and `write_families`; `readOnlyHint` marks read-only tools.
- The server stops when stdin closes; a request still running then gets no answer.
