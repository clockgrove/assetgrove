# Real-time 3D characters

Real-time 3D characters are made with the same `stage` and `pick` commands as other kinds. `stage` takes a `character-3d` spec and the bible's approved references of the character. It generates rigged, animated binary glTF (`.glb`) candidates within the cost cap and QA-filters them, then writes turntable renders for the person. `pick` writes the candidate the person chooses into a target whose profile declares `model3d`. Assetgrove never picks.

Static props are made the same way and are in [props-3d.md](props-3d.md).

```sh
assetgrove stage --spec fern-3d.json --bible .assetgrove/art-direction/BIBLE.md --profile profile.json --dry-run
assetgrove stage --spec fern-3d.json --bible .assetgrove/art-direction/BIBLE.md --profile profile.json   # TRIPO_API_KEY
assetgrove pick --run .assetgrove/runs/<run> --candidate c2 --target ../my-game
```

## Contract

Targets read the field names below. Fields may be added, but not renamed.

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

- `gait` (`quadruped` or `biped`) chooses the rig.
- `clips` lists the animation families to retarget, named as they will be in the model.
- `fields` reaches the templates as `spec.fields.*`.
- `heightM` (optional) scales the model to that standing height in metres. Without it, the provider's units are kept as metres. It is also the size the `bounds` check holds the model to ([Core's model checks](#cores-model-checks)).
- `tier` (optional) names a tier of the profile's `model3d.tiers` whose budgets the model is checked against, and `tierClass` (`character` or `prop`) the class a tier that declares its budgets per class is read under ([Detail levels and tiers](#detail-levels-and-tiers)). Without `tier`, the spec reads `model3d.budgets` under its class: its `tierClass`, else `character` (`prop` for a `prop-3d` spec). With `tier`, the tier replaces the keys it declares. (A class-nested tier still needs `tierClass` on a `character-3d` spec.) A tier or class the profile does not declare is refused before any spend (exit 2).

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

`budgets` may also nest by class, as a tier does: `"budgets": { "character": { "triangles": 60000, "textureMaxPx": 2048, "materials": 4, "bones": 80, "lods": 1 }, "prop": { "triangles": 30000, ... } }`. It is nested when no budget key sits at the top, and each class holds every budget key. Nested budgets without the spec's class are refused before any spend (exit 2 `invalid_input`, naming the class and the classes present).

- `forward` is `+z` (default), `-z`, `+x` or `-x`.
- `turntable.sizePx` defaults to 512.
- `loopTolerance` (optional) defaults to 2° and 1% of the model's height.
- `boundsTolerance` (optional) is how far the model's height may differ from the spec's `heightM`, as a fraction of it: 0.01 by default, above 0 and below 1.
- A profile without `model3d` is refused before any spend (exit 2).

**Template outputs**

| Field                                                                                        | Value                                     |
| -------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `output.path`, `output.sha256`                                                               | set at hand-off                           |
| `output.mediaType`                                                                           | `model/gltf-binary`                       |
| `output.extension`                                                                           | `glb`                                     |
| `output.triangles`, `output.textureMaxPx`, `output.materials`, `output.bones`, `output.lods` | measured                                  |
| `output.clips`                                                                               | one `{ name, durationMs, loop }` per clip |
| `output.bounds`                                                                              | `{ min, max }` in metres                  |

The `.glb` carries the same facts a target compares with the manifest: each animation's `extras.loop` (glTF has no playback-loop flag), and, for template rigs, each clip's `extras.generated` and the asset's `extras.rig`.

Also available:

- `output.gait`;
- `output.missingClips`, as `{ family, why }`: families the library has no close clip for (no exact key, and no clip the `clip-map` decision chose), which do not fail the candidate;
- `output.mappedClips`, as `{ family, key, clip, probability, model }`, when present: families mapped to a library clip by the `clip-map` decision;
- `output.unmatchedClips`, as `{ family, why }`, when present: library clips whose animation could not be tied to the request (the provider did not say which animation is the clip, or the clip's animation animates a node the first clip's model does not have), each of which fails its `clip-<family>` check;
- `output.identity`, the identity score.

## What a candidate is

1. **Generate** (`model3d` route). The bible references whose `subject` is the character, and that are not the perspective sample, are the approved turnaround. One function answers which view each of them shows, and `look-dev` uses the same one. It never reads the reference's `role` text:
   - A `view` declared on the reference (`front`, `left`, `right`, `back`, `three-quarter`, `sheet` or `detail`; see [target-profile.md](target-profile.md)) wins.
   - Otherwise one `reference-view` call (decisions role, `perplexity/pplx-decider-v1.2`, $0.001 estimate) is shown the image and its role and chooses among those views. Its answer is in that call's provenance record: `decision.question: "choice"` and the chosen view as `label`, always; `value` and `raw` (the chosen view's probability) and `probabilities` (one per view) only when the model reports one. No reported probability is recorded as absent, not as certainty.
   - The answer is cached by the image's sha256 in `<stateDir>/reference-views/<sha256>.json`, and in memory for a run, so a later request makes no call for it.

   To make these references from photos of the subject, run [`turnaround`](turnaround.md) and `pick` a candidate: it writes the views as the bible's anchors, with `front` among them.

   The view calls are part of the request's forecast, once per request and not per candidate (`perRequest` in `stage`'s plan). The forecast counts every reference with no declared view, whether or not the cache holds it.

   A request whose references show no `front` view is refused (exit 2) after the view calls and before the first expensive call. A `sheet` does not count as a front view. The error names each reference and what it was judged, or declared, to show.

   Generation sends the references front first, each with its view. `left` and `right` stay distinct. With a front view and at least one of left, back or right, Tripo builds from all of them (`multiview_to_model`); otherwise it builds from the front reference.

   The profile's triangle budget (`model3d.budgets`, under the spec's class when nested; a `tier` changes only what QA checks) goes with the call (`maxTriangles`, Tripo's `face_limit`), because Tripo otherwise returns about 400K triangles.

   **Facing.** The route's `forward` is a setting, not an answer: a provider can return a model facing another way. So each candidate's raw model is rendered by the local renderer at yaw 0°, 90°, 180° and 270° (free; yaw 0° sees a `+z`-facing model from its front, 90° a `+x`-facing one, 180° `-z`, 270° `-x`), and one `model3d-facing` call (decisions role, `perplexity/pplx-decider-v1.2`, $0.001 estimate, one per candidate) is shown the four renders and chooses which one shows the model's front, or `unclear`. The answer is the model's facing, recorded in the call's provenance (`decision.question: "choice"`, the chosen yaw as `label`, its probability when the model reports one) and in the candidate's `parameters.facing`. The `facing` check passes only when the answer is the route's `forward` (`+z` when unset). When the answer is another axis, or `unclear`, the candidate gets a failing `facing` reason instead of a rig: no rig or clip call is made, no shared rig is fitted, and the candidate keeps the provider's unrigged model with the four renders (`facing-yaw-<deg>.png`) so a person sees why. A model fitted facing the wrong way would put the head joints at the tail; a quadruped is roughly symmetric front to back, so contact, joint-limit and skinning QA could pass while the walk runs backwards.

2. **Rig** (`rig3d` route): the provider's auto-rig for the gait. The route's `rigTypes` maps a gait to the provider's rig type.
3. **Clips** (`clips3d` route): the provider's library clips, retargeted onto the rig. The route's `library` maps gait → family → `{ clip, loop }`. A family that is exactly a library key for the gait is planned with no call. Any other family, when the gait has library clips, is put to one `clip-map` decision ($0.001): given the family name, the gait and the gait's library clips (and whether each loops), which of them is the requested animation, or none? A clip chosen with a reported probability of at least 0.5 is retargeted and delivered under the requested family's name, with the library entry's loop flag, and recorded in `mappedClips` and the candidate's parameters. The decision is made after the facing check passes, only on this provider-rig path, and once per family for the run: its candidates share the answer. A family answered `none`, or with a probability under 0.5 or none reported, is reported as missing for the candidate, its `why` naming the answer. It is never faked, and the candidate is not refused for it. Assetgrove makes one `clips3d` call per library clip, so each result is tied to the clip it was asked for. The clip's animation is the one the adapter names in the result's `animations` mapping (library clip → animation index in the returned `.glb`). The Tripo adapter names it when exactly one animation of a one-clip result moves: a bind or T-pose take Tripo adds holds every channel still, so it is never the clip, whatever the takes are called. An adapter that cannot say leaves the mapping out, and then the result's only animation is the clip's. Animation names are never read. A family is unmatched when its result holds several animations and no mapping says which is the clip, when the mapping points past the returned animations, or when the animation targets a node the first clip's model lacks. An unmatched family is listed in `unmatchedClips` and fails its `clip-<family>` check. The first tied animation's model is the base, and each later tied animation is copied onto it with its keyframes, mapping each animated node to the base node of the same name (or, when names are missing or ambiguous and both models have as many nodes, the same index). The animations stay in the order of the spec's families, and each is renamed after its family. For a looping family, the last key of every channel is set to its first, which closes the loop.
4. **Normalise.** The scene gets a single root node that:
   - turns the model from the route's `forward` (the provider's facing, `+z` by default; Tripo's is set to `+x`), which the facing decision confirmed, to the profile's `forward`;
   - scales it to `heightM`;
   - stands it on y = 0 and centres it on x and z.
5. **QA**, recorded per candidate. All before the pick:
   - `gltf-validator`: the Khronos glTF validator (the `gltf-validator` package) reports no errors. Warnings are listed but do not fail.
   - `mesh-hierarchy`: a single scene root with triangle geometry.
   - Core's model checks: `glb-container`, `budget-<name>`, `bounds` and, for a template rig, `rig-template` ([below](#cores-model-checks)).
   - `skeleton`: a skin with joints.
   - `clip-<family>`: the clip exists, lasts more than zero and animates joints of the skin. A missing family passes with the reason `missing, not faked`.
   - `loop-<family>`: for a looping family, the last pose returns to the first within the loop tolerance.
   - `turntable`: renders written from a fixed camera and light. The camera is 15° above the horizon and framed on the rest-pose bounds. The light is one directional light plus ambient. The renders are front, three-quarter, side and back, relative to the model's facing, plus 4 three-quarter frames of each clip. They go in `<run>/c<n>-character-3d/` for every candidate, including filtered ones.
   - `identity-lock`: the identity call scores the front and three-quarter renders, side by side, against the character's approved references. It always runs in shadow mode: the score is recorded and never filters. A profile's `enforce` runs in shadow too, and the reason says why: no identity question separates lit renders of the right character from their drift. The record comes from the bible:
     - the subject's references;
     - its description as signature features;
     - the palette;
     - versioned with the bible.

A candidate that fails a filtering check is not staged. It is listed in the run's `rejections` with its reasons, its cost and its renders. A candidate whose model was generated keeps it, as a staged candidate does: its model is written as `c<n>.glb` in the run folder, and its rejection also holds `id`, `file`, `mediaType`, `extension`, `sha256` and its `provenance` record. `pick` never takes it, but `rig` can re-rig it for free when it failed only rig or clip checks ([below](#shared-rig-and-generated-gait)). A candidate that failed before its model was generated is listed in the run's `errors` and has no model.

## Core's model checks

Core checks every `.glb` it writes as a candidate against the target profile and the spec: `stage` (both the provider's rig and a template rig), `rig`, `lod` (the main file) and `look-dev`. The checks run on the file as written, with its side images, before the candidate is staged, so before any target validator: `pick` takes only a candidate that passed, and the profile's validator still runs at `pick`, after them, under the same approval as before. A candidate that passes every check, for a target with no validator, passes QA.

The checks read the model through glTF-Transform (`@gltf-transform/core`) and measure it as the rest of QA and the detail levels do. They make no model call, and the same bytes give the same reasons. Each check is its own exact reason, and a failing one names the field, the measured value and the limit:

- `glb-container`: the file is a binary glTF 2.0. The header's magic and length, the JSON and binary chunks and `asset.version` are read. A file that fails gets only this reason. The Khronos validator's verdict stays its own reason, `gltf-validator`.
- `budget-<name>`, one per budget: `triangles`, `textureMaxPx`, `materials`, `bones` and `lods` are each within the budget, for example `triangles 52000 over the budget of 40000`. The budget is the profile's `model3d.budgets` (under the spec's class when nested), or, when the spec names a `tier`, that tier's limits for each key it declares, read under the spec's `tierClass` when the tier declares them per class. The reason then names both: `triangles 52000 over the budget of 20000 (tier phone, class character)`. Nested budgets with no tier name the class alone: `triangles 31000 over the budget of 30000 (class prop)`. `stage --dry-run` reports the budget in `plan.budget` (`limits`, and `tier`/`tierClass` when they apply) and a `budget:` line.
  - Triangles are counted over the scene's mesh nodes.
  - Texture size is the largest edge of any image, embedded or given beside the model. An image whose size cannot be read fails the budget, naming the image.
  - Materials are the file's materials.
  - Bones are the unique joints over all skins.
  - LODs are 1 plus the `MSFT_lod` levels.
- `bounds`, when the spec gives `heightM`: the rest-pose bounds' height is within `model3d.boundsTolerance` of it, for example `height 0.52 m is 0.02 m from heightM 0.5 m, over the tolerance of 0.005 m (1%)`.
- `rig-template`, when the profile declares a rig template (`model3d.rig`): every skin's bones are the template's joints, by name and in the template's order. A failure names the missing bones, the bones the template lacks, or the first bone out of order. The template is read from the profile's directory, which each run records (`profileDir` in `run.json`): `lod --run` without `--profile` reads it from there, and refuses a run that does not record it.
- `clip-<family>`, for each family the spec's `clips` declares: a clip of that name is in the model and lasts more than 0 ms. A family the candidate reports missing (`missingClips`) passes with `missing, not faked`. `stage` and `rig` check each clip with their stricter `clip-<family>` above (it must also animate the skin and sample), which stands in for this one.

What is left to a target's own validator is what its game owns: its manifest's shape and fields, its licences and credit lines, its paths and naming, the review status it expects, and any rule of its engine or its game beyond the profile, such as how it imports the model. It need not check the container, the budgets, the bounds or the rig again, nor that each clip core found is present with a duration above 0. A family the candidate reports missing (`missingClips`) passes core's `clip-<family>` with `missing, not faked`, so a target whose game needs every clip of the spec checks for it in its own validator.

## Shared rig and generated gait

A target can declare one skeleton template for a kind of character and a gait profile per locomotion clip, and motions for its other clips ([below](#motions-besides-walking)). For such a target, Assetgrove does not use the provider's auto-rig and clip library. It fits the template to each character and generates the clips itself, so every character of the kind shares one rig and one motion style. `stage` then makes only the generation and identity calls: the `rig3d` and `clips3d` calls are neither forecast nor made. `assetgrove rig` does the same for a model that already exists, such as an earlier pick:

```sh
assetgrove rig --model c3.glb --provenance c3/provenance.json --spec fern-3d.json --profile profile.json
assetgrove pick --run .assetgrove/runs/<run> --candidate c1 --target ../my-game
```

The provenance must be the model's own record: for a handed-off model, the provenance file hand-off wrote beside it; for a staged candidate given by its file in the run folder, its `provenance` in that folder's `run.json`, or the candidate's `provenance` in the `stage --json` document (its masked shared text is matched against `run.json`, whose copy is used); for a model made outside Assetgrove, a record with no calls. Any other file exits 2 `provenance_mismatch` naming both files ([decisions](decisions.md#provenance-is-bound-to-its-media)). `lod` and `look-dev` check a given model's provenance the same way.

`rig` also takes a candidate that `stage` rejected, the same way: its model by its file in the run folder (`c<n>.glb`) and its record from its rejection in that folder's `run.json` (or the rejection in the `stage --json` document). Its mesh was paid for, and another rig template may make it pass. It is taken only when every check that filtered it is a rig or clip check: `rig-template`, `skeleton`, `budget-bones`, `clip-*`, `loop-*`, `ends-*`, `contact-*`, `joint-limits-*`, `skinning-*`, `compare-*` or `reference-*`. One whose mesh failed a check a new rig cannot change (`facing`, `budget-triangles` or any other) exits 2 naming those checks, and so does a candidate that failed before its model was generated, naming its error. `lod` and `look-dev` take staged candidates only: given a rejected candidate's record, they exit 2 `provenance_mismatch`.

```sh
jq '.rejections[] | select(.id == "c2") | .provenance' .assetgrove/runs/<run>/run.json > c2-provenance.json
assetgrove rig --model .assetgrove/runs/<run>/c2.glb --provenance c2-provenance.json --spec fern-3d.json --profile profile.json
```

`rig` stages a one-candidate run, `c1`, with the same renders, reasons and provenance as a `stage` candidate. It calls no model and spends nothing. It exits 5 when the re-rigged model fails QA, and the renders are still written. Two draft templates and walks for four-legged characters are in [examples/rig/](examples/rig/): [a plantigrade one](examples/rig/quadruped-template.json) for a short-legged animal that stands on its whole foot, and [a digitigrade one](examples/rig/quadruped-digitigrade-template.json) for a long-legged animal that stands on its toes. Its [README](examples/rig/README.md) says which fits which animal.

### Contract

Targets read the field names below. Names may be added, but none may be renamed.

**Profile**

```json
"model3d": {
  "rig": { "template": "rig/quadruped-template.json", "kind": "quadruped" },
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

- `rig.template` is a path relative to the profile file. `rig.kind` names the kind of character it serves.
- `rig.qa` (optional) sets the QA tolerances, in body lengths:
  - `contactBodyLengths`, default 0.01;
  - `slideBodyLengths`, default 0.01;
  - `heelBodyLengths`, default 0.02;

  and `minGirthRatio`, default 0.7.

- `gaits.<family>` is the gait profile of one clip family. A spec family with neither a gait profile nor a motion ([below](#motions-besides-walking)) is reported in `missingClips`, never faked.
  - `footfall`: every template foot, in the order the feet touch down. Foot _i_ touches down at phase _i_ ÷ count.
  - `dutyFactor`: the fraction of the cycle each foot is on the ground.
  - `strideBodyLengths`: the distance travelled per cycle, in body lengths. `stepHeightBodyLengths` is the peak swing lift. The cycle lasts stride ÷ speed.
  - `backArchDeg`: positive hunches the back. It is spread over the `spine` joints, and the root tilts against it.
  - `hipHeightRatio`: hip height over shoulder height (the hind legs' upper joints over the fore legs'), so above 1 carries the rump high. The body stands as tall as its legs reach at the ends of the stance with the feet planted. That is why a model whose rest pose has raised heels is lowered until its heels can go down.
  - `headPitchDeg` and `tailPitchDeg`: positive lowers the head or tail. Tail pitch is measured from level.
  - `tailSwayDeg`: the tail's yaw amplitude, in step with the hips.
  - `speedBodyLengthsPerSecond`: the walking speed.
  - Optional:
    - `swingCurlDeg: { fore, hind }`: the paw's downward curl at mid-swing, default 0;
    - `hipSwayDeg`: default a third of `tailSwayDeg`;
    - `reference`: a directory of gait reference frames (PNG or JPEG, in name order), relative to the profile;
    - `loop`: default true.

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

- `rest` is the joint's position as fractions of **body length**, the model's front-to-back extent at rest, tail included. It is in the character's facing frame: +z forward, +y up, +x the character's left. The origin is at the ground, at the bounds' centre on z and on the body's midline on x: the median x of the torso (the middle 40% of the body length, above a third of the model's height), so a tail curled to one side or a splayed leg does not pull it off the body.
- `limits` and `stanceLimits` are degrees of the joint's local rotation from rest, read as X-Y-Z Euler angles. x is flex and extend; a positive x pitches a forward-pointing bone down. An axis without a range is free. `limits` holds in every phase. `stanceLimits` holds for a foot's ankle or wrist while that foot bears weight.
- `role` is `pelvis`, `spine`, `neck`, `head` or `tail`. It tells the gait where the arch, head carriage and tail go.
- `feet[].joints` is the leg chain: upper (hip or shoulder), lower (knee or elbow), ankle (or wrist), toe. `plantigrade: true` stands the foot flat, from ankle to toe, in stance. `name` names the foot and `pair` is `fore` or `hind`.

**Template outputs**, added to those above:

- `output.rig`: `{ template, sha256 }`, the template path as declared and the hash of its bytes;
- `output.clips[]`: each clip also has `generated: true` and `speedMps`, the ground speed at which its in-place cycle keeps the stance feet planted. A runtime moves the character at this speed. A target whose manifest has no place for it leaves it out with `model3d.handoff.clipFields` (see Hand-off shape).

### What the rig does

1. **Fit.** The model is normalised as above and baked at its rest pose. Its own skins, joints and clips are dropped; its materials and textures are kept. The template's rest positions are scaled by body length, from the origin above (the torso's median x, the mean of the two middle values when their count is even, so a symmetric mesh is fitted the same on both sides). Each foot first goes to its ground contact on the mesh: the centroid of the ground-contact vertices (within 0.03 body lengths of the lowest) nearest that foot's template contact, searched within 0.3 body lengths. The template contact is the point between ankle and toe for a plantigrade foot, and the toe for a digitigrade one. The ankle and toe move by the whole offset and the knee or elbow by half; the hip or shoulder stays put. Across the foot (x) the offset is applied in full; along it (z), only beyond 0.02 body lengths. A posed scan with a splayed foot is fitted to where the foot actually is. A plantigrade foot whose heel rests raised (its underside's heel end more than 0.02 body lengths above its toe end, sampled on the mesh's surface across the footprint) touches the ground only at its toe, so it is placed by its underside instead: along the foot by the underside's middle, and its ankle and toe stand as far above the underside as the template has them above the ground, so the ankle sits in the mesh's heel. Each joint then moves to the centre of the mesh around it, at most 0.04 body lengths, and only across its bones, so a joint at a corner such as an ankle re-centres sideways. A symmetric template fit to a symmetric mesh is placed, and rests, as mirror images on its two sides.
2. **Skin.** Smooth weights:
   - inverse distance (to the 4th power) to each bone; a plantigrade foot's bone starts 0.35 of its length behind the ankle, so the heel moves with the foot rather than the shin;
   - four rounds of averaging across the mesh, with vertices welded by position;
   - the four largest weights, normalised.

   Every character of the kind gets the template's joint names, in the template's order.

3. **Generate.** Each clip is deterministic and in place, keyed at 30 frames per second, and its last key is its first. The body carries the profile's arch, head, tail, hip sway and a small bob. Each leg is solved by two-bone inverse kinematics, bending in its rest-pose plane:
   - The body stands as high as the shortest leg of each pair reaches at the ends of its stance, so every foot can reach the ground.
   - In stance, the foot is planted on the ground line. Its sole (the lowest of the vertices the ankle and toe carry, and for a plantigrade foot also the lowest along its whole length, heel to toe) touches y = 0, and it moves back at exactly the clip's speed. A plantigrade foot is flat: its underside, heel end to toe end, is turned level.
   - The sole is placed as skinned, not as a rigid foot: each frame, each ankle target is corrected until the skinned sole meets the ground line (or the swing's height), and a plantigrade stance foot is turned until its skinned heel end is level with its toe end. So a heel that the shin carries in part does not lift, and a toe does not sink, as the leg swings back.
   - In the swing, the foot lifts and swings forward, and the paw curls down by `swingCurlDeg`.
4. **QA**, recorded per clip, on the written file's deformed mesh at 24 frames per cycle (more when a low duty factor would leave a foot fewer than four stance frames):
   - `contact-<clip>`: in stance, each foot's sole is within `contactBodyLengths` of the ground (neither floating nor sinking). It slides no more than `slideBodyLengths` in the ground frame that moves at the clip's speed. A plantigrade heel sits no more than `heelBodyLengths` above its toe, measured on the deformed sole: the lowest vertex of its heel end (the rear third of the sole) above the lowest of its toe end (the front third). The reason also gives the heel's height above the toe at rest. A foot with fewer than two stance frames to measure fails.
   - `joint-limits-<clip>`: no joint leaves its `limits`. A weight-bearing ankle or wrist stays within its `stanceLimits` while its foot is down. In the swing only `limits` apply, so a front wrist may curl the paw down. Each failing joint is reported at its worst frame.
   - `skinning-<clip>`: at each knee or elbow and ankle or wrist, the skin's mean distance from the joint's two bones stays at least `minGirthRatio` of its rest value. A lower value means volume is collapsing at the bend.
   - `clip-<clip>` and `loop-<clip>`, as for library clips.
   - `turntable`, as above, plus `<clip>-side.png`, 8 side-view frames of each clip. When the gait has `reference` frames, `<clip>-vs-reference.png` shows those frames under the clip's. A declared `reference` that cannot be read, or holds no frame that decodes, fails `reference-<clip>` with the reason.
   - `compare-<clip>`, when the source model carries its own clip of the family (a provider's library walk): both clips measured the same way on the deformed sole, on the frames each foot is down. It gives the spread of the feet's ground lines and each plantigrade foot's heel above its toe, mean and worst. It is recorded beside QA (`shadow`) and never filters.

   A failing check filters the candidate, and its renders are kept.

5. **Hand-off** is `pick`, as for every candidate. The provenance parameters record `rig`:
   - the kind;
   - the template path and SHA-256;
   - each gait profile and its SHA-256;
   - the source model's SHA-256;
   - the QA tolerances;
   - the fit.

   They also record `targetProfileSha256`. A `rig` run keeps the source's provenance, with its calls, cost and output grant, and adds `parameters.rerig` (`sourceModel`, the source file's name only, and `sourceModelSha256`) and a `rig-generated-gait` step. That step's input is the source model's hash and its output is the re-rigged model's hash.

## Motions besides walking

A target with a shared rig can also declare, next to its gait profiles, the clips a character needs besides walking: looping families such as an idle, and one-shots such as gestures and interactions. `rig` and `stage` generate each declared family on the same fitted skeleton as the walk. The clips go in the same `.glb`, with the same `extras` (`loop`, `generated`) and the same provenance. A spec family with neither a gait profile nor a motion is reported in `missingClips` and never faked. Its reason is `the target declares no gait profile or motion for "<family>"`.

### Declaration

The field names below are part of the contract.

```json
"model3d": {
  "motions": {
    "idle": {
      "loop": true,
      "durationS": 4,
      "keys": [
        { "at": 0, "pose": { "backArchDeg": 14, "headPitchDeg": 18, "tailPitchDeg": 14 } },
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
        { "at": 0.5, "pose": { "headPitchDeg": 56, "headYawDeg": 12, "body": { "pitchDeg": 6 } } },
        { "at": 1, "pose": { "headPitchDeg": 50, "body": { "pitchDeg": 5 } } }
      ]
    }
  }
}
```

- `motions.<family>` is one clip family. A family may be a gait or a motion, not both.
  - `loop`: `true` for a looping family (an idle), `false` for a one-shot (a gesture or an interaction).
  - `durationS`: the seconds the keys span.
  - `keys`: key poses in ascending order. `at` is a fraction of `durationS`, and the first key is at 0. The pose is eased (cosine) from one key to the next. A looping motion wraps from its last key back to its first.
  - `idle`, one-shots only: a looping motion. The one-shot starts on the idle's first pose and blends into its first key over `entryS` seconds. Its last key's pose holds until `durationS` ends; then it blends back to the idle's first pose over `exitS` seconds. Both default to 0. The clip lasts `entryS + durationS + exitS`. Without `idle`, a one-shot starts and ends on the neutral stance (the pose with every field 0).
- A pose's fields are all optional and default to 0. They are measured from the neutral stance:
  - `body`: the root's offset and turn.
    - `raiseBodyLengths`, `forwardBodyLengths` and `sideBodyLengths` (toward the character's left).
    - `pitchDeg` (positive lowers the front), `yawDeg` (positive turns left) and `rollDeg`.
  - `backArchDeg`: spread over the `spine` joints, as in a gait profile. The root tilts against it, so the arch hunches the back without dipping the shoulders.
  - `headPitchDeg` and `headYawDeg`: spread over the `neck` and `head` joints. Positive pitch lowers the head.
  - `tailPitchDeg` and `tailYawDeg`: spread over the `tail` joints. Pitch is measured from level and positive lowers the tail.
  - `joints.<name>`: `{ x, y, z }`, an extra local rotation of a template joint, as X-Y-Z Euler degrees, after the roles' rotation. An ear or a jaw is posed this way. A leg's upper, lower and ankle joints are posed by its foot and cannot be named here.
  - `feet.<name>`: where a template foot goes, from where it stands at rest.
    - `liftBodyLengths`: the sole's height above the ground. At 0 the foot is planted.
    - `forwardBodyLengths` and `sideBodyLengths`.
    - `curlDeg`: the foot's downward curl.

    A foot that is not listed stays planted where it stands.

The declaration names joints, feet and roles of the target's own template. Assetgrove's code names no family, species or body part.

### What a motion does

1. **Stance.** The neutral stance is the fitted rest pose, lowered only as far as every leg needs to reach the ground with its foot flat (plantigrade). It is never raised.
2. **Generate.** Each clip is deterministic, keyed at 30 frames per second (at least 24 keys). Each frame poses the body, back, head, tail and named joints from the eased keys. Then each leg is solved as in the walk: the same two-bone inverse kinematics, the same skinned-sole correction, and the same flat plantigrade stance. A planted foot stays where it stands on the ground line while the body moves over it. A lifted foot goes where its pose puts it. A looping clip's last key is its first. The clip's `speedMps` is 0: it stays put.
3. **QA**, on the written file's deformed mesh at every key, held to the walk's bar:
   - `contact-<family>`: on every span a foot is down, its sole stays on the ground line within `contactBodyLengths` and slides no more than `slideBodyLengths`, and a plantigrade heel stays down within `heelBodyLengths`. A foot that is never down is not measured. A span with fewer than two frames to measure fails.
   - `joint-limits-<family>`: as for the walk. A weight-bearing ankle or wrist is held to its `stanceLimits` while its foot is down.
   - `skinning-<family>`: as for the walk.
   - `clip-<family>`, and `loop-<family>` for a looping family: as for every clip.
   - `ends-<family>`, for a one-shot: its first and last poses are within the profile's `loopTolerance` of its idle's first pose. That is every joint's rotation, and the root's translation as a fraction of the model's height.
   - `compare-<family>`: when the source carries its own clip of the family, as for the walk (shadow).

   A failing check filters the candidate, with its reason, and its renders are kept.

4. **Preview.** Every generated clip, the walk included, gets `<family>-preview.webp`: an animated, looping, lossless WebP from the turntable's three-quarter camera and light, at 10 frames per second and half the turntable's size. It sits beside the turntable renders and `<family>-side.png`. A one-shot starts and ends on its idle's pose, so it loops too.
5. **Provenance.** `parameters.rig.motions.<family>` records `{ sha256, profile }` for each generated motion. The `rig-generated-gait` step's parameters add `motionSha256`. `output.clips[]` has `generated: true` and `speedMps: 0` for each motion.

### Re-rigging a look-dev'd model

A model that has been through look-dev carries its groom maps, tint and eye mask as external images beside the `.glb`. `rig` reads each image whose `uri` is a relative path inside the model's directory. It gives them to the validator and measures them against the texture budget. It also keeps the source's `asset.extras` (look-dev's groom record), and replaces only `rig`. The sidecar files are not staged again: they are already beside the model in the target.

## Look-dev

`assetgrove look-dev` gives a picked, rigged character a base colour in the target's character look, fur groom maps per season and eyes that catch light, and stages it for `pick`: see [look-dev.md](look-dev.md).

## Spend

`stage` reserves every call against the cap before the first one: the reference-view calls and one `clip-map` decision per requested family that is not exactly a library clip (once per request, forecast as an upper bound, $0.001 each), then generation, the facing decision, rigging, clips and identity, for every candidate. A run that does not fit is refused (exit 3). `--dry-run` prints the forecast without a key. The default routes reserve $0.802 per candidate (the `model3d-facing` call is $0.001 of it) plus $0.20 for each library clip the spec asks for, since each clip is its own call (a family that is not exactly a library key is reserved a clip call too, in case the `clip-map` decision maps it). A spec with one clip reserves $1.002 per candidate, so 4 candidates reserve $4.008 against the $5 cap; a spec with three clips reserves $1.402 per candidate, so 4 candidates reserve $5.608 and need a higher cap. Each call settles at the cost Tripo reports (its credits × the provider entry's `usdPerCredit`) or, with no rate set, at its estimate. Every candidate's provenance carries its own `costUsd`.

## Hand-off

`pick` writes the `.glb` through the profile's `layout` and `manifest` templates, then runs its validator, as for other kinds:

- the manifest has review pending;
- the digital source type is embedded in the glTF's JSON chunk (`KHR_xmp_json_ld`).

The provenance records:

- models and routes;
- prompts and parameters, including the views, the rig type, the library clips, missing families and the channels closed for loops;
- reference hashes, request IDs (Tripo task IDs) and costs;
- `parameters.references[]`, one entry per reference with its `view`, its `viewSource` (`declared`, `judged` or `cached`) and, when judged and the model reported one, its `probability`;
- provider terms;
- the `outputGrant` combined over every call.

A grant the target cannot accept is refused with exit 7 before anything is written (see [target-profile.md](target-profile.md)). Tripo on paid credits is relabelled to the target's licence. A free-plan grant such as a provider's CC BY 4.0 ships only when the profile lists it in `acceptedLicenses`, and its credit line is then `{{provenance.outputGrant.attribution}}`.

### The profile at pick

A run hands off with the profile snapshot taken when it was staged, unless the target's profile has changed since. `pick` and `pick --batch` read the target's current profile: `--profile` (a batch entry's `profile`), else `<target>/.assetgrove/profile.json` when it exists. They compare it with the run's snapshot field by field, exactly (canonical JSON, after the developer settings' `audio.loudness` is merged as `stage` merged it):

- **Only hand-off fields differ** (the `manifest` and `layout` templates, a kind's `kinds.<kind>.layout` override and the `validator`): `pick` hands off with the current profile, so a target that fixes its templates picks what it already staged, without staging again. The QA verdict stays the staged one; the validator runs at pick as always. The current profile's path and sha256 enter the pick's confirmation digest, and the pick's provenance records `currentProfile: { path?, sha256, fields }`: the hand-off fields taken from it, the file's sha256 and, when the file is inside the target, its path relative to the target (never a machine's absolute path).
- **Anything else differs** (budgets, bounds, rig, `qa`, routes or anything else QA read): exit 2 `plan_changed` before any write, naming every differing field by its dotted path in `fields`. Stage again, or restore those fields.
- **Nothing differs, or there is no current profile:** the snapshot, as before.

A template value that is undefined and not marked optional, in the manifest or a layout path, exits 2 `invalid_input` before any write, naming them in `error.template` (`name`, such as `manifest` or `layout.media`, `field`, and `optional`, the `?` form, for a whole value): a prop has no `output.clips` or `output.rig`, so a profile shared by props and characters writes `"{{output.clips?}}"` and `"{{output.rig?}}"`, which leave the key out when the value is undefined. A value inside a longer string (a layout path) cannot be optional.

### Hand-off shape

A target's validator may take fewer clip fields than Assetgrove produces, or only a self-contained `.glb`. The profile declares the shape it takes:

```json
"model3d": {
  "handoff": {
    "clipFields": { "name": "name", "durationMs": "durationMs", "loop": "loop", "generated": "generated" },
    "sideImages": "embedded"
  }
}
```

- `clipFields` maps each field a manifest clip carries to the Assetgrove clip field it takes, so a field can also be renamed (`"speed": "speedMps"`). Fields it does not name are left out, and a named field a clip lacks (`generated` on a library clip) is left out of that clip. Without it, every clip field goes as produced.
- `sideImages` is `beside` (the default) or `embedded`. `embedded` moves look-dev's groom maps, tints and eye mask into the `.glb`'s binary chunk and writes no side files, so `output.groom`, `output.textures` and `output.eyes` are not set. `asset.extras.lookdev.images` still maps each field to its image index.
- `meshopt` is `false` by default. `true` writes every handed-off `.glb` with meshopt geometry compression. See [Compression](#compression).
- `ktx2` is off by default. `true`, or an object (`mode`, `mipmaps`, `maxRmse`), writes the textures in every handed-off `.glb` as KTX2. See [Compression](#compression).
- A malformed `handoff` field (`meshopt` and `ktx2` included) is refused before any spend (exit 2). Fields Assetgrove doesn't read are the target's own notes and are left alone, like the rest of `model3d`.

Whatever the shape, `pick` measures each clip's `durationMs` (the last key time) and `output.bounds` (the rest-pose bounds) on the `.glb` it hands off, unrounded, so they match what a validator reads from the file. Staging rounds bounds to the micrometre, which alone could put them 0.5 µm off the file.

### Compression

A `.glb` can be handed off compressed. Each setting is on its own and off by default.

```json
"model3d": {
  "handoff": {
    "meshopt": true,
    "ktx2": { "mode": "uastc", "mipmaps": true, "maxRmse": 4 }
  }
}
```

- **`meshopt`** writes every handed-off `.glb` (the main file and each detail-level and tier `.glb` of the chain) with `EXT_meshopt_compression`, a required extension. It is lossless: there is no quantization or filter, so every vertex, index and keyframe decodes to the same bytes. `KHR_mesh_quantization` is not used.
- **`ktx2`** is `true`, `false` or an object. `mode` is `uastc` (the default) or `etc1s`. `mipmaps` is `true` by default, unlike 2D textures where it is `false`. `maxRmse` is 4 for `uastc` and 12 for `etc1s`, as in [KTX2 textures](handoff.md#ktx2-textures). Every PNG or JPEG image in the `.glb` that a material uses as a texture is encoded as KTX2 (Basis Universal), with `KHR_texture_basisu` as a required extension. A material texture of any other type (a WebP under `EXT_texture_webp`, say) refuses the hand-off (exit 2), naming the file and the image; one already KTX2 stays as it is. Colour slots (base colour, emissive, sheen colour, specular colour) are encoded sRGB and the others (normal, occlusion, metallic-roughness and so on) linear. There is no colour space setting.
- **The texture check.** Each texture is decoded and compared with its source by RMSE. One outside `maxRmse` refuses the hand-off (exit 2 `invalid_input`), naming the file and the image, before anything is written.
- **What stays as it is.** An image no material uses (a look-dev side map embedded with `sideImages: "embedded"`), a side image beside the `.glb` by `uri`, and a material texture that is already KTX2.

Compression happens at hand-off (`pick`, `pick --batch` and an adopted hand edit), after the declared shaping (clip fields, side images). The staged candidate stays uncompressed, so QA, look-dev, detail levels and renders read it as they read the uncompressed file, and `output.bounds` and each clip's `durationMs` are measured on the same geometry. Changing either setting after staging is a profile difference at pick like any other `model3d` field (`plan_changed`, [The profile at pick](#the-profile-at-pick)).

Each compressed `.glb` must pass the Khronos glTF validator and measure the same as the uncompressed file (triangles, texture size, materials, bones, levels and bounds). If not, the hand-off is refused (exit 2), naming the file. The validator (2.0.0-dev.3.10) does not read inside a meshopt-compressed buffer and does not know `KHR_texture_basisu`: it reports both extensions as unsupported and the KTX2 image's `image/ktx2` type as a warning, not an error, which is why the file is also decoded and measured. [Core's model checks](#cores-model-checks) read a compressed `.glb` too: a meshopt file is decoded before measuring, and a KTX2 texture's size is read from its header.

`output.compression` is set only when a setting is on, for the main file: `{ meshopt, ktx2?: { mode, mipmaps, encoder, textures: [{ image, colorSpace, rmse, maxRmse }] } }`. `image` is the image's index, and `encoder` is `ktx2-encoder 0.6.0`.

The same input and settings give the same bytes. The `.glb` is rewritten through glTF-Transform, which does not keep an image's `uri`, an extension it does not read (`MSFT_lod` on nodes, or a vendor extension on the root, a node, a material, a mesh or its primitives, a texture, an image, a skin, a scene, an animation or a camera; with its `extensionsUsed` entry) or `asset.generator`; these are carried over. An `extensionsUsed` entry of the model that is still missing from the rewritten file (an extension elsewhere, on an accessor or a sampler, say) refuses the hand-off (exit 2), naming the extension.

`lod`, `rig` and `look-dev` given a handed-off model with `--model` decode a meshopt `.glb` first, and work from its geometry as from the uncompressed file; the geometry they stage is uncompressed until it is handed off again. KTX2 textures are not decoded: `look-dev` refuses a model whose textures are KTX2 (exit 2), as it repaints the base-colour image, and a tier of `lod` that resizes textures fails its check on a KTX2 one. Give those commands the staged candidate, or a model handed off without `ktx2`.

A game engine must support the extensions it is given: three.js `GLTFLoader` needs `setMeshoptDecoder` and `KTX2Loader`.

## Detail levels and tiers

A target profile can declare a chain of detail levels and quality tiers. `assetgrove lod` makes them from any `.glb`: a staged candidate of `stage`, `rig` or `look-dev`, or a model that has been handed off, with its side maps beside it. It checks each level against the full model and stages the result as a one-candidate run for `pick`. It calls no model and spends nothing. It exits 5 when the chain fails QA, and the renders are still written.

```sh
assetgrove lod --run .assetgrove/runs/<run> --candidate c1
assetgrove lod --model fern.glb --provenance fern.glb.provenance.json --spec fern-3d.json --profile profile.json
```

`--profile` on a `--run` replaces the run's profile. For a given model, the clip fields come from the file: each animation's name, length and `extras.loop` and `extras.generated`. `rig` and `missingClips` come from `asset.extras.rig` and the provenance.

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

- `lods` lists the levels in order, with `level` 0, 1 and so on.
  - Level 0 is the full model, at `triangleRatio` 1. Each lower level has a smaller ratio of the full model's triangles.
  - `minScreenHeight` is the screen height, as a fraction, down to which a level shows. It must not increase down the chain.
  - `budgets.lods` still caps the count measured in the main file.
- `tiers.<name>` holds the tier's budgets: `triangles` and `textureMaxPx`, and, when present, `materials`, `bones` and `lods`.
  - The budgets go either on the tier itself or under a class (`character`, `prop`). A class is chosen by the spec's `tierClass`. A spec's `tier` checks its main file against that tier's budgets ([Core's model checks](#cores-model-checks)).
  - `fur: false` marks a tier that draws no fur. Its rendition leaves out every external side map that look-dev writes (groom, tint and eye mask). The embedded textures stay.
  - Other keys, such as `status`, are ignored.
- `lodQa.silhouette` (optional, default 0.06) is the largest share of the full model's silhouette that a level may cover differently.
- `handoff.lods` is `embedded` (the default) or `files`; see Packaging below.
- A malformed declaration is refused with exit 2. So is a nested tier when the spec names no class it declares.

### What it does

1. **Levels.** Each lower level is made with meshoptimizer's attribute-aware simplifier, with normals and UVs weighted and UV seams kept. It is run on each primitive's index list, so a level only drops triangles and the vertices nothing uses.
   - Every kept vertex's attributes are copied byte for byte: position, normal, UVs, joints, weights, colours and morph targets.
   - The skeleton, inverse bind matrices, skins, clips, materials and textures are those of the full model. So a level deforms with the same weights, plays the same clips, and lines up with the base colour and every side map.
   - Each primitive gets its ratio's share of the triangles, but a small part such as the eyes keeps at least 16, taken from the largest part, so it does not vanish.
2. **QA per level**, against the full model:
   - `lod-<n>-triangles`: at most `triangleRatio` × the full model's triangles.
   - `lod-<n>-rig`: the same skins, joints, inverse binds, nodes, materials and clips. Every kept vertex's position, joints, weights and UVs equal its source vertex's.
   - `lod-<n>-clips`: every clip of the full model is there, with the same length, and samples.
   - `lod-<n>-silhouette`: the level's silhouette against the full model's, at the turntable size. It is compared in the four turntable views and in each clip's four three-quarter frames, posed by the clip. The worst share that differs must be within `lodQa.silhouette`. The reason gives the worst view and the mean.

   A level that fails is filtered from the chain, not the candidate. Its checks are recorded beside QA (`shadow`), with a `lod-<n>` reason saying it was left out, and none of its files is written.

3. **Tiers.** Each tier uses the passing levels within its `triangles`, at most its `lods` of them.
   - Every image over the tier's `textureMaxPx` is area-averaged down to fit, aspect kept, and written as PNG. That covers the embedded textures and look-dev's side maps. A tier without `fur` drops its side maps instead. An image over the size that cannot be decoded here (WebP, or bytes of no known type) fails the tier, its reason naming the image and its type.
   - `tier-<name>` checks the tier's triangles, texture size, materials and bones. It fails, and filters the candidate, when no level fits. That gives exit 5.
   - A tier that the main file already serves unchanged gets no files of its own: the same levels, textures already within its size, and fur drawn. The main file is still measured against the tier's `materials` and `bones`.
4. **Checks of the files.** The main file gets every check a 3D candidate gets: the validator, the hierarchy and [core's model checks](#cores-model-checks). Every other `.glb` passes the Khronos validator (`gltf-validator-<file>`).
5. **Renders.** They go in `<run>/c1-lod/`:
   - `lod<n>-<view>.png` for each level;
   - `lods-<view>.png`, the levels side by side;
   - `lods-clips.png`, one row per level with every clip at its middle frame;
   - `tier-<name>.png`, a tier's first level with its own textures, in the four views.
6. **Provenance.** The run keeps the source's provenance. It adds an `lod-chain` step, whose input is the source's hash and whose outputs are every file's hash. It also adds `parameters.lod`: the source file name and hash, the method, the packaging, the tolerance, each level's triangles and verdict, and the tiers.

### Packaging

`model3d.handoff.lods` declares the shape the target takes:

- `embedded` (the default) puts the levels in one file per tier with `MSFT_lod`. Each mesh node shows its first level and lists a node per lower level in `extensions.MSFT_lod.ids`, with each level's `minScreenHeight` in `extras.MSFT_screencoverage`. The lower-level nodes sit outside the scene, so the scene's bounds and triangles are the first level's. The main file holds the default chain. A tier's own file is `<assetId>.<tier>.glb`, whose field is `output.tiers.<tier>.model` with `{ path, sha256, levels, triangles, lods, textureMaxPx }`.
- `files` writes one `.glb` per level.
  - The main file is level 0, and each lower level is `<assetId>.lod<n>.glb`, with field `output.levels.lod<n>`.
  - A tier's levels are `<assetId>.<tier>.lod<n>.glb`, with field `output.tiers.<tier>.levels.lod<n>`.
  - Each field holds `{ path, sha256, level, triangles, triangleRatio, minScreenHeight }`, plus `textureMaxPx` for a tier's level.
  - Each file's own triangles and `lods` (1) are what a validator measures in it.
- A tier's side maps go beside it as `<assetId>.<tier>.<rest of the name>`, for example `fern.phone.groom.winter.length.png`. Their fields are `output.tiers.<tier>.<field>`. A tier's `.glb` refers to them by `uri`.
- `output.chain` gives `{ packaging, levels, tiers }`: each level's ratio, screen height, triangles and verdict, and each tier's levels and texture size. `output.lods` stays the count measured in the main file.
- With `sideImages: "embedded"`, every `.glb` of the chain gets its own side images embedded, and no image is written beside it.

A target's manifest reads these fields as it reads any other: for example `"levels": "{{output.levels?}}"` and `"tiers": "{{output.tiers?}}"`.

A target whose validator sums triangles over every mesh in a file declares `files`. Compression (meshopt, KTX2) is a profile setting, not the target's step: see [Compression](#compression).

## Providers

3D calls go through the provider contract in `src/gateway/provider.ts` (`generateModel`, `rigModel`, `animateModel`); Tripo's HTTP types stay in `src/gateway/tripo.ts`. The routes, prices and the probed clip library are in [models.md](models.md#3d-routes-tripo-not-the-gateway).

Tests use a scripted provider (`test/fixtures/model3d-script.ts`) that answers with synthetic rigged characters. `pnpm test:real` includes an opt-in Tripo check that reads the credit balance and spends nothing. It skips without `TRIPO_API_KEY`.
