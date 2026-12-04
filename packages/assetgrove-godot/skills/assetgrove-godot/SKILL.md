---
name: assetgrove-godot
description: Load when an Assetgrove target is a Godot project and its hand-off should give it Godot resources (a SpriteFrames of every animation family, a TileSet of any tile sheet, imported or generated, the import of any .glb (a character-3d or prop-3d model included), sound effects, ambience loops and music as WAV or Ogg with their loop points and tempo). Needs the optional @clockgrove/assetgrove-godot package listed in the developer settings; covers the godot:sprite-frames, godot:tile-set, godot:gltf and godot:audio presets, their options, the Godot run's approval, setup and its exit codes.
---

# Assetgrove for Godot

`@clockgrove/assetgrove-godot` is a pack: it loads only once a person lists it under `extensions` in the developer settings. It gives the target profile the hand-off presets `godot:sprite-frames`, `godot:tile-set`, `godot:gltf` and `godot:audio`, and runs a pinned Godot 4.7.2 headless to build what it writes. Nothing Godot reads is written by hand.

For the whole workflow on a synthetic game (generated, hand-drawn and third-party art, review, provenance, licence records, data routes and disclosure limits), point the person to the launch guide: https://github.com/clockgrove/assetgrove/blob/main/docs/launch-guide.md

## Set it up

- `assetgrove extensions setup godot` uses the Godot at `extensionSettings["@clockgrove/assetgrove-godot"].godot` when it is set, without running it, so it reports no `version`; every hand-off fails unless that Godot is 4.7.2-stable. Otherwise it downloads Godot 4.7.2 for this system, checks it against the SHA512 the pack ships and returns its path under `godot`. Setup writes no settings: a person puts that path in the setting.
- Each hand-off runs Godot as a tool. Headless settings need the run's hash in `commands.approved` (kind `tool`); attended, a person approves it once. The approval holds while Godot and the pack's script are unchanged, for every asset. A refused run exits 8 `confirmation_required` with the hash.
- Godot's headless editor, like any editor launch, writes its editor settings, caches and the scratch project's `app_userdata/assetgrove-godot/` (a `.recovery_mode_lock` can stay) to the user's own Godot folders; they hold no target data.

## Use the preset

In the target profile, list it after `manifest`:

```json
{
  "handoff": [
    { "preset": "manifest" },
    { "preset": "godot:sprite-frames", "options": { "resource": "characters/{assetId}.tres" } }
  ]
}
```

- `project`: the Godot project's folder relative to the target (default the target itself); the media must be inside it.
- `resource`: where the SpriteFrames goes, `{assetId}` replaced, ending in `.tres` (default `{assetId}.tres`).
- `loop`: whether animations loop (default true).
- `import`: Godot texture import options by their `.import` key (default `{}`), such as `{ "compress/mode": 0, "mipmaps/generate": false }` for pixel art. Godot applies them to the `.import` of a new strip only; an existing `.import` is never changed.

A `handoff` entry may name the `kinds` it hands off (`{ "preset": "godot:sprite-frames", "kinds": ["sprite-strip"] }`); one without `kinds` hands off every kind its preset supports: `godot:sprite-frames` strip kinds, `godot:tile-set` any `tiles:*` kind, `godot:gltf` the kinds whose media is a model (`character-3d`, `prop-3d`), `godot:audio` the audio kinds (`sfx`, `ambience`, `music`). A kind no entry applies to exits 2 `invalid_input`; when a kind only these presets would hand off is left out of every entry and only presets for every kind (`manifest`) run, the result lists a warning under `handoffWarnings` (core's docs/target-profile.md, Hand-off presets). So one profile hands every kind of a game off, each through its own preset.

It writes one SpriteFrames per asset with every animation family handed off so far, so `write-families` of `attack` after `idle` and `walk` gives all three. A hand-off whose spec names no `animationFamily` exits 2. Each animation's frame size and frame time are the asset's own when its spec (or, for an imported strip, its grouping family) states them in `frames` (`width`, `height`, `durationMs`), else the profile's; its speed is 1000 / `durationMs` frames per second (10 when there is none); each frame is an AtlasTexture region of its strip. An animation is named after its family, or `<action>_<facing>` (`walk_north`) when the family has an `action` and a `facing`, so the game asks for an action in a direction without knowing the sheet's layout; two families giving one name exit 2.

## Hand off a tile set

`godot:tile-set` hands off any tile sheet as a Godot `TileSet`: an asset whose record carries `output.fields.layout` and `output.fields.grid` (`cellWidth`, `cellHeight`, `columns`, `rows`, `margin`, `spacing`), the tiles pack's sheet model. A layout is any name; the terrain data is the record's `output.fields.autotile` (`mode` and per-cell `terrain` and `peering`). A record with `autotile` gets a terrain set between the spec's `fields.terrains` in the mode's terrain mode (`corners` Match Corners, `sides` Match Sides, `corners-and-sides` Match Corners and Sides); a record without it (`none`) gets one plain tile per cell. A sheet's `output.fields.animations` (`frames` as cells `r<row>c<column>`, `durationMs`) make one animated tile each, its frames laid as Godot lays them from the first: left to right, along its row, down a column or wrapped onto the rows below at one width (anything else, or animations with terrain data, exits 2), with the frame time kept. An asset with no layout, a malformed `autotile` or a bad grid exits 2. The atlas source's region size is the cell size (cells need not be square), its margins the grid's margin and its separation the spacing, so each tile is its cell in the editor; the atlas must be exactly the size the grid gives. Its options are `project`, `resource` (default `{assetId}.tres`) and `import`, as above (`import` applies to a new atlas only).

```json
{ "preset": "godot:tile-set", "options": { "resource": "tiles/{assetId}.tres" } }
```

- A new `.tres` gets one atlas source with a tile per cell. With `autotile` it also gets one terrain set in the autotile's mode, terrain 0 the lower and 1 the upper terrain, each listed tile with its centre terrain and its peering bits.
- An existing `.tres` is loaded, and only the atlas source whose texture is the asset's atlas changes: its texture, region size, margins, separation, tiles (a missing one is created) and, with `autotile`, their terrain data. No tile is ever removed: an owned tile outside the sheet's cells (a smaller grid, say) fails the hand-off with a `conflict:` naming it, and nothing is written. Only a tile the sheet declares animated has its animation changed: a tile on a later frame cell of a newly declared animation (an earlier hand-off's plain tile) is a `conflict:`, resolved by deleting those tiles in Godot's TileSet editor and handing off again, and an animated tile the sheet now declares plain is a `conflict:`, resolved by setting its frame count to 1 in Godot. Every other source, terrain set, physics, navigation and custom-data layer, and every alternative tile a developer added, is kept. The owned tiles use the set in the autotile's mode that the owned source's tiles already use (an earlier hand-off's), else a set in that mode whose terrains 0 and 1 are named after the lower and upper terrains, else a new set in that mode of the preset's own (terrain 0 lower, 1 upper), added after the developer's sets. A developer's terrain sets are never changed, and never reused for terrains they do not name.
- A sheet that carries cell labels (the tiles pack's `fields.cellLabels`, cells by address `r<row>c<column>`: an imported sheet's from its spec, a generated sheet's as a person confirmed them with `pick --labels`) also gets the custom data layers `kind` (string), `walkable` (bool) and `draw` (string, `above` or `below`) on every owned tile, empty for an unlabelled one, and, on a physics layer of the preset's own, one polygon covering the whole cell on each tile whose label is not walkable. The preset's physics layer is added after the TileSet's others (layer 0 of a TileSet with none) and stamped: its physics material, with Godot's default friction and bounce, carries the metadata `assetgrove_godot_labels`, so a later hand-off finds it wherever Godot renumbers it, and a developer's physics layers and their polygons are never written. The TileSet's metadata `assetgrove_godot_labels` records the custom data layers the preset added and the tiles it blocked on each sheet's source (two sheets handed into one TileSet keep their own). A custom data layer named `kind`, `walkable` or `draw` that the preset did not add (a developer's, with their values), one of the preset's given another type, or a preset's physics layer that no longer holds exactly the polygons the preset wrote, is a `conflict:`, and nothing is written. A label outside the grid exits 2. Without labels none of this is added; a re-hand-off whose sheet no longer carries labels clears the earlier ones: every owned tile gets empty values and no polygon. `draw` is custom data only: `z_index` is left alone.
- Godot reloads what it saved and checks the region size, margins, separation and a tile at every cell with its frame count and frame times, and reads every tile's terrain data (set, centre terrain, peering bits) back against the input; a failure exits 6, naming the tile and, for a wrong bit, the neighbour.

## Hand off a 3D model

`godot:gltf` hands off a `character-3d` or `prop-3d` asset's `.glb`, or any `.glb` (`output.mediaType` `model/gltf-binary` or a media path ending in `.glb`); anything else exits 2. It writes no `.tscn`. Options: `project` (as above; the `.glb` must be inside it) and `import` (default `{}`): Godot scene import options by their `.import` key, with string, number or boolean values (an integral number becomes an int).

```json
{
  "preset": "godot:gltf",
  "options": {
    "project": "game",
    "import": { "nodes/root_type": "CharacterBody3D", "animation/import": true }
  }
}
```

- The options go into a new source's `.import` as data; Godot writes them through `ConfigFile` and reimports. An existing `.import` is never touched: it reaches scratch as data, Godot imports with its options and UID, and a replaced `.glb` keeps its UID. Core writes the `.glb`; the preset returns only the new `.import`.
- Godot imports the `.glb` in a scratch project. The hand-off fails with exit 6 `handoff_check_failed` and nothing written on a load error, on any `ERROR` line, when the scene lacks an animation of the same name as any declared one or a `Skeleton3D` with the declared joint count (none for an unskinned `.glb`, which declares 0), or when it has more `MeshInstance3D` meshes than declared.
- Declared animations are `output.clips[].name` and joints are `output.bones`, when the hand-off gives them (a `character-3d` asset does). Otherwise, and when `model3d.handoff.clipFields` shapes the clips without a `name`, they are read from the file through `GLTFDocument`: its animation names and the unique joints over every skin. Declared meshes are the glTF nodes with a mesh in the scene.

## Hand off audio

`godot:audio` hands off an `sfx`, `ambience` or `music` version (a WAV master); any other media exits 2.

```json
{ "preset": "godot:audio", "options": { "project": "game" } }
```

- **WAV is the default.** The delivered WAV is the picked master. An `ambience` loop and a music loop carry their loop points in the WAV's RIFF `smpl` chunk (start 0, end the loop length in samples), which Godot's importer reads with its default loop mode, Detect From WAV, and other engines can read too. The preset writes no WAV `.import`: Godot makes its own when the project imports the file.
- **Godot compresses WAV lossily by default.** Godot's WAV importer applies QOA compression (`compress/mode`) unless the developer changes it, and QOA is lossy. The preset leaves that setting to the developer: tell the person, and to pick PCM in the import dock (or in the `.import`) when they want the master's exact samples in the game.
- **Ogg on request.** `"format": "ogg"` delivers the Ogg Vorbis rendition of the master (`quality`, −1 to 10, default 5), at `ogg` (`{assetId}` replaced; default beside the media with `.ogg` in place of `.wav`), with its AI mark in Vorbis comments and its C2PA sidecar `<stem>.c2pa` beside it. Core still writes the WAV where the profile's layout says; only the Ogg must be inside the project, so lay the media out outside it if the game should hold only the Ogg (a WAV hand-off outside the project exits 2). When the project has no `.import` for the Ogg, Godot writes one in scratch with `loop` and `loop_offset` (0) for a loop, and `bpm`, `beat_count` (bars × beats per bar) and `bar_beats` for a music loop (`loop=false` otherwise), plus any `import` options, and the preset copies it. An existing `.import` is never copied over.
- **Check.** The hand-off check reads the WAV's `smpl` loop back, and fails with exit 6, naming the file and the setting, when the project's existing `.import` disagrees with the version: an Ogg's `loop`, `loop_offset`, `bpm`, `beat_count` or `bar_beats`, or a WAV's `edit/loop_mode`, `edit/loop_begin` or `edit/loop_end`. Tell the person to correct that setting in Godot's import dock or delete the `.import` and hand off again.
- **Variant sets.** Each member of a variant set (an `sfx` with `subject` and `variant`) joins one `AudioStreamRandomizer` per subject at `randomizer` (`{subject}` replaced; by default `{subject}.tres` beside the stream). Godot builds it in scratch, replacing the member's own stream and keeping the others and their weights, saves it keeping an existing UID and loads it back.

## Pixel art and the texture filter

Godot 4 sets the texture filter in the project (`rendering/textures/canvas_textures/default_texture_filter`), not per file. For a pixel-art profile (`style.edges` `crisp` with `style.color.rule` `palette`), `godot:sprite-frames` and `godot:tile-set` read `project.godot` and add a warning under `handoff[i].warnings` when the filter is not Nearest (`0`). An unset filter counts, since Godot's default is Linear. The hand-off still succeeds, and the pack never edits `project.godot`. Tell the person to set Project Settings > Rendering > Textures > Canvas Textures > Default Texture Filter to Nearest.

## Usage before a replacement

A `pick` that replaces an asset's version lists, in its confirmation (`details.usage` and the summary), every `.tscn` and `.tres` in the preset's `project` that refers to the asset's media by `res://` path or by the UID in its `.import`, with each file, line and node or property that uses it. References that resolve to nothing are marked `UNRESOLVED`, and binary or unreadable scenes and resources `UNREADABLE`. The scan only reads the project. Its cache lives in `<stateDir>/cache/usage/` and is dropped on a file edit or a new Git revision.

## What comes back

- The resource, and the `.import` of each strip or atlas the project had none for, written by core with the media. An existing `.import` is never touched; a replaced resource keeps its UID.
- Any `ERROR` line from Godot (`ERROR:`, `SCRIPT ERROR:`, `SHADER ERROR:` or any other type), a Godot that is not 4.7.2-stable, a resource that does not load back, or a missing result fails the hand-off with exit 6 `handoff_check_failed`, whatever Godot's exit code, and nothing is written. Read the problems: they quote Godot's lines.
- An option that puts the resource, a strip or the atlas outside the Godot project exits 2 `invalid_input`.

## Check the project

Run `assetgrove doctor --profile profile.json --target .` before a hand-off or when Godot reports a missing UID, a tracked `.godot/` cache or text it cannot parse. It is read-only and needs no Godot. Each finding of the three presets has an exact path (and line), the problem and a correction for the developer to make: `orphan-uid` and `duplicate-uid` (sidecars, `.import` files and `[ext_resource]` UIDs), `tracked-engine-cache`, and `lfs-text-resource` (a `.import`, `.uid`, `.tres`, `.tscn`, `.gd`, `.gdshader` or `project.godot` stored in Git LFS). Never apply a correction yourself without the developer; the doctor never edits `project.godot` or `.gitattributes`.
