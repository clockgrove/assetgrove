# Rendered sprites

A game whose 2D art comes from 3D models declares one camera in its [target profile](target-profile.md). `render-sprite` draws a `.glb` at that camera with Assetgrove's own renderer, applies the profile's style, and stages the result as an ordinary candidate. It calls no model and spends nothing. The same model, spec and profile always give the same image.

## The camera

```json
{
  "camera": {
    "projection": "parallel",
    "yawDeg": 45,
    "elevationDeg": 30,
    "pixelsPerUnit": 32,
    "light": { "direction": [-1, 1, 1], "ambient": 0.35 }
  }
}
```

- `projection` is `parallel` (orthographic). `yawDeg` follows the model turntable (0 looks from +z). `elevationDeg` is 0 (side-on) to 90 (straight down).
- `pixelsPerUnit` is the scale. It is the set's contract: a model that does not fit the frame at this scale is refused (exit 2) with the size it needs, never scaled down.
- `light.direction` points toward the light in camera space (x right, y up, z toward the camera) and `ambient` is 0 to 1. Without `light`, the direction is `[-1, 1, 1]` and the ambient 0.35. The light moves with the camera, so every sprite is lit alike.

A profile without a `camera` is refused by `render-sprite`; an invalid one is invalid input (exit 2).

## Still or strip

```text
assetgrove render-sprite --model crate.glb --spec crate.json --profile profile.json
```

A `still` spec renders the rest pose. A `sprite-strip` spec renders the clip named its `animationFamily` (a model without it is refused, naming its clips). The frame count is the spec's `frames.count`, else the clip's length over `frames.durationMs`; frame `i` samples the clip at `i / count` of its length. The frame size is the spec's `frames.width` and `height`, else the profile's.

## Placement and ground point

The ground point is the centre of the base of the model's rest-pose bounding box. It lands at the spec's `anchor` when the spec gives one (a pixel, integer `x` and `y`; any other anchor is refused), else where the union of every frame's outline is centred in the frame. The candidate records its pixel as `fields.groundPoint` and as `fields.anchor`, so a game places the sprite by that pixel. The ground point falls on the horizontal centre and the bottom edge of that pixel: a base standing on the ground plane, seen side-on, ends on that pixel's row.

## Style

The profile's `style` applies: `crisp` edges render one sample per pixel, `antialiased` edges render 4 x 4 samples per pixel and filter them down, then binary alpha and the palette are applied. A palette rule needs the palette in the profile.

## Provenance and hand-off

The candidate is `c1` of a run directory, an ordinary PNG (a strip for a clip). Its provenance has no model (`models` is empty, `costUsd` 0) and an `editableSource` with `format: "glb"`, the model's path and sha256, the clip as `tag`, the sampled `frames` and their durations. The source type is `--digital-source-type`, else the one the `.glb` embeds, else undeclared (which `pick` refuses). `pick` writes the candidate like any other and keeps the model as its `derived-from` lineage; hand-off presets read the strip unchanged.
