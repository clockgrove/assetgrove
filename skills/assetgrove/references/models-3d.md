# 3D characters and props

Read this for a 3D character or prop, or to rig, simplify or repaint one. Write the spec from [specs-3d.md](specs-3d.md). `stage`'s options are in [images.md](images.md#stage). Options as `--help` prints them; the "MCP tool" line gives the tool and its arguments.

## Bring in a model they have

Use [`stage-source`](own-files.md#stage-source) with `--source <file>.glb`, a `character-3d` or `prop-3d` spec and the `model-3d` profile preset. [Record its origin](own-files.md#record-where-it-came-from). Skip references, provider setup and detail levels. Show the measured dimensions and turntable renders before asking them to pick.

## Make one

1. **Profile.** 3D needs a `model3d` section: `init --profile-preset model-3d` writes it.
2. **Reference views.** The subject needs a `front` view in the bible. Make its views from photos with `turnaround` ([images.md](images.md#reference-views-from-photos)), or add an approved picture of its front with `bible anchor add --role positive --subject <id> --view front`. Without one, `stage` exits 2 before any spend.
3. **Provider.** The 3D calls go to Tripo and need `TRIPO_API_KEY` as well as the picture provider's key. Tripo receives the painted views. On v3, v3.1-20260211 makes low-poly meshes of 500 to 20,000 triangles and v3.5-20261108 is used above that or without a limit unless settings pin a model. Stay within 100,000 faces for rigs. Biped rigs use v3.0-20260909 and quadrupeds v2.5-20260210. Only walk has a quadruped preset. Budget $0.40 for generation, $0.25 for a rig and $0.10 per clip. Regenerate expired models after seven days. Check an open older-API job with Tripo before starting over.
4. **Forecast** with `stage --dry-run`. For a character, read each `plan.clips[]` family's `delivery` and tell the person: `direct` will arrive, `map` may come back missing, `cannot` will.
5. **Run `stage`** after their yes. Report `unusableSpend`, the cost of rejected candidates and missing clips.
6. **Show the `previews`:** side-by-side views, each candidate, each clip's frames, and a `.usdz` that turns on an iPhone and stands in the room from Files.
7. **They pick.** For a Three.js game, place the model with [the Three.js guide](https://github.com/clockgrove/assetgrove/blob/main/docs/threejs.md); ask before adding a file or dependency to their game.

## A four-legged character

When the provider's rig or clips fail a four-legged candidate, use the shared rig the package ships, which needs no provider rig or clip call. In the profile's `model3d`, set:

```json
{ "rig": { "template": "assetgrove:quadruped-plantigrade", "kind": "quadruped" }, "gaits": { "walk": "assetgrove:quadruped-plantigrade-walk" } }
```

For an animal that walks on its toes, with heels off the ground, name `assetgrove:quadruped-digitigrade` and `assetgrove:quadruped-digitigrade-walk` instead. No file is copied. `rig` then re-rigs a model you already have, free. See [the shipped rigs](https://github.com/clockgrove/assetgrove/blob/main/rig/README.md).

## Refine a picked model

- **Its colour or fur looks wrong:** `look-dev` repaints it in the bible's look (paid, $3 cap by default).
- **It is too heavy for the game:** `lod` makes lighter levels within the profile's budgets, free.

Each stages one new candidate to show and pick.

## Commands

### `rig`

```text
rig --model <model.glb> --provenance <provenance.json> --spec <spec.json> --profile <profile.json> [--runs .assetgrove/runs] [--json]
```

Re-rigs a 3D character on the target's shared skeleton (`model3d.rig`) and generates the clips its gait profiles and motions declare. Checks each clip and the model; stages one candidate to pick. Spends nothing; exits 5 when QA fails.

MCP tool: `rig`, arguments `model`, `provenance`, `spec`, `profile`, `runs`.

### `lod`

```text
lod --run <run dir> --candidate <id> [--profile <profile.json>] [--runs .assetgrove/runs] [--json]
lod --model <model.glb> --provenance <provenance.json> --spec <spec.json> --profile <profile.json> [--runs .assetgrove/runs] [--json]
```

Makes the profile's detail-level chain (`model3d.lods`) and a rendition per quality tier (`model3d.tiers`). Each level keeps the skeleton, skin weights, clips and UVs; one failing its check is left out with a reason. Stages one candidate. Spends nothing; exits 5 when QA fails.

MCP tool: `lod`, arguments `run`, `candidate`, `model`, `provenance`, `spec`, `profile`, `runs`.

### `look-dev`

```text
look-dev --model <model.glb> --provenance <provenance.json> --spec <spec.json> --bible <BIBLE.md> --profile <profile.json> [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Repaints a picked 3D character's base colour in the bible's look, glosses the eyes, writes fur groom maps and seasonal tints (`model3d.groom`), and stages one candidate with before-and-after renders, listed in `previews` (`compare-<view>.png`). Cap: the profile's `model3d.lookdev.capUsd`, else $3. Exits 5 on a failed check. See [look-dev](https://github.com/clockgrove/assetgrove/blob/main/docs/look-dev.md).

MCP tool: `look_dev`, arguments `model`, `provenance`, `spec`, `bible`, `profile`, `cap`, `runs`, `workItem`, `round`.
