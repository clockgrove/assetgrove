# Real-time 3D characters

`stage` turns a `character-3d` spec and the bible's approved references of the character into rigged, animated binary glTF (`.glb`) candidates, QA-filters them within the cost cap and writes turntable renders. `pick` writes the chosen candidate into a target whose profile declares `model3d`. Assetgrove never picks.

Static props: [props-3d.md](props-3d.md). [look-dev.md](look-dev.md) gives a picked, rigged character its base colour, fur groom maps and eyes.

```sh
assetgrove stage --spec fern-3d.json --bible .assetgrove/art-direction/BIBLE.md --profile profile.json --dry-run
assetgrove stage --spec fern-3d.json --bible .assetgrove/art-direction/BIBLE.md --profile profile.json   # TRIPO_API_KEY
assetgrove pick --run .assetgrove/runs/<run> --candidate c2 --target ../my-game
```

## Bring in an existing model

For a character you made, save `{"kind":"character-3d","assetId":"fern","gait":"biped"}` as `fern.json`. Use a self-contained binary glTF and a profile with `model3d`. No key, reference views, provenance file or `lods` block is needed.

```sh
assetgrove stage-source --source fern.glb --spec fern.json --profile profile.json --digital-source-type digitalCreation
```

For a purchased model, supply [supplier terms](sheet-import.md#supplier-terms) with `--origin origin.json` and declare how it was made. A character's gait must match the configured rig. For a [prop](props-3d.md), even an animated door, use `prop-3d` and give its size. Leave clips out of the prop spec. The file supplies them.

The free checks and turntable renders let you review `c1` before `pick`. Open the PNGs in `previews`. The result’s `fields` give `bounds.min` and `bounds.max` in metres, triangles, materials, textures, bones and clips with names and durations in milliseconds. If the size disagrees, check the measurements against your intent before copying them into the spec. Staging keeps the original bytes. It never rescales, repairs or retargets the model. Picking this candidate adds the usual metadata and skips profile compression.

## Contract

Targets read the field names below. Fields may be added, not renamed.

**Spec**

```json
{
  "kind": "character-3d",
  "assetId": "fern",
  "subject": "fern",
  "gait": "quadruped",
  "clips": ["idle"],
  "heightM": 0.45,
  "fields": { "semantic": { "role": "actor", "entity": "grove.fern" } }
}
```

Each field, whether it is required, and what it is: [3D specs](../skills/assetgrove/references/specs-3d.md#character-3d).

**Target profile**

```json
"model3d": {
  "format": "glb",
  "budgets": { "triangles": 40000, "textureMaxPx": 2048, "materials": 4, "bones": 80, "lods": 1 },
  "forward": "+z",
  "units": "m",
  "turntable": { "sizePx": 512 },
  "loopTolerance": { "rotationDeg": 2, "translationFraction": 0.01 }
}
```

- `format` must be `glb` and `units` `m`.
- `budgets`: whole numbers for `triangles`, `textureMaxPx`, `materials`, `bones` and `lods`. They may nest by class, as a tier does: `{ "character": { ... }, "prop": { ... } }`.
- `forward`: `+z` (default), `-z`, `+x` or `-x`.
- `turntable.sizePx`: 32 to 4096, default 512.
- `loopTolerance`: default 2° and 0.01 of the model's height.
- `boundsTolerance`: the allowed height error as a fraction of `heightM`, above 0 and below 1, default 0.01.

`init --profile-preset model-3d` writes this section. A missing `model3d`, or an undeclared tier or class, is refused before any spend (exit 2).

**Template outputs**

- `output.path` and `output.sha256`, set at hand-off; `output.mediaType` `model/gltf-binary`; `output.extension` `glb`.
- `output.triangles`, `output.textureMaxPx`, `output.materials`, `output.bones` and `output.lods`, measured.
- `output.clips`: one `{ name, durationMs, loop }` per clip. `output.bounds`: `{ min, max }` in metres.
- `output.gait` and `output.identity` (the identity score).
- `output.missingClips` (`{ family, why }`). When present, `output.mappedClips` (`{ family, key, clip, probability, model }`) and `output.unmatchedClips` (`{ family, why }`).

The `.glb` carries each animation's `extras.loop`, since glTF has no loop flag. A template rig adds each clip's `extras.generated` and the asset's `extras.rig`.

## What a candidate is

1. **Generate** (`model3d` route) from the bible references whose `subject` is the character, less the perspective sample. Each reference's view, here and in `look-dev`, is:
   - A `view` declared on the reference wins ([target-profile.md](target-profile.md#style-bible)).
   - Otherwise the answer of one `reference-view` decision on the image and its `role`, cached in `<stateDir>/reference-views/<sha256>.json`.

   The forecast counts a view call per undeclared reference, cached or not. With no `front` view (a `sheet` does not count), `stage` exits 2 before any call, `--dry-run` included; with undeclared views, only after their view calls. To make the references from photos, run [`turnaround`](turnaround.md) and `pick` a candidate.

   References go front first. With a front view and at least one of left, back or right, Tripo builds from all of them (`multiview-to-model`); otherwise from the front alone. The triangle budget goes with the call as Tripo's `face_limit`.

   **Facing.** The raw model is rendered at yaw 0°, 90°, 180° and 270°. One `model3d-facing` decision picks the render that shows the model's front, or `unclear`. The `facing` check passes only when that is the route's `forward` (`+z` when unset). Otherwise no rig or clip call is made: the candidate is rejected with its unrigged model and the four `facing-yaw-<deg>.png` renders.

2. **Rig** (`rig3d` route): the provider's auto-rig. The route's `rigTypes` maps a gait to the provider's rig type.
3. **Clips** (`clips3d` route): the provider's library clips, retargeted onto the rig, one call per clip. The route's `library` maps gait → family → `{ clip, loop }`.
   - `direct`: a family that is a library key is planned with no call.
   - `map`: any other family goes to one `clip-map` decision per run. A clip chosen with a reported probability of at least 0.5 is delivered under the family's name and listed in `mappedClips`. Otherwise the family is listed in `missingClips`, never faked, and does not fail the candidate.
   - The clip's animation is the one the adapter names in the result's `animations` mapping, else the result's only animation. Animation names are never read. A family whose animation cannot be tied this way is listed in `unmatchedClips` and fails `clip-<family>`. So is one that animates a node the first clip's model lacks.
   - The clips are merged onto the first clip's model, in the spec's order, each named after its family. A looping family's last key is set to its first.
4. **Normalise.** A single root node:
   - turns the model from the route's `forward` (Tripo's is `+x`) to the profile's `forward`;
   - scales it to `heightM`;
   - stands it on y = 0 and centres it on x and z.
5. **QA**, recorded per candidate before the pick:
   - `gltf-validator`: the Khronos glTF validator reports no errors; warnings are listed, not failed.
   - `mesh-hierarchy`: a single scene root with triangle geometry.
   - [Core's model checks](#cores-model-checks).
   - `skeleton`: a skin with joints.
   - `clip-<family>`: the clip exists, lasts more than zero and animates joints of the skin. A missing family passes with `missing, not faked`.
   - `loop-<family>`: a looping clip's last pose returns to its first within `loopTolerance`.
   - `turntable`: front, three-quarter, side and back renders and 4 three-quarter frames per clip, from 15° above the horizon, in `<run>/c<n>-character-3d/`, filtered candidates included. Each clip, generated ones too, also loops in `<clip>-preview.mp4`, three-quarter at 10 fps.
   - `identity-lock`: the identity call scores the front and three-quarter renders against the approved references, always in shadow mode, even with `enforce`.

A candidate that fails a filtering check is not staged. The run's `rejections` list it with its reasons, cost, renders and, once its model exists, `c<n>.glb` with its `sha256` and `provenance`. `pick` never takes it; `rig` can re-rig it ([below](#shared-rig-and-generated-gait)). A candidate that failed before its model existed is listed in `errors`.

### Phone preview

The render folder also holds `<subject>-c<n>.usdz`, listed with the clip loops in [`previews`](library.md#facets-and-staged-candidate-links): the textured model at rest, front to the viewer, at the real size of the spec's `heightM` or `bounds`, else the look's `subjects.<id>.bounds`. An iPhone shows it in the chat; saved to Files and opened there, it can be placed in the room. `compare-views.png` shows the candidates side by side from the same angles, and each `<clip>-preview.mp4` has a `<clip>-frames.png` of its frames.

## Core's model checks

Core checks every `.glb` that `stage`, `stage-source`, `rig`, `lod` and `look-dev` write, before staging and before the target's validator runs at `pick`. The checks read the file and its side images through glTF-Transform, with no model call. A failure names the measured value and the limit:

- `glb-container`: the header, chunks and `asset.version` make a binary glTF 2.0. A file that fails gets only this reason.
- `budget-<name>`: each of `triangles`, `textureMaxPx`, `materials`, `bones` and `lods` is within its budget. A failure reads, for example, `triangles 52000 over the budget of 20000 (tier phone, class character)`. The budget is `model3d.budgets` (under the class when nested), with the spec's `tier` replacing the keys it declares. `stage --dry-run` reports it in `plan.budget`.
  Triangles are counted over the scene's mesh nodes. Texture size is the largest edge of any image, embedded or beside the model; an unreadable image fails. Bones are the unique joints over all skins. LODs are 1 plus the `MSFT_lod` levels.
- `bounds`, when the spec gives `heightM`: the rest-pose height is within `boundsTolerance` of it.
- `rig-template`, when the profile declares `model3d.rig`: every skin's bones are the template's joints, by name and in order. A template path resolves from the profile's directory, which `run.json` records as `profileDir`.
- `clip-<family>`, for each family in the spec's `clips`: a clip of that name lasts more than 0 ms. A family in `missingClips` passes with `missing, not faked`. `stage` and `rig` use their stricter `clip-<family>` instead.

A target's validator checks what its game owns: manifest, licences, engine rules, and every clip if it needs them.

## Shared rig and generated gait

A target can declare one skeleton template per kind of character, a gait per locomotion clip and [motions](#motions-besides-walking) for other clips. Assetgrove then fits the template and generates the clips itself, so every character of the kind shares one rig, and `stage` makes no `rig3d` or `clips3d` call. `assetgrove rig` does the same for an existing model:

```sh
assetgrove rig --model c3.glb --provenance c3/provenance.json --spec fern-3d.json --profile profile.json
assetgrove pick --run .assetgrove/runs/<run> --candidate c1 --target ../my-game
```

`--provenance` must be the model's own record:

- a handed-off model's provenance file;
- a staged candidate's `provenance` in `run.json` or `stage --json`;
- a record with no calls, for a model made outside Assetgrove (state its `digitalSourceType`).

Any other file exits 2 `provenance_mismatch` ([decisions](decisions/provenance.md#provenance-is-bound-to-its-media)). `lod` and `look-dev` check it alike.

`rig` also takes a rejected candidate (`c<n>.glb`, with its record from `rejections`) whose every failed check is a rig or clip check: `rig-template`, `skeleton`, `budget-bones`, or one starting `clip-`, `loop-`, `ends-`, `contact-`, `joint-limits-`, `skinning-`, `stretch-`, `compare-` or `reference-`. Otherwise it exits 2, naming the checks. `lod` and `look-dev` take staged candidates only.

```sh
jq '.rejections[] | select(.id == "c2") | .provenance' .assetgrove/runs/<run>/run.json > c2-provenance.json
assetgrove rig --model .assetgrove/runs/<run>/c2.glb --provenance c2-provenance.json --spec fern-3d.json --profile profile.json
```

`rig` stages a one-candidate run, `c1`. It calls no model, spends nothing, and exits 5 when it fails QA. The package ships [four-legged templates and walks](../rig/README.md). Re-rigging a look-dev'd model: [look-dev.md](look-dev.md).

### Rig contract

**Profile**

```json
"model3d": {
  "rig": { "template": "assetgrove:quadruped-plantigrade", "kind": "quadruped" },
  "gaits": {
    "walk": {
      "footfall": ["hind_l", "fore_l", "hind_r", "fore_r"],
      "dutyFactor": 0.68,
      "strideBodyLengths": 0.3,
      "stepHeightBodyLengths": 0.025,
      "backArchDeg": 12,
      "hipHeightRatio": 1.04,
      "headPitchDeg": 14,
      "tailPitchDeg": 10,
      "tailSwayDeg": 8,
      "speedBodyLengthsPerSecond": 0.35,
      "swingCurlDeg": { "fore": 55, "hind": 12 },
      "reference": "references/fern/gait-reference"
    }
  }
}
```

- `rig.template`: a path relative to the profile, or a shipped `assetgrove:<name>`. `rig.kind` names the character's kind.
- `rig.qa` (optional): `contactBodyLengths` (default 0.01), `slideBodyLengths` (0.01), `heelBodyLengths` (0.02), `minGirthRatio` (0.7) and `maxAreaStretch` (4).
- `gaits.<family>`, one clip family's gait, or a shipped `assetgrove:<name>`:
  - `footfall`: every template foot in touch-down order. Foot _i_ touches down at phase _i_ ÷ count.
  - `dutyFactor`: the fraction of the cycle each foot is down.
  - `strideBodyLengths` per cycle, `stepHeightBodyLengths` of swing lift and `speedBodyLengthsPerSecond`. The cycle lasts stride ÷ speed.
  - `backArchDeg` (over the `spine` joints), `headPitchDeg` and `tailPitchDeg` (from level): positive hunches the back or lowers the head or tail.
  - `hipHeightRatio`: hip height over shoulder height; above 1 carries the rump high.
  - `tailSwayDeg`: tail yaw amplitude, in step with the hips.
  - `swingCurlDeg: { fore, hind }` (optional): paw curl at mid-swing, default 0.
  - `hipSwayDeg` (optional): default a third of `tailSwayDeg`.
  - `reference` (optional): a directory of PNG or JPEG gait frames, relative to the profile.
  - `loop` (optional): default true.

**Template file**

```json
{
  "kind": "quadruped",
  "joints": [
    { "name": "pelvis", "parent": null, "rest": [0, 0.26, -0.08], "role": "pelvis" },
    {
      "name": "wrist_l",
      "parent": "elbow_l",
      "rest": [0.055, 0.03, 0.17],
      "limits": { "x": [-30, 80], "y": [-10, 10], "z": [-10, 10] },
      "stanceLimits": { "x": [-25, 30], "y": [-10, 10], "z": [-10, 10] }
    }
  ],
  "feet": [
    {
      "name": "fore_l",
      "joints": ["shoulder_l", "elbow_l", "wrist_l", "paw_l"],
      "plantigrade": true,
      "pair": "fore"
    }
  ]
}
```

- `rest`: the position in **body lengths**, the model's front-to-back extent at rest, tail included. +z is forward, +y up, +x the character's left. The origin is on the ground, at the bounds' centre on z and the torso's median x.
- `limits` and `stanceLimits`: degrees of local rotation from rest, as X-Y-Z Euler angles. Positive x pitches a forward-pointing bone down. An axis without a range is free. `stanceLimits` applies to an ankle or wrist while its foot bears weight.
- `role`: `pelvis`, `spine`, `neck`, `head` or `tail`.
- `feet[].joints`: upper (hip or shoulder), lower (knee or elbow), ankle (or wrist), toe. `plantigrade: true` stands the foot flat in stance. `pair` is `fore` or `hind`.

**Template outputs**, added to those above: `output.rig` (`{ template, sha256 }`), and on each clip `generated: true` and `speedMps`, the ground speed that keeps the in-place cycle's stance feet planted.

### What the rig does

1. **Fit.** Bake the normalised model at rest without skins or clips. Scale the template by body length, place feet at ground contacts and re-centre joints. Move outside joints into enclosed mesh without a travel cap. `parameters.rig.fit.movedBodyLengths` records each joint's displacement.
2. **Skin.** [Bone heat](decisions/characters-3d.md#bone-heat-follows-the-mesh) spreads weights along the welded surface for 80 rounds. Disconnected pieces diffuse separately. Subtract the fifth weight from the top four and normalise. A plantigrade foot's bone extends 0.6 of its length behind the ankle to carry the heel.
3. **Generate.** Each clip is deterministic and in place, keyed at 30 fps, its last key equal to its first. Legs are solved by two-bone inverse kinematics. In stance the skinned sole stays on y = 0 and moves back at the clip's speed; a plantigrade foot stays flat.
4. **QA**, per clip, on the written file's deformed mesh, 24 or more samples per cycle:
   - `contact-<clip>`: each stance sole stays within `contactBodyLengths` of the ground, slides at most `slideBodyLengths`, and a plantigrade heel stays within `heelBodyLengths` of its toe. A foot with under two stance samples fails.
   - `joint-limits-<clip>`: every joint within `limits`, and a weight-bearing ankle or wrist within `stanceLimits`.
   - `skinning-<clip>`: girth at each knee, elbow, ankle and wrist stays at least `minGirthRatio` of rest.
   - `stretch-<clip>`: skin stretch anywhere stays within `maxAreaStretch` ([measure](decisions/characters-3d.md#rig-qa-measures-skin-stretch-anywhere)).
   - `clip-<clip>`, `loop-<clip>` and `turntable` as above, plus `<clip>-side.png`. Gait `reference` frames are shown under the clip's in `<clip>-vs-reference.png`; unreadable ones fail `reference-<clip>`.
   - `compare-<clip>`, in shadow: foot contact of the source's own clip of the family, if any, beside the generated one.
5. **Provenance.** `parameters.rig` records the kind, the template and each gait with their sha256, the source model's sha256, the QA tolerances and the fit. A `rig` run keeps the source's calls, cost and output grant, and adds `parameters.rerig` (`sourceModel`, `sourceModelSha256`) and a `rig-generated-gait` step.

## Motions besides walking

A target with a shared rig can declare its other clips as motions, looping idles and one-shot gestures, generated on the walk's skeleton into the same `.glb`. A family with neither a gait nor a motion is listed in `missingClips`.

### Declaration

```json
"model3d": {
  "motions": {
    "idle": {
      "loop": true,
      "durationS": 4,
      "keys": [
        { "at": 0, "pose": { "backArchDeg": 14, "headPitchDeg": 18 } },
        { "at": 0.5, "pose": { "backArchDeg": 17, "headYawDeg": 8, "joints": { "ear_l": { "x": -4 } } } }
      ]
    },
    "sniff": {
      "loop": false,
      "idle": "idle",
      "entryS": 0.5,
      "durationS": 2,
      "exitS": 0.6,
      "keys": [
        { "at": 0, "pose": { "headPitchDeg": 52, "body": { "pitchDeg": 6 } } },
        { "at": 1, "pose": { "headPitchDeg": 50, "body": { "pitchDeg": 5 } } }
      ]
    }
  }
}
```

- A family is a gait or a motion, not both.
- `loop`: `true` for a looping family, `false` for a one-shot.
- `keys`: poses at ascending `at`, a fraction of `durationS` from 0, eased (cosine) between keys. A looping motion wraps to its first key.
- `idle`, `entryS`, `exitS` (one-shots only): the clip blends from the named looping motion's first pose into the first key over `entryS`, holds the last key to the end of `durationS`, then blends back over `exitS`. Both default to 0. Without `idle`, it starts and ends on the neutral stance.
- Pose fields default to 0, from the neutral stance:
  - `body`: `raiseBodyLengths`, `forwardBodyLengths`, `sideBodyLengths` (toward the left), `pitchDeg` (positive lowers the front), `yawDeg` (positive turns left) and `rollDeg`.
  - `backArchDeg`; `headPitchDeg` and `headYawDeg` over the `neck` and `head` joints; `tailPitchDeg` and `tailYawDeg` over the `tail` joints.
  - `joints.<name>`: an extra `{ x, y, z }` rotation of a joint such as an ear. Leg joints cannot be named.
  - `feet.<name>`: `liftBodyLengths`, `forwardBodyLengths`, `sideBodyLengths` and `curlDeg`. An unlisted foot stays planted. A lifted foot's every planted span needs two keys or more.

### What a motion does

- The neutral stance is the fitted rest pose, lowered only as far as every leg needs to reach the ground.
- Clips are keyed at 30 fps, at least 24 keys, with legs solved as in the walk. `speedMps` is 0.
- QA runs at every key, as for the walk (`loop-` on loops only). A one-shot's `ends-<family>` holds its first and last poses within `loopTolerance` of its idle's first pose.
- `parameters.rig.motions.<family>` records `{ sha256, profile }`.

## Spend

`stage` reserves every call against the cap first, and refuses a run that does not fit (exit 3). Per request: the `reference-view` calls and one `clip-map` decision per `map` family. Per candidate: generation, facing, rigging, one call per `direct` or `map` clip, and identity. Routes, prices, the probed clip library and how Tripo calls settle are in [models.md](models.md#3d-routes-tripo-not-the-gateway).

`stage --dry-run` prints the forecast without a key, and in `plan.clips` each family's `forecastUsd`, `ifMissingUsd` and `delivery`: `direct`, `map`, or `cannot` (it will be missing, at no charge).

A missing family is charged only its `clip-map` decision (`provenance.parameters.missingClips[].decision`): its forecast `clips3d` calls are not made. The result's `unusableSpend` totals missing clips and rejected candidates.

## Hand-off

`pick` writes the `.glb` through the profile's `layout` and `manifest` templates, then runs its validator. The manifest has review pending. The digital source type is embedded in the glTF's JSON chunk (`KHR_xmp_json_ld`).

The provenance records models, routes, prompts, parameters, reference hashes, Tripo task IDs, costs, provider terms and the `outputGrant` combined over every call. `parameters.references[]` gives each reference's `view`, its `viewSource` (`declared`, `judged` or `cached`) and any reported `probability`.

A grant the target cannot accept is refused with exit 7 before any write ([target-profile.md](target-profile.md)). A free-plan grant such as CC BY 4.0 ships only when the profile lists it in `acceptedLicenses`; its credit line is then `{{provenance.outputGrant.attribution}}`.

An undefined manifest or layout value exits 2 `invalid_input`, named in `error.template`, unless marked optional (`"{{output.rig?}}"`), which a value inside a longer string cannot be.

### The profile at pick

`pick` and `pick --batch` compare the target's current profile (`--profile`, else `<target>/.assetgrove/profile.json`) with the run's snapshot:

- No difference, or no current profile: the snapshot is used.
- Only `license`, `manifest`, `layout`, `kinds.<kind>.layout`, `styleRecipe` or `validator` differ: the current profile is used, and provenance records `currentProfile: { path?, sha256, fields }`. The QA verdict stays the staged one.
- Anything else differs: exit 2 `plan_changed` before any write, naming each field. Stage again or restore them.

### Hand-off shape

```json
"model3d": {
  "handoff": {
    "clipFields": { "name": "name", "durationMs": "durationMs", "loop": "loop", "generated": "generated" },
    "sideImages": "embedded"
  }
}
```

- `clipFields`: manifest clip field → Assetgrove clip field, so a field can be renamed (`"speed": "speedMps"`). Unnamed fields, and named fields a clip lacks, are left out. Without it, every clip field goes.
- `sideImages`: `beside` (default) or `embedded`. `embedded` puts look-dev's groom maps, tints and eye mask inside the `.glb` and leaves `output.groom`, `output.textures` and `output.eyes` unset.
- `meshopt` and `ktx2`: see [Compression](#compression). `lods`: see [Packaging](#packaging).

A malformed field exits 2 before any spend; other `handoff` fields are the target's notes. `pick` measures each clip's `durationMs` and `output.bounds` on the handed-off file, unrounded.

### Compression

These settings do not apply to a direct pick from `stage-source`, which preserves the supplied model.

```json
"model3d": {
  "handoff": {
    "meshopt": true,
    "ktx2": { "mode": "uastc", "mipmaps": true, "maxRmse": 4 }
  }
}
```

- **`meshopt`** (default `false`): every handed-off `.glb`, level and tier files included, is written with `EXT_meshopt_compression`. It is lossless.
- **`ktx2`** (default off): `true` or `{ mode, mipmaps, maxRmse }`. `mode` is `uastc` (default) or `etc1s`; `mipmaps` defaults to `true`; `maxRmse` defaults to 4 for `uastc` and 12 for `etc1s` ([KTX2 textures](handoff.md#ktx2-textures)). Every PNG or JPEG a material uses becomes KTX2 under `KHR_texture_basisu`, colour slots sRGB and the rest linear. Another material texture type, such as WebP, refuses the hand-off (exit 2).

A texture over `maxRmse` against its source refuses the hand-off (exit 2). So does a compressed file that fails the Khronos validator or measures differently from the uncompressed one. The staged candidate stays uncompressed; changing a setting after staging exits `plan_changed` at pick. When a setting is on, `output.compression` is `{ meshopt, ktx2?: { mode, mipmaps, encoder, textures: [{ image, colorSpace, rmse, maxRmse }] } }`. The same input and settings give the same bytes.

`lod`, `rig` and `look-dev` decode a meshopt `.glb`, but not KTX2: `look-dev` refuses KTX2 textures (exit 2), and a `lod` tier that resizes them fails. three.js: [threejs.md](threejs.md).

## Detail levels and tiers

`assetgrove lod` makes detail levels and quality tiers from a staged `stage`, `rig` or `look-dev` candidate, or from a handed-off model with its side maps. It stages a one-candidate run for `pick`, calls no model, spends nothing, and exits 5 when the chain fails QA.

```sh
assetgrove lod --run .assetgrove/runs/<run> --candidate c1
assetgrove lod --model fern.glb --provenance fern.glb.provenance.json --spec fern-3d.json --profile profile.json
```

`--profile` on a `--run` replaces the run's profile. Without it, a rig template is read from the run's `profileDir`.

### Declaration

```json
"model3d": {
  "lods": [
    { "level": 0, "triangleRatio": 1, "minScreenHeight": 0.15 },
    { "level": 1, "triangleRatio": 0.33, "minScreenHeight": 0.05 },
    { "level": 2, "triangleRatio": 0.1, "minScreenHeight": 0 }
  ],
  "tiers": {
    "desktop": { "character": { "triangles": 60000, "textureMaxPx": 2048 } },
    "phone": { "character": { "triangles": 20000, "textureMaxPx": 1024, "fur": false } }
  },
  "lodQa": { "silhouette": 0.06 },
  "handoff": { "lods": "files" }
}
```

- `lods`: level 0 is the full model at `triangleRatio` 1; ratios fall down the chain. `minScreenHeight`, the screen-height fraction down to which a level shows, must not increase.
- `tiers.<name>`: `triangles`, `textureMaxPx` and optionally `materials`, `bones` and `lods`, directly or under a class chosen by the spec's `tierClass`. `fur: false` marks a tier that draws no fur.
- `lodQa.silhouette` (default 0.06): the largest share of the full model's silhouette a level may cover differently.

### What it does

1. **Levels.** meshoptimizer's attribute-aware simplifier drops triangles per primitive, keeping UV seams. Kept vertices, skeleton, clips, materials and textures are unchanged. A small primitive such as an eye keeps at least 16 triangles.
2. **QA per level.** A failing level is dropped from the chain, recorded in shadow, and none of its files is written.
   - `lod-<n>-triangles`: within its ratio.
   - `lod-<n>-rig`: same skins, joints, materials and clips; kept vertices unchanged.
   - `lod-<n>-clips`: every clip, same length.
   - `lod-<n>-silhouette`: within `lodQa.silhouette` in every turntable view and clip frame.
3. **Tiers.** Each tier takes the passing levels within its `triangles`, at most `lods` of them. Larger images are scaled down and written as PNG; a tier without fur drops look-dev's side maps. `tier-<name>` filters the candidate (exit 5) when no level fits. A tier the main file serves gets no files.
4. **File checks.** The main file gets every 3D candidate check; every other `.glb` must pass the Khronos validator.
5. **Renders** in `<run>/c1-lod/`: `lod<n>-<view>.png`, `lods-<view>.png`, `lods-clips.png` and `tier-<name>.png`.
6. **Provenance.** An `lod-chain` step and `parameters.lod`: source, method, packaging, tolerance, each level's triangles and verdict, and the tiers.

### Packaging

- `embedded` (default): one `.glb` per tier, its levels under `MSFT_lod`, with `extras.MSFT_screencoverage`. A tier's file is `<assetId>.<tier>.glb`, field `output.tiers.<tier>.model`.
- `files`: one `.glb` per level, `<assetId>.lod<n>.glb` (field `output.levels.lod<n>`) and `<assetId>.<tier>.lod<n>.glb` (field `output.tiers.<tier>.levels.lod<n>`). Declare it when the validator sums triangles over every mesh in a file.
- A tier model field holds `{ path, sha256, levels, triangles, lods, textureMaxPx }`. A level field holds `{ path, sha256, level, triangles, triangleRatio, minScreenHeight }`, plus `textureMaxPx` on a tier's level.
- A tier's side maps go beside it as `<assetId>.<tier>.<rest of the name>`, for example `fern.phone.groom.winter.length.png`, with fields `output.tiers.<tier>.<field>`.
- `output.chain` gives `{ packaging, levels, tiers }`. `output.lods` stays the count in the main file. A manifest reads them as any field, for example `"levels": "{{output.levels?}}"`.

## Providers

3D calls go through the provider contract in `src/gateway/provider.ts` (`generateModel`, `rigModel`, `animateModel`).

Tests use a scripted provider (`test/fixtures/model3d-script.ts`); With `TRIPO_API_KEY`, `pnpm test:real` reads the balance. To opt into the paid biped check, set that key and leave `VERCEL_AI_GATEWAY_API_KEY` unset so the gateway tests leave room in the shared budget. Generation, rig, idle and walk share a $1 cap.
