# Generic hand-off presets

Besides `manifest`, core has two presets that write sprite-atlas JSON beside a sprite strip, for engines and tools that read a standard atlas rather than a game's own manifest, and one, `atlas-pack`, that packs the target's sprites onto shared pages ([below](#packed-atlas-pages)). List them in the target profile's `handoff` ([target-profile.md](target-profile.md#hand-off-presets)):

```json
"handoff": [{ "preset": "atlas-json", "options": { "shape": "array" } }]
```

Both write from the strip's own geometry (`frames` width, height, count and `durationMs`); nothing is repacked. Only a `sprite-strip` output is written: a still or an output without frame geometry (a 3D model) is invalid input (exit 2), so a profile that lists these presets suits a target whose outputs are strips. The JSON is written beside the media, at the media path with `.atlas.json` or `.aseprite.json` in place of the extension.

| Preset          | Option `shape`              | Writes                                                                                                                                                              |
| --------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `atlas-json`    | `hash` (default) or `array` | `frames` named `<assetId>_<nnn>`, each with `frame`, `rotated`, `trimmed`, `spriteSourceSize` and `sourceSize`; `meta`; `animations`                                |
| `aseprite-json` | `array` (default) or `hash` | the same, including `animations`, with a `duration` in milliseconds on each frame and `meta.frameTags`, one tag named for the animation, `from` 0 to `to` count - 1 |

`meta` holds `app` (`assetgrove`), `version`, `image` (the strip's file name, in the same directory), `format` (`RGBA8888`), `size` (`w`, `h`) and `scale` (`"1"`). `animations` maps the animation (the spec's `animationFamily`, else its `assetId`) to its frame names in order.

## Checks

Each preset reads the JSON and the PNG back. A problem exits 6 `handoff_check_failed` and the validator does not run. The checks are: the **shape** (`frames` is an object or an array as chosen), the **size** (`meta.size`, and the PNG's own width and height, equal frame width times count by frame height), every frame's **rectangle** (`x` is index times frame width, `y` is 0), the **frame count**, the **image path** (`meta.image` is a relative path with `/` that names the written PNG), and the **tag coverage** (`animations` holds exactly the animation the preset wrote, listing every frame name in order, so a missing `animations`, a renamed animation or a dropped frame fails; `meta.frameTags` cover frames 0 to count - 1 without naming a frame outside that range, and each frame has its `duration`).

## Engines

Phaser reads both: `load.atlas` takes `atlas-json` in either shape, and `load.aseprite` takes `aseprite-json` (`array` shape, with its `frameTags`). PixiJS's `Spritesheet` reads `atlas-json` with the `hash` shape and its `animations`.

## Packed atlas pages

A browser or mobile game loads a few texture pages, not one image per asset. The `atlas-pack` preset packs every sprite strip and still handed off into the target through it onto shared PNG pages, and writes one index that says where every frame is:

```json
"handoff": [{ "preset": "atlas-pack", "options": { "index": "atlas/sprites.json", "maxSize": 2048, "padding": 2 } }]
```

| Option    | Default              | Meaning                                                                                                         |
| --------- | -------------------- | --------------------------------------------------------------------------------------------------------------- |
| `index`   | `atlas/sprites.json` | the index, relative to the target; the pages are written beside it as `<index without .json>-<n>.png`, n from 0 |
| `maxSize` | `2048`               | the largest page width and height, in pixels (2048 is the size every WebGL 2 device supports)                   |
| `padding` | `2`                  | transparent pixels between frames, so filtered textures do not bleed into each other                            |

Each hand-off repacks the target's sprites: the ones already in the index, their pixels read back from the pages, and this hand-off's sprite in place of any earlier version of the same library id. A sprite is named by its library id: `<assetId>-<animationFamily>`, or `<assetId>` when the spec names no family. A strip's frames are `<id>_<nnn>`, and a still is one frame named `<id>`. Frames are copied unchanged, with no resampling, trimming or rotation. Packing uses [maxrects-packer](https://github.com/soimy/maxrects-packer), with the sprites sorted by id. A strip that does not fit the rest of a page continues on the next one, and each page is cropped to the area it uses. The same picks and profile give byte-identical pages and index as the preset writes them. Core then signs each page's content credentials. A page whose pixels and claim are unchanged keeps the bytes already in the target, but two fresh targets get two different signatures. A frame wider or taller than `maxSize` is refused before anything is written (exit 2 `invalid_input`), naming the frame.

The index is TexturePacker's JSON multi-pack format. `textures` lists one array-format sheet per page, each with `image` (the page's file name beside the index), `format` (`RGBA8888`), `size`, `scale` and `frames`. Each frame has `filename`, `frame`, `rotated`, `trimmed`, `spriteSourceSize`, `sourceSize` and, in a strip, its `duration` in milliseconds. `animations` maps each strip's id to its frame names in order, and `meta` holds `app`, `version`, `maxSize` and `padding`. Phaser reads it with `load.multiatlas`, and each page's entry is the per-page JSON PixiJS's spritesheet loader reads.

The check reads the index and every page back. Each page must decode at its `size`, within `maxSize`, and each frame's rectangle must lie inside its page. This hand-off's frames must be listed in order, with their durations, and their pixels must equal the media's. Every page carries the AI mark and content credentials of the hand-off that wrote it last; each asset's provenance stays the record of its own source. A page left over after a repack needs fewer pages is not deleted, and the index no longer names it. Only one hand-off at a time writes the index: a `write-families` batch of several families into a target that lists `atlas-pack` is refused before writing, as two writes to one file.

## Presets and the target

Every preset's `write` is async and gets `read`, which reads a file of the target, such as an engine's `.import` file, under the rule every hand-off write follows: a path outside the target, in `.git`, or in the settings or state is refused (exit 2). A preset returns its files and core writes them: it checks each path, writes them with the media, reads them back through the preset's check and lists them under `handoff` in the result. A preset may add advisory warnings about the target there (`handoff[i].warnings`), which never fail the hand-off. A preset may also declare `usage`, which the replacement preview of `pick` calls to list where the target refers to the asset being replaced (see [library.md](library.md)). A preset may declare `doctor`, which `assetgrove doctor` calls to report the target's hygiene problems read-only, each with its path and a safe correction (see [extensions.md](extensions.md#engine-presets)). A preset may declare `scope: "families"`: it then writes once for every animation family handed off for the asset so far, read from the library, not only the families of this run, so rewriting one family keeps the others in its output. `manifest`, `atlas-json`, `aseprite-json` and `atlas-pack` write for one hand-off. See [extensions.md](extensions.md#engine-presets).

## Godot

The optional Godot pack, `@clockgrove/assetgrove-godot`, adds the preset `godot:sprite-frames` (families scope): one SpriteFrames per asset holding every animation family handed off so far, each frame an AtlasTexture region of its strip. A pinned Godot 4.7.2 builds it headless in a scratch project, saves it and loads it back, and the preset returns the resource and the `.import` of each new strip, so the UIDs match. When the resource already exists, it is merged into: only the animations named after handed-off families change, the developer's own animations, scene data, UIDs and `.import` files are kept, and a family animation the developer edited is refused before anything is written (exit 6, a problem starting `conflict:`). Any `ERROR` line from Godot fails the hand-off (exit 6). Its preset `godot:tile-set` hands any tile sheet (an asset whose record carries the tiles pack's `layout` and `grid`, imported or generated) off as a Godot `TileSet`: the atlas source takes the grid's cell size, margin and spacing, with a tile per cell, and a `corner-16` sheet gets one Match Corners terrain set (terrain 0 the lower, 1 the upper); in an existing one only the atlas source of that atlas changes, and every other source, layer, terrain set and alternative tile is kept. Godot reloads it and checks the source's grid and every tile, and a `corner-16` sheet's peering bits against the layout. Its preset `godot:gltf` hands a `character-3d` asset, or any `.glb`, to a Godot project: Godot imports it in scratch, and the hand-off fails unless the imported scene has every declared animation family by name, a `Skeleton3D` with the asset's joint count and no more meshes than declared. A new source's `.import` comes from that import, with the scene import options the preset's `import` option names; an existing `.import` is never touched, so a replaced `.glb` keeps its UID. Its preset `godot:audio` hands off an `sfx`, `ambience` or `music` version: a WAV by default, the picked master with an ambience or music loop's loop points in its RIFF `smpl` chunk and no `.import` written (Godot's default WAV compression, QOA, is lossy, and is left to the developer); with `format` `ogg`, the Ogg Vorbis rendition with its C2PA sidecar, and, when the project has none, the `.import` Godot writes in scratch with `loop`, `loop_offset`, `bpm`, `beat_count` and `bar_beats`; and for a variant set one `AudioStreamRandomizer` per subject that Godot builds, keeping its UID. Its check fails, naming the setting, when the project's existing `.import` disagrees with the version's loop points or tempo. See [its README](../packages/assetgrove-godot/README.md).

## Writer

The writers are hand-written: no maintained library writes these formats, and the output is a few fixed-shape JSON objects. See [decisions.md](decisions.md#atlas-writers-are-hand-written).
