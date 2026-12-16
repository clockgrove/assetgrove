# Real-time 3D props

`stage` turns a `prop-3d` spec and the bible's approved references of the prop into static binary glTF (`.glb`) candidates: furniture, plants, fences, small buildings. It QA-filters them within the cost cap and writes turntable renders. `pick` writes the chosen candidate into a target whose profile declares `model3d`. Assetgrove never picks.

A prop is made like a [character](characters-3d.md) with no rig and no clips. This page covers what differs.

```sh
assetgrove stage --spec bench-3d.json --bible .assetgrove/art-direction/BIBLE.md --profile profile.json --dry-run
assetgrove stage --spec bench-3d.json --bible .assetgrove/art-direction/BIBLE.md --profile profile.json   # TRIPO_API_KEY
assetgrove pick --run .assetgrove/runs/<run> --candidate c2 --target ../my-game
assetgrove lod --run .assetgrove/runs/<run> --candidate c1
```

## Contract

Targets read the field names below. Fields may be added, but not renamed. A worked spec is [examples/prop-3d/bench-3d.json](examples/prop-3d/bench-3d.json).

**Spec**

```json
{
  "kind": "prop-3d",
  "assetId": "bench",
  "subject": "bench",
  "bounds": { "widthM": 1.2, "heightM": 0.8, "depthM": 0.5 },
  "tier": "phone",
  "fields": { "semantic": { "role": "prop", "entity": "grove.bench" } }
}
```

- `subject` (optional, default `assetId`): the bible subject whose approved references are sent, as for a character ([What a candidate is](characters-3d.md#what-a-candidate-is)). A subject with no approved references, or whose views are all declared with no `front`, is refused before any spend (exit 2), `--dry-run` included.
- Size, exactly one of:
  - `heightM`: the height in metres the model is scaled to.
  - `bounds`: `{ widthM, heightM, depthM }` in metres. Width is across the profile's `forward` axis and depth along it. The model is scaled uniformly to the largest size that fits inside the box.
- `tier` (optional): a tier of `model3d.tiers` whose budgets replace the keys it declares.
- `tierClass` (optional, default `prop`): the class that class-nested tiers and `model3d.budgets` are read under. For example: `"phone": { "character": { ... }, "prop": { "triangles": 8000, "textureMaxPx": 1024 } }`.
- `fields`: reaches the templates as `spec.fields.*`.
- `gait`, `clips` and `stage --note` are refused (exit 2).

**Target profile:** the same `model3d` section as for characters ([Contract](characters-3d.md#contract)), every budget included.

**Template outputs:** as for characters, with `output.facing` (see Facing below) and without `output.rig`, `output.clips`, `output.gait` or `output.missingClips`.

## What a candidate is

Each candidate makes three calls:

1. **Generate** (`model3d` route). The call gets the checked triangle budget and every approved reference of the subject, front first. On Tripo, a front with a back, left or right view goes as `multiview_to_model`, whose slots are front, left, back and right. A front alone goes as `image_to_model`. A flat subject (depth under a tenth of its width, [#645](decisions.md#a-turnaround-cell-is-empty-only-when-it-holds-no-figure-flat-is-a-depth-under-a-tenth-of-the-width-645)) is sent its whole three-view lock, so its front and back are used ([#658](decisions.md#a-flat-subject-is-sent-its-whole-lock-658)).
2. **Facing**: one `model3d-facing` decision. It is shown the raw model at yaw 0°, 90°, 180° and 270° beside the subject's first `front` reference. It is asked which render shows the side that reference shows. It answers `unclear` when none clearly does, or the prop looks the same from every side.
   - The answer turns the model only when `src/qa/stability.json` qualifies the `prop-facing` check on the run's `model3d-facing` model ([bars](decisions.md#model-backed-checks-advisory-at-01), [#649](decisions.md#a-prop-is-oriented-by-its-front-reference-never-rejected-for-facing-649)). A yaw answer then faces that side to the profile's `forward`.
   - `unclear`, or an unqualified model, keeps the route's `forward`.
   - The `facing` check always passes. Its reason, `parameters.facing` and `output.facing` record:
     - `answer`, `probability`, `routeForward` and `qualified`;
     - `sourceForward`: the axis turned from;
     - `rotationDeg`: the yaw added to the route's turn, in (-180, 180].
   - The four `facing-yaw-<deg>.png` renders are written beside the candidate.
3. **Identity** (`identity` route), in shadow mode: it never filters.

No `rig3d`, `clips3d` or `clip-map` call is made. `--dry-run` lists these three calls per candidate and one `reference-view` call per reference with no declared view. `plan.budget` reports the limits in force.

**Normalise.** A single root node turns the model from its facing to the profile's `forward`. It scales the model to `heightM` or to fit `bounds`, stands it on y = 0 and centres it on x and z. Any animation the provider returned is dropped.

**QA**, recorded per candidate:

- `gltf-validator` and `mesh-hierarchy`, as for characters.
- [Core's model checks](characters-3d.md#cores-model-checks): `glb-container`, `budget-<name>` and `bounds`. With `heightM`, `bounds` is as for characters. With a `bounds` box, it passes when:
  - every extent is within its bound plus `model3d.boundsTolerance` of it;
  - every extent is at least 20% of its bound ([#654](decisions.md#a-props-fitted-extents-must-each-reach-a-fifth-of-their-bound-654));
  - at least one extent meets its bound within the tolerance.

  So a model the wrong shape for its box fails even though one side fits. The reason reads, for example, `width 0.06 m is 2.5% of its bound 2.4 m, under the shape floor of 20%`.
- `turntable`: `front.png`, `three-quarter.png`, `side.png` and `back.png` in `<run>/c<n>-prop-3d/`, from 15° above the horizon, and `turntable-preview.mp4`, one turn of 24 frames at 10 fps. A loop preview is an H.264 MP4, which an iPhone plays when tapped; without its [optional encoder](decisions.md#loop-previews-are-h264-mp4-through-an-optional-peer-1079), a passed `loop-preview` reason says how to install it. The run's `contact.png` shows each candidate's views. The folder also holds the [phone preview](characters-3d.md#phone-preview), `<subject>-c<n>.usdz`, at the spec's size. The run's result and the pick form list the `.usdz` and the turning loop, after `compare-c<n>.png` when there are references, under [`previews`](library.md#facets-and-staged-candidate-links).
- `facing` and `identity-lock`: recorded, never filtering.

A candidate that fails a filtering check is not staged. The run's `rejections` list it with its reasons, cost and renders.

## Spend

`stage` reserves every call against the cap before the first one, as for characters ([Spend](characters-3d.md#spend)). A run that does not fit is refused (exit 3). `--dry-run` prints the forecast without a key.

## Hand-off

`pick` is as for characters ([Hand-off](characters-3d.md#hand-off)). The provenance parameters include `heightM` or `bounds`, `tier`, `tierClass`, `references` and `facing`. The card, review record, folder indexes and log are written beside the `.glb`. [Hand-off shape](characters-3d.md#hand-off-shape), [Compression](characters-3d.md#compression) and [The profile at pick](characters-3d.md#the-profile-at-pick) apply to props too. A manifest template shared with characters marks `"{{output.clips?}}"` and `"{{output.rig?}}"` optional.

## Detail levels

`assetgrove lod` makes the level chain and tiers as for characters ([Detail levels and tiers](characters-3d.md#detail-levels-and-tiers)), reading tiers under the spec's class, `prop` by default. No clip checks apply.

## Providers

As for characters ([Providers](characters-3d.md#providers)). `test/release/prop-3d-cli.test.ts` runs the whole path through the CLI on the scripted provider.
