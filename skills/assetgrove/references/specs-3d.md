# 3D specs

Read this to write a `character-3d` or `prop-3d` spec; [models-3d.md](models-3d.md) has the steps around it. A spec is the JSON file `stage --spec` reads. A malformed or refused field exits 2 before any spend, `--dry-run` included. The tables are generated from `src/model3d/spec-schema.ts` by `pnpm specs-3d`; do not edit them by hand.

## `character-3d`

| Field | Required | What it is |
| --- | --- | --- |
| `kind` | yes | `"character-3d"`. |
| `assetId` | yes | The asset's id. It names the candidates and the handed-off files. |
| `subject` | no | The bible subject whose approved references are sent. Defaults to `assetId`. A subject with no possible `front` reference exits 2: run `turnaround`. |
| `gait` | yes | `biped` or `quadruped`. It chooses the rig. |
| `clips` | no | Distinct lower-case animation families, such as `idle`. Default none. Read `plan.clips` of `stage --dry-run`. |
| `heightM` | no | Positive metres the model is scaled to and checked against. Unset keeps the provider's units as metres. |
| `bounds` | no | A box in metres, as for a prop. Sizes only the phone preview (`.usdz`) when `heightM` is unset, never the model. |
| `tier` | no | A tier of the profile's `model3d.tiers`. Its budgets replace the keys it declares. |
| `tierClass` | no | A class the profile declares (`character`, `prop`, `vehicle` or any other): the class class-nested budgets and tiers are read under. Unset, budgets are read under `character`, and a class-nested tier needs it set. |
| `look` | no | A bible look. Generation sends the subject's references of every look; only `look-dev` narrows them to this look's and untagged ones. |
| `fields` | no | Values the profile's manifest template reads as `spec.fields.*`. |

```json
{"kind": "character-3d", "assetId": "fern", "gait": "biped"}
```

## `prop-3d`

| Field | Required | What it is |
| --- | --- | --- |
| `kind` | yes | `"prop-3d"`. |
| `assetId` | yes | The asset's id. It names the candidates and the handed-off files. |
| `subject` | no | The bible subject whose approved references are sent. Defaults to `assetId`. A subject with no possible `front` reference exits 2: run `turnaround`. |
| `heightM` | one of `heightM`, `bounds` | Positive metres tall. The model is scaled uniformly to fit. |
| `bounds` | one of `heightM`, `bounds` | `{ "widthM": 1, "heightM": 1, "depthM": 1 }`, positive metres. Width is across the profile's `forward` axis, depth along it. Scaled uniformly to the largest size that fits. |
| `tier` | no | A tier of the profile's `model3d.tiers`. Its budgets replace the keys it declares. |
| `tierClass` | no | A class the profile declares (`character`, `prop`, `vehicle` or any other), as for a character. Defaults to `prop`, so a tier `"phone": { "character": { ... }, "prop": { ... } }` gives a prop its `prop` budgets. |
| `look` | no | A bible look. Generation sends the subject's references of every look; only `look-dev` narrows them to this look's and untagged ones. |
| `fields` | no | Values the profile's manifest template reads as `spec.fields.*`. |
| `gait` | refused | Exits 2: a prop is static. Use `character-3d` for a rigged, animated model. |
| `clips` | refused | Exits 2: a prop is static. Use `character-3d` for a rigged, animated model. |

```json
{"kind": "prop-3d", "assetId": "bench", "heightM": 0.8}
```

`stage --note` is refused for a prop (exit 2).
