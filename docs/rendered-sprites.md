# Rendered sprites

`render-sprite` draws a `.glb` at the camera the [target profile](target-profile.md) declares, applies the profile's style, and stages the result as an ordinary candidate. It calls no model and spends nothing. The same model, spec and profile always give the same image.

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
- `pixelsPerUnit` is the scale, fixed for the set. A model that does not fit the frame at this scale is refused (exit 2) with the size it needs, never scaled down.
- `light.direction` points toward the light in camera space (x right, y up, z toward the camera); `ambient` is 0 to 1. The default is `[-1, 1, 1]` and 0.35. The light turns with the camera, so every sprite is lit alike.

A profile without a `camera` is refused; an invalid one exits 2.

## Still or strip

```text
assetgrove render-sprite --model crate.glb --spec crate.json --profile profile.json
```

A `still` spec renders the rest pose. A `sprite-strip` spec renders the clip named its `animationFamily`; a model without it is refused, naming its clips. The frame count is the spec's `frames.count`, else the clip's length over `frames.durationMs`. Frame `i` samples the clip at `i / count` of its length. The frame size is the spec's `frames.width` and `height`, else the profile's.

## What the renderer draws

Export a binary `.glb` with embedded PNG or JPEG textures. The CPU renderer multiplies base colour by vertex colours (`COLOR_0`). For `alphaMode: MASK` it discards pixels below the material's alpha cutoff (default 0.5).

The renderer refuses undecodable texture images, including WebP and KTX2, and unsupported required extensions. Export uncompressed geometry and bake texture transforms before rendering.

It does not draw translucent surfaces (`alphaMode: BLEND`), apply `KHR_texture_transform` or animate morph weights. Each of these features in the model adds a failed reason to the staged candidate. A required texture transform stops rendering altogether. A facing with a failed render cannot be imported by `fill-facings`.

## Placement and ground point

The ground point is the centre of the base of the model's rest-pose bounding box. It lands at the spec's `anchor`, a pixel with integer `x` and `y`; any other anchor is refused. Without one, it lands where every frame's combined outline is centred. The candidate records that pixel as `fields.groundPoint` and `fields.anchor`. The point sits at the pixel's horizontal centre and bottom edge, so a base on the ground plane, seen side-on, ends on that pixel's row.

## Style

The profile's `style` applies. `crisp` edges take one sample per pixel; `antialiased` edges take 4 x 4 and filter them down. Then the style's alpha mode and colour rule apply: `binary` alpha is thresholded and a `palette` rule snaps colours to the palette. A palette rule needs a palette in the profile.

## Filling a character's directions

`fill-facings` ([animation.md](animation.md#facing)) renders each facing it would generate when its spec names a model:

```json
{
  "kind": "sprite-strip",
  "subject": "fern",
  "action": "walk",
  "model": "fern.glb",
  "frames": { "count": 6 }
}
```

- The profile's camera shows the model's front (+z) as `south`. Each other facing adds a yaw to the camera's `yawDeg`: `southwest` 45, `west` 90, `northwest` 135, `north` 180, `northeast` 225, `east` 270, `southeast` 315. Elevation, scale and light stay the profile's.
- Every direction renders the spec's `animationFamily`, else the clip named the `action`. A model without it, or a profile without a `camera`, is refused in the plan step.
- Each direction is an import (`how: "render"`) with a proposed family `<action>-<facing>` that states the render's `frame` and `anchor`. `write-families` writes it as rendered, at scale 1, with the ground point as the manifest's anchor. Confirm it and run `write-families`, as for a generated direction.
- Mirroring stays the default where the opposite facing exists or is rendered in the same request. Every direction is judged for handedness as a generated one is.
- A written family's provenance has no model (`models` empty, `costUsd` 0) and route `render:parallel`. It records the `.glb` as `editableSource`, and the turned `camera`, the `clip` and the `groundPoint`. The model must sit inside `library.root`, or the plan step refuses it.
- `--dry-run` lists each such direction as `render` in `steps`, with `plan.renders` the count and `plan.sheets` 0.
- The source type is `--digital-source-type`, else the one the `.glb` embeds; with neither, the request is refused before anything is written.
- A direction the model does not fit at the profile's scale is listed as failed; the others still render (exit 5).

## Provenance and hand-off

The candidate is `c1` of a run, a PNG (a strip for a clip). Its provenance has no model (`models` empty, `costUsd` 0). Its `editableSource` has `format: "glb"`, the model's path and sha256, the clip as `tag`, and the sampled `frames` with their durations. The source type is `--digital-source-type`, else the one the `.glb` embeds, else undeclared, which `pick` refuses. `pick` keeps the model as the candidate's `derived-from` lineage; hand-off presets read the strip unchanged.
