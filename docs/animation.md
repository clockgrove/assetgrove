# Animation that holds together

A strip can be imported ([sheet-import.md](sheet-import.md)), generated as one sheet or cut from a clip ([the video route](sheet-import.md#the-video-route)). Every strip is checked against its family's motion template and by loop and continuity QA. The person picking sees an onion-skin sheet and a looping preview. `fix-frame` repairs one bad frame.

## The commands

```sh
# Written families: write-families already runs the pixel checks and writes the previews.
pnpm assetgrove write-families --import .assetgrove/imports/<import> --target ../my-game

# The full QA on one strip, identity flicker and holes included (decision calls within the cap).
pnpm assetgrove animation-qa --strip walk-right.png --profile profile.json --family walk-right \
  --out .assetgrove/animation [--subject bram] [--spec spec.json] [--no-vision] [--cap 1] [--dry-run] [--json]

# Or on every family an import wrote.
pnpm assetgrove animation-qa --import .assetgrove/imports/<import> --profile profile.json

# Fix frame 5 from its approved neighbour 4 (or from the key pose).
pnpm assetgrove fix-frame --strip walk-right.png --profile profile.json --family walk-right \
  --frame 5 --from 4 --out .assetgrove/fixes/walk-right [--cap 2] [--dry-run] [--json]
pnpm assetgrove fix-frame ... --frame 5 --key-pose key-pose.png
```

Every command follows the [CLI contract](decisions/commands.md#cli-contract). `animation-qa` writes into `--out` (default `.assetgrove/animation`) and exits 5 when any check fails, after writing the report and previews. Its cap defaults to the settings' `caps.runUsd`; `fix-frame`'s to $2.

## Motion templates

A template is data. Assetgrove ships `idle`, `walk`, `sniff`, `eat`, `play` and `shelter`. A target adds its own, or replaces a built-in by name, in its target profile:

```json
{
  "animation": {
    "templates": [
      {
        "name": "sleep",
        "description": "lying curled, breathing",
        "loop": true,
        "frames": { "min": 2, "max": 8 },
        "beats": [
          { "name": "exhale", "at": 0, "contact": true },
          { "name": "inhale", "at": 0.5, "contact": true }
        ],
        "contact": "all",
        "silhouette": { "min": 0, "max": 0.1 }
      }
    ],
    "thresholds": { "footprintDrift": 0.05 }
  }
}
```

- `name`: lowercase words joined by `-` or `_`; `none` is reserved. It matches a family only by exact name: `play-dead` is not `play`.
- `description`: what the motion looks like, for the template decision.
- `loop`: the last frame must flow into the first.
- `frames`: the allowed frame count, `{ min, max }`. `cycleMs` (optional): the allowed cycle length.
- `beats`: named moments, each `at` a fraction of the motion (`0 ≤ at < 1`), `contact: true` when the feet are down.
- `contact`: frames whose feet must sit on the ground line: `all`, `beats` or `none`.
- `silhouette`: allowed change between consecutive frames, `1 − IoU` of their alpha masks.
- `footprint`: `planted` (default) or `moving` (the contacts move by design). `strides`: contact-pattern repeats per cycle, default 1.
- `footprintDrift` (optional): this template's drift bound, a fraction of figure height.
- `footprintBand` (optional): measure the footprint over this bottom share of the figure, not the bottom two rows.
- `gaits` (optional): per-gait overrides of the four footprint fields ([Gait](#gait)).

The sheet prompt and QA number frames from 1. For a loop, the frame is `1 + (round(at × count) mod count)`, so a beat near the end can wrap to frame 1. For a one-shot, the frame is `1 + round(at × (count − 1))` because the first and last frames cover both ends of the action. At `0.9` in four frames, a loop wraps to frame 1 and a one-shot lands on frame 4.

| Built-in  | Loop | Frames | Contact | Silhouette change | Beats                                      |
| --------- | ---- | ------ | ------- | ----------------- | ------------------------------------------ |
| `idle`    | yes  | 2–12   | all     | 0–0.15            | rest, breathe-in                           |
| `walk`    | yes  | 4–16   | all     | 0.01–0.4          | contact-a, passing-a, contact-b, passing-b |
| `sniff`   | yes  | 2–12   | all     | 0–0.25            | neutral, nose-down                         |
| `eat`     | yes  | 2–12   | all     | 0–0.3             | reach, bite, chew                          |
| `play`    | yes  | 3–16   | beats   | 0.01–0.5          | crouch (contact), airborne, land (contact) |
| `shelter` | yes  | 2–12   | all     | 0–0.15            | huddle, tremble                            |

`walk` also bounds its cycle to 400–2000 ms and has a `quadruped` gait rule. `walk` (with `strides: 2`) and `play` are `moving`; the others are `planted`. `src/animation/templates.ts` holds the built-ins.

## Which template

A family's template is, in order:

1. **Declared.** The asset spec's `template` (`"play"`, or `"none"`), or a confirmed grouping family's. An unknown name exits 2.
2. **Named.** A family named exactly like a template (`walk`, `idle`).
3. **Decided.** Any other family (`walk-right`, `jump`, `attack`) costs one `motion-template` choice decision, given the family name, the subject and each template's name and description. It answers a template or `none`, once per family and subject in a run.

A rename in `grouping.json` keeps the spec’s declaration or recorded decision, even when the new name matches a built-in. Only the requested family inherits it, or the sole family with frames of its own if the requested name is absent. A grouping declaration overrides either choice.

The report's `templateSource` is `declared`, `named`, `judged` or `undecided`.

With no template (`none`), `ground-contact`, `footprint-drift` and `loop-seam` pass as "not applicable", so a jump's airborne frames and a one-shot death are not failed. The strip is treated as not looping. Silhouette and edge checks still apply.

Undecided is not none. `write-families` and `animation-qa --no-vision` make no call, so they leave such a family undecided. Its three template checks are listed under `pending` ("not run: template undecided"), `passed` is false, and `animation-qa` exits 5 naming them. `animation-qa --import` without `--no-vision` decides the template and runs them.

Who decides:

- `animation-qa`: before checking such a strip. Each call is appended to `motion-template.jsonl` in `--out`.
- `fix-frame` and `request-change` (frames): once, before the fix, since the template picks the registration pin.
- `generate-sheet`: before the sheet prompt. The answer is kept in the import (`judgedTemplates`), so later commands reuse it.
- `write-families`: never.

## Gait

How the subject moves is data, never guessed from pixels. The asset spec's `gait` names it (`"gait": "quadruped"`), else the profile's `animation.gait`. A template's `gaits` entry for that gait sets its footprint rule; otherwise the template's own rule runs. The footprint reason says which rule ran.

The built-in `walk` holds each planted frame within 0.2 of the figure's height. Its own rule is two-legged: two strides per cycle, each frame against the frame one stride earlier, the footprint over the bottom 15% of the figure (both feet). Its `quadruped` rule is one stride, the footprint taken over the bottom 30% of the figure, against the loop's mean.

```json
{ "animation": { "gait": "quadruped" } }
```

`write-families` and `animation-qa --import` use the gait the spec gave `generate-sheet` (kept in the import), else the profile's. `animation-qa --strip` and `fix-frame` read it from `--spec`, else the profile's.

## Facing

A family can name its action and facing, so a game asks for "walk, facing north" without knowing the sheet's layout. The asset spec's (or a grouping family's) `action` names the action and `facing` the direction. Facings are `north`, `east`, `south`, `west`, and for eight directions the four diagonals (`northeast` …). The two go together, or exit 2. The card records both; the family keeps its own name.

A sheet import proposes them and the person confirms them with the grouping. A `generate-sheet` family takes the spec's unless the grouping names its own. A mirror's facing is its source's mirrored: east and west swap, as do the diagonals. A mirror with any other facing is refused.

The target profile says which facings every character needs:

```json
{ "animation": { "facings": { "set": "four", "actions": ["idle", "walk"] } } }
```

`set` is `four` or `eight`. `actions` lists the actions that need every facing (unset: every action a character has a facing of). A character is a card `subject` with at least one animation family. `library check` fails with a `facing_missing` problem for each facing one lacks ([library.md](library.md)). `fill-facings` fills them.

An engine animation of a faced family is named `<action>_<facing>` (`walk_north`, `idle_southwest`); a family with no facing keeps its name. The Godot pack's `godot:sprite-frames` follows this ([handoff.md](handoff.md)).

### Filling a direction set

```sh
pnpm assetgrove fill-facings --target ../my-game --spec fern-walk.json \
  --bible .assetgrove/art-direction/BIBLE.md --profile profile.json --dry-run
pnpm assetgrove fill-facings ... # VERCEL_AI_GATEWAY_API_KEY when a direction is generated
# Review each import's grouping.json, confirm it, then:
pnpm assetgrove write-families --import .assetgrove/imports/<import> --target ../my-game
# Then check the whole set, every direction against the others:
pnpm assetgrove animation-qa --target ../my-game --subject fern --action walk --profile profile.json \
  --bible .assetgrove/art-direction/BIBLE.md
```

One request fills every facing a character lacks for one action. The spec is a `generate-sheet` spec naming the character (`subject`, else `assetId`), the `action` and the strip (`frames`, optionally `template` and `gait`). Its `facing` is ignored. The profile must set `animation.facings`. Each missing facing is filled one of three ways:

- **Mirrored**, by default, when the opposite facing exists in the library or is generated in the same request. A library strip is flipped frame by frame into an import of its own, with no model call, and keeps its recorded ground point. The import records `mirrorSource`. A source with no digital source type, or not cut into whole frames, is refused in the plan step. Mirrors never chain. Where both sides are missing, the eastern one is generated and the western one mirrors it.
- **Generated** when nothing can be mirrored (north and south), or when the spec's `generateFacings` (else the profile's `animation.facings.generate`) lists the facing. List them for an asymmetric character (a sword hand, an eye patch). Each is one sheet through `generate-sheet`'s path, family `<action>-<facing>`. North is the back, south the front, east toward the image's right. The references are the lock's views, then each existing direction's first frame.
- **Rendered** when the spec names the character's rigged `model` (a `.glb`). It is drawn at the profile's camera, turned to the facing, with no model call ([rendered sprites](rendered-sprites.md#filling-a-characters-directions)).

```json
{
  "animation": {
    "facings": {
      "set": "eight",
      "actions": ["walk"],
      "generate": ["west", "northwest", "southwest"]
    }
  }
}
```

**Handedness.** When the identity lock lists `sidedFeatures` (`{feature, side}`, the character's own left or right), each filled direction is checked:

- A **mirror** fails with no model call: flipping swaps left and right. Its `handedness` reasons name each feature, and the command exits 5. List that facing in `generateFacings`.
- A **generated or rendered** direction gets one `handedness` decision per feature on its first frame, against the lock's turnaround. A feature on the wrong side is a failing reason. The check is model-backed, so it is advisory (`shadow`) until a stability entry qualifies on the route's model ([design decision](decisions/animation.md#handedness-mirrors-fail-by-construction-the-decision-is-measured)). A direction it could not judge keeps its import, with `handedness: {notJudged}`.

`--dry-run` lists each facing, how it is filled and one sheet per generated direction. A failed direction is reported with its spend; the others still run, and the command exits 5. Nothing is written into the target: each direction is an import to confirm and write with `write-families`. Check each grouping's frame count first. A filled set was measured live ([design decision](decisions/animation.md#filling-a-direction-set-measured-live)).

#### Consistency across the set

`animation-qa --action <action> --subject <subject> --target <dir> --profile <profile.json>` checks every direction of one action in the library, one family per facing. A second family of a facing is listed under `skipped`. Each strip gets the per-strip QA, with the spec's `template` and `gait`. Then the directions are compared, in compass order:

- `direction-frame-size`: frame size and count match the set's most common.
- `direction-figure-height`: median figure height within 10% of the set's.
- `direction-footprint`: ground line within `groundTolerance`, and footprint centre within 10%, of the set's, as fractions of figure height.
- `direction-flicker` (with vision): a `flicker` decision on neighbouring directions' first frames.
- `direction-identity` (with vision and `--bible`): each first frame scored against the identity lock.

The last two are [advisory](decisions/model-checks.md#model-backed-checks-advisory-at-01) and never fail the run. The report goes to `<subject>-<action>.directions.json` in `--out`; a failing deterministic check exits 5 naming the directions.

## The checks

Deterministic checks run first, on pixels at the style's alpha cut (binary) or alpha 128 (soft). Each failing check names the frame and the reason. Ground and footprint bounds are fractions of the strip's figure height, `figureHeightPx`, the median over its frames. So a 64 px and a 512 px frame are held alike.

| Check              | Fails when                                                                                                                                                          | Bound (profile `animation.thresholds`)                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `template`         | the frame count or cycle length is outside the template                                                                                                             | the template                                                   |
| `beats`            | the strip has fewer frames than the template has beats                                                                                                              | the template                                                   |
| `ground-contact`   | a contact frame's feet baseline is off the ground line (the anchor's row)                                                                                           | `groundTolerance`, default 0.02                                |
| `footprint-drift`  | `planted`: a contact frame's footprint centre moves from the previous one's. `moving`: from its phase's (one stride earlier), else the loop's mean                  | `footprintDrift`, default 0.03 (the template's first)          |
| `silhouette`       | consecutive frames change more or less than the template allows                                                                                                     | the template                                                   |
| `loop-seam`        | the last → first distance exceeds the ratio × the largest consecutive distance, or × the floor when every step is smaller                                           | `loopSeamRatio`, default 1.5; `loopSeamFloor`, default 0.02    |
| `edge-halo`        | too many edge pixels are closer to the removed background than to the figure's own colours; without a recorded background, too many soft edge pixels are off-colour | `edgeFringeShare`, default 0.08; `edgeHaloShare`, default 0.22 |
| `identity-flicker` | a `flicker` decision answers that identity changes between two frames                                                                                               | `flickerCutoff`, default 0.5                                   |
| `holes`            | a `holes` decision answers that background removal cut part of the character away                                                                                   | `holeMinShare`, default 0.0001; `holeCutoff`, default 0.5      |

Fully transparent pixels that keep a colour are not a halo; writing a strip clears them.

**`edge-halo`** is exact: it reads pixels and the background the frame's provenance records (`matte` steps, or `stage`'s `matteBackgrounds`). `stage` and `apply` run it on each still and strip candidate too. It fails the strip.

**`holes`** and **`identity-flicker`** are typed Boolean decisions ([generation-knobs.md](generation-knobs.md)), so each reports the model's probability for its answer. They are [advisory](decisions/model-checks.md#model-backed-checks-advisory-at-01) until a stability entry qualifies for the route's model: marked `shadow`, with `filtering` saying why. `--no-vision` skips both, and the report says so; it never counts as a pass. Their routes and defaults are in [models.md](models.md).

- **`holes`.** `animation-qa --import` shows each frame's crop before removal (`frames/fNNN.source.png`) beside the cleaned figure over magenta: one decision per frame. Without the crop, pixels find see-through areas inside the outline, at least `holeMinShare` of the figure's area. Each frame with one gets a decision: hole, or gap between parts? `fix-frame` makes no `holes` call; `stage` makes one before-and-after decision per cut-out still on a `nativeAlpha` route . Decisions are in the report's `holeDecisions`.
- **`identity-flicker`.** One decision per consecutive pair, and the seam on a loop, shows both frames flattened over the preview backdrop. It asks: "Does the character's identity change between frame A and frame B, setting aside pose and brush texture?" Each decision is appended to `flicker.jsonl` in `--out`. It checks consistency within a strip only; scoring against the identity lock is separate.

## Onion skin and loop preview

QA uses each saved frame’s duration, then the strip’s uniform time, then the profile’s `frames.durationMs`. Beats and stride comparisons use the nearest frame start in elapsed time. A held pose contributes its full duration to the mean footprint. Both WebP previews and atlases default to 100 ms. They round to the nearest millisecond (62.5 becomes 63). Both require at least 1 ms after rounding. WebP also has a maximum of 16777215 ms. QA and Godot use the exact time.

For each family, beside the strip:

- `<family>.onion.png`: one cell per frame, over its previous frame (red) and next frame (blue), with the ground line, the anchor and the frame number. On a loop the seam wraps. Frames with a failed check have a red border. A last cell overlays every frame faintly, so drift shows.
- `<family>.webp`: a lossless animated WebP, looping at the strip's frame duration on a neutral backdrop.

`write-families` writes them into the import's `preview/`; `animation-qa` writes them, with `<family>.qa.json`, into `--out`. A run's `contact.png` shows up to six key frames per strip, always including every frame a deterministic check fails.

## Per-frame fix

`fix-frame` edits one frame with a reference. Image 1 is the approved neighbour (`--from <n>`) or key pose (`--key-pose <file>`); image 2 is the bad frame. The `edit` route makes one call, reserved against the cap first. The result is matted if it has no alpha, scaled, registered by its family's pin to the neighbour's, and styled to the profile. Every other frame stays byte-identical.

**Scale.** Silhouette area changes with pose, so the fix tries three scales against the reference: `area`, `height` and `head` (the top quarter's box). When they differ and the strip has more than one frame, one `fix-scale` decision picks the size that matches the surrounding frames. The `fixes` entry records the choice. An empty reference exits 2 before any spend.

`--out` receives the fixed strip, its provenance, its QA report and new previews. The provenance carries the strip's own record forward (`--provenance`, else `<strip>.provenance.json`) and adds the call, a `fixes` entry and an `edit-frame` transform. A model-edited frame makes the strip a composite with trained algorithmic media unless it was fully generated. The fix never writes into a target or sets a review value.

The provenance is checked before the edit call. It accepts a strip's own provenance (from `write-families`, `pick` or an earlier `fix-frame`) or an `op` or `recipe` record with the strip as an output. Any other file exits 2. A provenance that is not bound to the strip exits 2 `provenance_mismatch` ([decisions](decisions/provenance.md#provenance-is-bound-to-its-media)). One with no binding names the command that hands the strip off again.

## Proof on real art

`test/real/animation.real.ts` runs on a local sprite sheet, never committed: set `ANIMATION_SHEET` and `ANIMATION_GROUPING` (a confirmed grouping), and optionally `ANIMATION_OUT`. It imports, writes, runs QA and writes previews. With `VERCEL_AI_GATEWAY_API_KEY` it also runs one identity-flicker pass and one per-frame fix within the real-check budget (`test/real/budget.ts`). Run it with `pnpm test:real`.
