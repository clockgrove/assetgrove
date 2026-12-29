# Character look-dev

`assetgrove look-dev` gives a picked, rigged 3D character:

- a base colour in the target's character look, on the model's own UVs;
- fur groom maps for the target's fur material, one groom per declared season;
- eyes that catch light.

It checks each, then writes before-and-after renders beside the approved turnaround. It never regenerates the mesh, UVs or rig, and never approves anything.

```sh
assetgrove look-dev --model fern.glb --provenance fern.glb.provenance.json \
  --spec art/fern/character-3d/spec.json --bible art/BIBLE.md \
  --profile art/target-profile-3d.json --dry-run
assetgrove look-dev ... # VERCEL_AI_GATEWAY_API_KEY
assetgrove pick --run .assetgrove/runs/<run> --candidate c1 --target ../my-game
```

`look-dev` stages a one-candidate run (`c1`) for `pick`. It exits 5 when a filtering check fails; the renders are still written. `--provenance` is checked as for `rig` ([characters-3d.md](characters-3d.md#shared-rig-and-generated-gait)). A model no model made is staged as `compositeWithTrainedAlgorithmicMedia`: a model repainted it.

## The look is the target's

No code or prompt names a style or species. The restyle prompt is built from the bible's subject description and the subject's approved references for that look. It adds the notes of the spec's `look` and the shared notes. The groom prompt reads each season's `traits` from the profile as given.

## How it works

1. **Reference views.** Each reference's view comes from the same function `stage` uses ([characters-3d.md](characters-3d.md#what-a-candidate-is)): a declared `view`, else one cached `reference-view` call. With no `front` reference (a `sheet` does not count), `look-dev` exits 2 before any call, `--dry-run` included; with undeclared views, only after their view calls. Look-dev views use these references: `side` → `left`, `other-side` → `right`, the back views → `back`, both three-quarters → `three-quarter`, the front and close-up → `front`.
2. **Eyes and nose.** Before any restyle, one `lookdev-locate` call finds each eye and the nose on a close-up front render of the source model, on a dark background when the head is light, and answers `has: { eyes, nose, pawPads }`. A run whose locate leaves a needed eye, nose or paw-pad mask empty exits 2 before the first restyle, naming the part and the saved `lookdev-locate-render.png`; describe the eyes and nose in the style bible's subject description and run again. The eye triangles move into their own material, named `eyes` or the first free variant `eyes-2`, `eyes-3`, … (roughness 0.05, no metal), with a mask. Each eye gets a catch-light in an emissive texture on the textured material and shared with the eye material when triangles split; `asset.extras.lookdev.eyes.catchLight` says which material holds it. The target may keep it or shade the eyes itself.
3. **Base colour.** The model is rendered flat-lit from 7 views, each framed on the figure's outline. They are front, side, other side, back, two three-quarters and a high back view. A detail view framed on the head follows; without a rig template's head it is the close-up at the closest zoom. The `lookdev` route edits each view with the matching references. Each view after the first starts from what earlier views painted, so markings continue across views. The prompt asks it to repaint only evenly lit surface colour. It must keep the silhouette, features and every identity marking where the references have them.

   Each edit is registered onto its render by fitting scale and offset, then projected back onto the UVs in 3D. A texel takes colour only from views that see it and face it. Where views disagree, the view that sees the texel largest wins, so markings stay crisp. Texels no view sees keep the source texture, colour-matched to their painted neighbours. The texture keeps the source's size, within `textureMaxPx`.
4. **Paw pads** come from the rig template's feet: the downward-facing surface under each ankle-to-toe span. With no rig template they are `not required`.
5. **Groom.** One `lookdev-groom` call per season returns fur length (mm), density (0 to 1) and any tip tint per region: `face`, `cheek`, `head`, `neck`, `body`, `leg` and `tail`. Regions come from the rig template's joint roles and feet. Length is cut where a flat-lying strand would cross into a marking of another lightness (18 L\* away). This keeps strands from smearing marking edges, and each keeps at least 30% of its length.
### Before and after

6. **Before and after.** The turntable views and a close-up at the closest zoom are rendered before and after, once per season. The after renders draw shell fur driven by that season's maps. `compare-<view>.png` shows the approved reference of that view (or the front reference when none), the model before, and one column per season. `unlit-before-<view>.png` and `unlit-after-<view>.png` show the base colour alone. The result's `previews` lists each `compare-<view>.png`, at least 256 px tall and captioned, to send before the pick.
7. **Markings.** One `lookdev-markings` call per turntable view that has its own turnaround view boxes each identity marking and its neighbouring coat. Then one `lookdev-marking` decision per marking, view and season compares the reference crop with the render crop and answers `kept`, `drifted` or `missing`. The forecast counts 8 markings a view; more are judged while the cap has room.

**Preview lighting** is camera-relative, so every view is lit alike. By default it is ambient 0.6 plus a key of 0.4 from above-left. One automatic exposure, set from the source model, covers the run. Highlights roll off rather than clip. `parameters.lookdev.lighting` records it.

**The fur preview** draws 16 alpha-blended shells by default. It previews what the maps drive, not the target's fur material.

### The locate close-up

The close-up (`lookdev-locate-render.png`) is drawn on the default turntable background. If the figure's mean luminance (Rec. 709 weights, 0 to 255) is 128 or more, it is drawn on near-black [32, 32, 32] instead. The default background is light grey (216), so a light head has almost no contrast with it and the locate call cannot see the eyes and nose. 128 is the middle of the range: a figure at or above it is nearer the grey than the near-black, so the near-black gives more contrast. The constants are `LIGHT_HEAD_LUMINANCE` and `LOCATE_DARK_BACKGROUND` in `src/model3d/lookdev/command.ts`.

The locate reply is saved as `lookdev-locate-reply.txt` beside the render. A reply with no JSON stops look-dev with exit 2 before the first restyle, reported as unreadable rather than as a missing eye. Read the saved reply and run again.

Each stop before the first restyle carries its cause in `error.lookdevStop`, so a caller decides on it rather than on the message:

- `{ cause: "locate-unreadable", reply, render }`: the locate reply held no JSON; `reply` and `render` are the saved files.
- `{ cause: "parts-unmasked", render, parts }`: each entry of `parts` is `{ part, why }`, with `part` `eyes`, `nose` or `paw pads` and `why` `not-located` (the locate call named none) or `no-texel` (no texel falls inside it); a single eye with no texture texel for its catch-light adds `eye`, its 1-based number.

## Checks

A failing check filters the candidate, except those marked shadow below. Shadow reasons show as "not filtered" in the run summary.

| Check                           | Passes when                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lookdev-albedo-coverage`       | at least 90% of visible texels (facing a restyled view's camera at 0.15 or more, in frame, past its depth test) take colour from the views. Records `parameters.lookdev.coverage` and `uvCoverage`.                                                                                                                                                                   |
| `lookdev-registration` (shadow) | every restyled view's figure overlaps the render's by at least 0.9 IoU. Views under it are named.                                                                                                                                                                                                                                                                     |
| `lookdev-seams`                 | the mean colour difference across UV seams is at most 8 (of 255), or at most 1.25 times the source texture's.                                                                                                                                                                                                                                                         |
| `groom-<season>-masks`          | length is zero on every eye, nose and paw-pad texel and nowhere else, and each needed mask holds texels. A part the locate call found absent is recorded `absent`.                                                                                                                                                                                                    |
| `groom-<season>-render`         | the season's shell fur changes more than 1% of a turntable view's pixels and adds at most 0.5% speckle in every turntable view and the close-up.                                                                                                                                                                                                                      |
| `lookdev-markings`              | every marking located on the reference is judged `kept` in every view and season. Model-backed: shadow unless `src/qa/stability.json` qualifies it on the `lookdev-marking` model ([bars](decisions/model-checks.md#model-backed-checks-advisory-at-01)). The reason lists each verdict, any marking not judged and why, and a ΔE colour difference as evidence only. |
| `eyes-catch-light`              | the textured material and any split eye material carry the painted texture, every located eye has catch-light texels, and at least one passes the close-up's depth test at the closest zoom. A character with no eyes passes as `eyes: absent`.                                                                                                                                                                                                   |
| `lookdev-compare`               | every compare image has a turnaround column. Views that borrowed the front reference are named.                                                                                                                                                                                                                                                                       |
| `gltf-validator`, `budget-*`    | as for every 3D candidate; the groom maps count toward `textureMaxPx`.                                                                                                                                                                                                                                                                                                |
| `identity-lock` (shadow)        | the front and three-quarter renders after look-dev (first season) are scored against the approved references, as for 3D characters.                                                                                                                                                                                                                                   |

## Contract

Targets read the field names below. Names may be added, but none may be renamed.

**Profile**

```json
"model3d": {
  "groom": { "maps": ["length", "direction", "density"], "sizePx": 2048, "seasons": ["summer", "winter"] },
  "lookdev": {
    "capUsd": 3,
    "closestZoom": { "screenHeightPx": 1440, "characterScreenFraction": 0.3333 },
    "previewLighting": { "ambient": 0.6, "key": 0.4, "keyDirection": [-0.4, 0.5, 0.75], "exposure": "auto" }
  }
}
```

- `groom` (every field optional):
  - `maps`: any of `length`, `direction` and `density`; default all three.
  - `sizePx`: default the base colour's size.
  - `seasons`: without it, there is one groom with maps keyed by map name.
  - `traits` (each season's look in words) is read as given. `calendar` is carried, not read.
- `lookdev`:
  - `capUsd`: the cap for one character, default $3. The settings' `caps.runUsd` bounds it. `--cap` overrides it and is refused above `caps.runUsd`.
  - `closestZoom`: the target's closest zoom, for the close-up render. Default: the character at a third of a 1440 px screen height.
  - `previewLighting`: each field optional; the values shown are the defaults. `keyDirection` is in camera space (x right, y up, z toward the camera). `exposure` is a number or `"auto"`.

**Template outputs**

| Field                           | Value                                                                                                                                               |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `output.groom.<season>.<map>`   | `{ path, sha256 }` per map (`output.groom.<map>` without seasons). `length` also has `maxLengthM`.                                                  |
| `output.textures.baseColor`     | `{ path, sha256 }` of the new base colour PNG, also embedded in the `.glb`.                                                                         |
| `output.textures.tint.<season>` | `{ path, sha256 }` of an RGBA texture: RGB multiplies the base colour, alpha weights it toward the fur tips. Only for seasons whose colour differs. |
| `output.eyes`                   | `{ material, path, sha256 }`: the eye material's name (including any suffix) and its mask (white on the eyes).                                                    |

The other 3D outputs (`output.triangles`, `output.clips`, `output.bounds`, `output.rig` and the rest) are measured on the new file.

**Map encodings** (also in `asset.extras.lookdev.groom.encoding`):

- `length`: grey; 0 is no fur and 255 is `maxLengthM`, the season's longest.
- `direction`: the rest-pose, model-space comb direction, tangent to the surface, stored as `rgb = d × 0.5 + 0.5`. Fur combs from the snout back over the body, and down the legs and tail.
- `density`: grey, a fraction (0 to 1) of the fur material's strand density.

**In the glTF**, the groom maps, tints and eye mask are external images (`images[].uri`) next to the `.glb`. A target can then load them only on tiers that draw fur. `asset.extras.lookdev.images` maps each output field to its image index and `uri`.

**Hand-off.** `pick` writes the `.glb`, then each side file beside it through the profile's `layout`, as `<assetId>.<field>.png` (for example `fern.groom.winter.length.png`). Both are written before the manifest renders and the validator runs. Reading the maps in a fur material is the target's work. With `model3d.handoff.sideImages: "embedded"` ([Hand-off shape](characters-3d.md#hand-off-shape)), the images go inside the `.glb` and no side files are written.

**Re-rigging.** [`rig`](characters-3d.md#shared-rig-and-generated-gait) reads a look-dev'd model's side images (relative `uri`s inside the model's directory) and counts them in the texture budget. It keeps the source's `asset.extras`, replacing only `rig`.

## Provenance and spend

The run keeps the source model's provenance and adds:

- every look-dev call, with its prompt, references, request ID, cost and output grant;
- `parameters.lookdev`:
  - `sourceModel` and `sourceModelSha256`;
  - the views, the seasons' grooms and `referenceViews`;
  - `parts`: each bare part `required`, `absent` or `not required`;
  - the located eyes and nose, and the bare-texel counts;
  - the closest zoom, the coverage and the cost;
- a `lookdev` step from the source model's hash to the new model's;
- the combined `outputGrant`, the source's included.

The whole forecast is checked against the cap and the cross-run limits before the first call, and each call is reserved before it is made. The forecast is an upper bound. It counts every reference with no declared view, a markings call for every turntable view, and 8 marking decisions per view and season. `--dry-run` prints it and what is left under each limit.

Tests use the scripted provider in `test/fixtures/lookdev-script.ts`.
