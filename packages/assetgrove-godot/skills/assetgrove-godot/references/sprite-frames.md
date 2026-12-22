# Animation strips: `godot:sprite-frames`

Read this to hand a `sprite-strip` off as a Godot `SpriteFrames`.

## Options

```json
{ "preset": "godot:sprite-frames", "options": { "resource": "characters/{assetId}.tres" } }
```

- `resource`: the SpriteFrames, `{assetId}` replaced, ending in `.tres` (default `{assetId}.tres`).
- `loop`: whether animations loop (default true).
- `import`: Godot texture import options by their `.import` key (default `{}`), such as `{ "compress/mode": 0, "mipmaps/generate": false }` for pixel art. They apply only to a strip with no `.import` yet. Godot reads each back; a value it does not keep exits 6.

One SpriteFrames per asset holds every family handed off so far: `write-families` of `attack` after `idle` and `walk` gives all three. A spec with no `animationFamily` exits 2.

- An animation is named after its family, or `<action>_<facing>` (`walk_north`) when the family has both. Two families giving one name exit 2.
- Frame size and frame time are the spec's (or an imported strip's family's) `frames` when stated, else the profile's. Speed is 1000 / `durationMs` frames per second, 10 without one.
- Each frame is an `AtlasTexture` region `Rect2(i * width, 0, width, height)` of its strip.

## Merging and conflicts

An existing resource is loaded and merged into. The preset owns the animations named after handed-off families and never removes one. Every other animation, property and metadata key stays. It records what it wrote under the metadata `assetgrove_godot`: per animation, texture, frame count, frame size, speed and loop.

A family animation whose speed, loop, frame count or frame regions differ from that record is a conflict. The hand-off exits 6 `handoff_check_failed` with one problem per conflict, each starting `conflict:`, and writes nothing. Tell the person to rename the edited animation in Godot to keep it, or delete it to take the preset's.

## Pixel art

Godot 4 sets the texture filter in the project (`rendering/textures/canvas_textures/default_texture_filter`), not per file. For a pixel-art profile (`style.edges` `crisp` with `style.color.rule` `palette`), `godot:sprite-frames` and `godot:tile-set` warn under `handoff[i].warnings` when the filter is not Nearest (`0`), unset included. The hand-off still succeeds, and the pack never edits `project.godot`. Tell the person to set Project Settings > Rendering > Textures > Canvas Textures > Default Texture Filter to Nearest.
