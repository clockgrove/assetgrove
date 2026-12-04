# Real-time 3D props

Static 3D props and structures (furniture, plants, fences, small buildings) are made with the same `stage` and `pick` commands as other kinds. `stage` takes a `prop-3d` spec and the bible's approved references of the prop. It generates binary glTF (`.glb`) candidates within the cost cap and QA-filters them, then writes turntable renders for the person. `pick` writes the candidate the person chooses into a target whose profile declares `model3d`. Assetgrove never picks.

A prop is made like a [character](characters-3d.md) without the rig and animation stages: it has no rig and no clips. This page covers what differs. Anything not said here is as in [characters-3d.md](characters-3d.md).

```sh
assetgrove stage --spec bench-3d.json --bible .assetgrove/art-direction/BIBLE.md --profile profile.json --dry-run
assetgrove stage --spec bench-3d.json --bible .assetgrove/art-direction/BIBLE.md --profile profile.json   # TRIPO_API_KEY
assetgrove pick --run .assetgrove/runs/<run> --candidate c2 --target ../my-game
assetgrove lod --run .assetgrove/runs/<run> --candidate c1
```

## Contract

Targets read the field names below. Fields may be added, but not renamed. The worked spec is [examples/prop-3d/bench-3d.json](examples/prop-3d/bench-3d.json).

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

- `subject` (optional, defaults to `assetId`) is the bible subject whose approved references are sent: the references whose `subject` is it, not the perspective sample. They need a front view, with the same view rules as for characters (a declared `view`, else one cached `reference-view` decision; see [What a candidate is](characters-3d.md#what-a-candidate-is)). A subject with no approved references is refused before any spend (exit 2), `--dry-run` included.
- Size: exactly one of
  - `heightM`, which scales the model to that height in metres; or
  - `bounds`: `{ "widthM", "heightM", "depthM" }` in metres. Width is across the profile's `forward` axis, depth along it and height up. The model is scaled uniformly to the largest size that fits inside the box and is never stretched, so at least one extent meets its bound.

  A spec with neither or both is refused (exit 2).

- `tier` (optional) names a tier of the profile's `model3d.tiers`. Without it, the spec reads `model3d.budgets` under its class (`tierClass`, else `prop`). With it, the tier replaces the keys it declares ([budgets by class](characters-3d.md#contract)).
- `tierClass` (optional, default `prop`) is the class a class-nested tier and class-nested `model3d.budgets` are read under. Tiers nest by class, for example `"tiers": { "phone": { "character": { ... }, "prop": { "triangles": 8000, "textureMaxPx": 1024 } } }`. A tier or class the profile does not declare is refused before any spend (exit 2).
- `gait` and `clips` are refused (exit 2): a prop is static. `stage --note` is refused, as for `character-3d`.
- `fields` reaches the templates as `spec.fields.*`.

**Target profile**

The same `model3d` section as for characters ([Contract](characters-3d.md#contract)). A profile without it is refused before any spend (exit 2). Every budget applies as for characters, `budgets.bones` included.

**Template outputs**

| Field                                                                                        | Value                    |
| -------------------------------------------------------------------------------------------- | ------------------------ |
| `output.path`, `output.sha256`                                                               | set at hand-off          |
| `output.mediaType`                                                                           | `model/gltf-binary`      |
| `output.extension`                                                                           | `glb`                    |
| `output.triangles`, `output.textureMaxPx`, `output.materials`, `output.bones`, `output.lods` | measured                 |
| `output.bounds`                                                                              | `{ min, max }` in metres |
| `output.facing`                                                                              | see Facing below         |
| `output.identity`                                                                            | as for characters        |

There is no `output.rig`, `output.clips`, `output.gait` or `output.missingClips`.

## What a candidate is

Per candidate, three calls are made:

1. **Generate** (`model3d` route: image-to-3D, Tripo by default). The checked triangle budget goes with the call as `maxTriangles`: the tier's, else the class's `model3d.budgets`.

   The call is sent every approved reference of the subject, front first. A flat subject (depth under a tenth of its width, [#645](decisions.md#a-turnaround-cell-is-empty-only-when-it-holds-no-figure-flat-is-a-depth-under-a-tenth-of-the-width-645)) is sent its three-view lock this way: front, three-quarter and back. On Tripo, a front with a back, left or right view goes as `multiview_to_model`, whose slots are front, left, back and right, so a three-view lock's front and back are used and its three-quarter view is not. A front alone goes as `image_to_model`. This is the measured-best input for flat subjects: the front alone built a sign as a crate, and adding drawn edge-on side views did no better than the lock ([measurement](decisions.md#a-flat-subject-is-sent-its-whole-lock-658)).
2. **Facing**: one `model3d-facing` decision ($0.001), asked a prop question. The raw model is rendered at four yaws (0°, 90°, 180° and 270°), and the decision is shown those renders beside the subject's approved front reference (the first reference whose view is `front`). It asks which render shows the side the front reference shows. The answer is `unclear` when none clearly does, or when the prop looks the same from every side (a bowl, a round planter). The character question (which render shows the head and face) is not asked of a prop.

   The facing never fails a prop. What it does depends on whether the `prop-facing` check qualifies to filter on the run's `model3d-facing` model: a stability entry in `src/qa/stability.json` that meets the bars in [decisions.md](decisions.md#model-backed-checks-advisory-at-01).
   - Qualified, with a yaw answer: normalise turns the model so that render's side faces the profile's `forward`.
   - `unclear`, or not yet qualified: the model keeps the orientation the provider returned it in, the route's `forward`.

   It qualifies on `perplexity/pplx-decider-v1.2`, the default `model3d-facing` model ([measurement](decisions.md#a-prop-is-oriented-by-its-front-reference-never-rejected-for-facing-649)). On any other model the route's facing holds until the check is measured there.

   The `facing` check always passes. Its reason, `parameters.facing` and `output.facing` record:
   - `answer`: the axis the answer names, or `unclear`;
   - `probability`: the decision's confidence;
   - `routeForward`;
   - `qualified`;
   - `sourceForward`: the axis normalise turned from;
   - `rotationDeg`: the yaw the answer added to the route's turn, in (-180, 180], 0 when the route's facing held.

   The four `facing-yaw-<deg>.png` renders are written beside the candidate.
3. **Identity** (`identity` route), in shadow mode: it never filters.

No `rig3d`, `clips3d` or `clip-map` call is planned or made. The forecast (`--dry-run`, `perCandidate`) lists only `model3d`, `model3d-facing` and `identity`, plus, per request, one `reference-view` call for each reference without a declared view. `plan.budget` (and the plan's `budget:` line) reports the `limits` in force, with `tier` and `tierClass` when they apply.

**Normalise.** The scene gets a single root node that turns the model from its facing (the route's `forward`, or the qualified facing answer) to the profile's `forward`, scales it (to `heightM`, or to fit `bounds`), stands it on y = 0 and centres it on x and z. Any animation the provider returned is dropped.

**QA**, recorded per candidate:

- `gltf-validator` and `mesh-hierarchy`, as for characters.
- Core's model checks ([Core's model checks](characters-3d.md#cores-model-checks)):
  - `glb-container`.
  - `budget-<name>`, against the tier's limits under the class, else `model3d.budgets` (under the class when nested). For example `triangles 9000 over the budget of 8000 (tier phone, class prop)`, or without a tier, from nested budgets, `triangles 31000 over the budget of 30000 (class prop)`.
  - `bounds`. With `heightM`, as for characters. With `bounds`, the check has three conditions:
    - every extent is within its bound plus `model3d.boundsTolerance` of it;
    - every extent is at least 20% of its bound, the shape floor ([measurement](decisions.md#a-props-fitted-extents-must-each-reach-a-fifth-of-their-bound-654));
    - at least one extent meets its bound within the tolerance.

    For example, `size 1.2 × 0.4 × 0.3 m (width × height × depth) fits bounds 1.2 × 0.8 × 0.5 m, width within 0.012 m (1%) of 1.2 m`. A model the wrong shape for its box fails, even though one side fits. For example, a box fitted to a panel's 0.1 m depth fails with `size 0.06 × 0.2 × 0.1 m (width × height × depth) is not the shape of bounds 2.4 × 1.8 × 0.1 m: width 0.06 m is 2.5% of its bound 2.4 m, under the shape floor of 20%; height 0.2 m is 11.1% of its bound 1.8 m, under the shape floor of 20%`.
- `turntable`: renders in `<run>/c<n>-prop-3d/`, from a fixed camera 15° above the horizon with one directional light plus ambient:
  - `front.png`, `three-quarter.png`, `side.png` and `back.png`;
  - `turntable-preview.webp`, an animated, looping WebP of one full turn from the three-quarter elevation, 24 frames at 10 fps.

  The run's `contact.png` shows each candidate's turntable views.

- `facing`, as above: recorded, never filtering.
- `identity-lock`, in shadow mode as for characters.

A candidate that fails a filtering check is not staged. It is listed in the run's `rejections` with its reasons, its cost and its renders.

## Spend

`stage` reserves every call against the cap before the first one, as for characters ([Spend](characters-3d.md#spend)). The default routes reserve $0.502 per candidate: $0.50 for `model3d`, $0.001 for `model3d-facing` and $0.001 for `identity`. So 4 candidates reserve $2.008 against the $5 default cap, plus $0.001 for each reference whose view is judged. A run that does not fit is refused (exit 3). `--dry-run` prints the forecast without a key.

## Hand-off

`pick` is as for characters ([Hand-off](characters-3d.md#hand-off)). It writes the `.glb` through the profile's `layout` and `manifest` templates, then runs its validator. The manifest has review pending, and the digital source type is embedded. The provenance records models, routes, the prompt and parameters (including `heightM` or `bounds`, `tier` and `tierClass`, `references` and `facing`), costs and the `outputGrant`. The card, review record, folder indexes and log are written beside the `.glb`, and `assetgrove library check` passes. A target's manifest may take fewer fields: see [Hand-off shape](characters-3d.md#hand-off-shape). The `model3d.handoff.meshopt` and `ktx2` settings apply to props too: see [Compression](characters-3d.md#compression).

A prop has no `output.clips` or `output.rig`: a manifest template shared with characters marks them optional (`"{{output.clips?}}"`, `"{{output.rig?}}"`). A template value that is undefined and not optional exits 2 `invalid_input` before any write, naming the template, the field and that `?` form in `error.template`. A target that fixes its templates after staging picks the staged props without staging again: `pick` (and `pick --batch`) reads the target's current profile (`--profile`, else `<target>/.assetgrove/profile.json`) and, when it differs from the run's snapshot only in the `manifest` and `layout` templates and the `validator`, hands off with it and records it in the provenance (`currentProfile`: the fields taken, the file's sha256 and its path relative to the target when it is inside it). Any other difference, such as `model3d.boundsTolerance` or a budget, exits 2 `plan_changed` naming every differing field. See [The profile at pick](characters-3d.md#the-profile-at-pick).

## Detail levels

`assetgrove lod --run <run> --candidate c1` makes the level chain and the tier renditions from the profile's `model3d.lods` and `tiers`, as for characters ([Detail levels and tiers](characters-3d.md#detail-levels-and-tiers)). It reads tiers under the spec's class, `prop` by default. No clip checks apply, since a prop has none.

## Providers

The provider contract, routes and prices are as for characters ([Providers](characters-3d.md#providers)). `test/release/prop-3d-cli.test.ts` runs the whole path through the CLI on the scripted provider (`test/fixtures/model3d-script.ts`).
