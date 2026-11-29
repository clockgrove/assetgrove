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

- `tier` (optional) names a tier of the profile's `model3d.tiers`. Without it, `model3d.budgets` apply.
- `tierClass` (optional, default `prop`) is the class a class-nested tier's budgets are read under. Tiers nest by class, for example `"tiers": { "phone": { "character": { ... }, "prop": { "triangles": 8000, "textureMaxPx": 1024 } } }`. A tier or class the profile does not declare is refused before any spend (exit 2).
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
| `output.facing`, `output.identity`                                                           | as for characters        |

There is no `output.rig`, `output.clips`, `output.gait` or `output.missingClips`.

## What a candidate is

Per candidate, three calls are made:

1. **Generate** (`model3d` route: image-to-3D, Tripo by default). The checked triangle budget goes with the call as `maxTriangles`.
2. **Facing**: one `model3d-facing` decision ($0.001). As for characters ([Facing](characters-3d.md#what-a-candidate-is)), the raw model is rendered at four yaws and the decision picks its front. The `facing` check passes only when that is the route's `forward`. Otherwise the candidate fails with the four `facing-yaw-<deg>.png` renders, and no identity call is made.
3. **Identity** (`identity` route), in shadow mode: it never filters.

No `rig3d`, `clips3d` or `clip-map` call is planned or made. The forecast (`--dry-run`, `perCandidate`) lists only `model3d`, `model3d-facing` and `identity`, plus, per request, one `reference-view` call for each reference without a declared view.

**Normalise.** The scene gets a single root node that turns the model from the route's `forward` to the profile's, scales it (to `heightM`, or to fit `bounds`), stands it on y = 0 and centres it on x and z. Any animation the provider returned is dropped.

**QA**, recorded per candidate:

- `gltf-validator` and `mesh-hierarchy`, as for characters.
- Core's model checks ([Core's model checks](characters-3d.md#cores-model-checks)):
  - `glb-container`.
  - `budget-<name>`, against the tier's limits under the class, else `model3d.budgets`. For example `triangles 9000 over the budget of 8000 (tier phone, class prop)`.
  - `bounds`. With `heightM`, as for characters. With `bounds`, every extent is within its bound plus `model3d.boundsTolerance` of it, and at least one meets its bound within that tolerance. For example `size 1.2 × 0.4 × 0.3 m (width × height × depth) fits bounds 1.2 × 0.8 × 0.5 m, width within 0.012 m (1%) of 1.2 m`.
- `turntable`: renders in `<run>/c<n>-prop-3d/`, from a fixed camera 15° above the horizon with one directional light plus ambient:
  - `front.png`, `three-quarter.png`, `side.png` and `back.png`;
  - `turntable-preview.webp`, an animated, looping WebP of one full turn from the three-quarter elevation, 24 frames at 10 fps.

  The run's `contact.png` shows each candidate's turntable views.

- `facing`, as above.
- `identity-lock`, in shadow mode as for characters.

A candidate that fails a filtering check is not staged. It is listed in the run's `rejections` with its reasons, its cost and its renders.

## Spend

`stage` reserves every call against the cap before the first one, as for characters ([Spend](characters-3d.md#spend)). The default routes reserve $0.502 per candidate: $0.50 for `model3d`, $0.001 for `model3d-facing` and $0.001 for `identity`. So 4 candidates reserve $2.008 against the $5 default cap, plus $0.001 for each reference whose view is judged. A run that does not fit is refused (exit 3). `--dry-run` prints the forecast without a key.

## Hand-off

`pick` is as for characters ([Hand-off](characters-3d.md#hand-off)). It writes the `.glb` through the profile's `layout` and `manifest` templates, then runs its validator. The manifest has review pending, and the digital source type is embedded. The provenance records models, routes, the prompt and parameters (including `heightM` or `bounds`, `tier` and `tierClass`, `references` and `facing`), costs and the `outputGrant`. The card, review record, folder indexes and log are written beside the `.glb`, and `assetgrove library check` passes. A target's manifest may take fewer fields: see [Hand-off shape](characters-3d.md#hand-off-shape).

## Detail levels

`assetgrove lod --run <run> --candidate c1` makes the level chain and the tier renditions from the profile's `model3d.lods` and `tiers`, as for characters ([Detail levels and tiers](characters-3d.md#detail-levels-and-tiers)). It reads tiers under the spec's class, `prop` by default. No clip checks apply, since a prop has none.

## Providers

The provider contract, routes and prices are as for characters ([Providers](characters-3d.md#providers)). `test/release/prop-3d-cli.test.ts` runs the whole path through the CLI on the scripted provider (`test/fixtures/model3d-script.ts`).
