---
name: assetgrove-godot
description: Load when an Assetgrove target is a Godot project and its hand-off should give it Godot resources (a SpriteFrames of every animation family, a TileSet of any tile sheet, imported or generated, the import of any .glb (a character-3d or prop-3d model included), sound effects, ambience loops and music as WAV or Ogg with their loop points and tempo). Needs the optional @clockgrove/assetgrove-godot package listed in the developer settings; covers the godot:sprite-frames, godot:tile-set, godot:gltf and godot:audio presets, their options, the Godot run's approval, setup and its exit codes.
---

# Assetgrove for Godot

`@clockgrove/assetgrove-godot` loads only once a person lists it under `extensions` in the developer settings. It adds the hand-off presets `godot:sprite-frames`, `godot:tile-set`, `godot:gltf` and `godot:audio`. A pinned Godot 4.7.2, run headless, builds everything they write.

For the whole workflow on a synthetic game, point the person to the launch guide: https://github.com/clockgrove/assetgrove/blob/main/docs/launch-guide.md

## Set it up

- `assetgrove extensions setup godot` uses the Godot at `extensionSettings["@clockgrove/assetgrove-godot"].godot` when set, without running it. Every hand-off then fails unless that Godot is 4.7.2-stable.
- Otherwise setup downloads Godot 4.7.2 for this system, checks its SHA512 and returns its path under `godot`. Setup writes no settings: a person puts that path in the setting.
- Each hand-off runs Godot as the tool `godot:engine`. Headless settings need the run's hash in `commands.approved` (kind `tool`); attended, a person approves it once. The approval holds for every asset while Godot and the pack's script are unchanged. A refused run exits 8 `confirmation_required` with the hash.
- Each run gives Godot a temporary config, data and cache folder, removed afterwards.

## Choose the presets

A `handoff` entry may name the `kinds` it hands off. One without `kinds` hands off every kind its preset supports:

| Preset                | Supports                                       |
| --------------------- | ---------------------------------------------- |
| `godot:sprite-frames` | Strip kinds (`sprite-strip`)                   |
| `godot:tile-set`      | Any `tiles:*` kind                             |
| `godot:gltf`          | Kinds whose media is a model (`character-3d`, `prop-3d`) |
| `godot:audio`         | Audio kinds (`sfx`, `ambience`, `music`)       |

A kind no entry applies to exits 2 `invalid_input`. When only presets for every kind (`manifest`) run, the result lists a warning under `handoffWarnings` for each Godot preset that skipped the kind.

Every preset takes `project`: the Godot project's folder relative to the target (default the target itself). Anything a preset writes outside it exits 2.

## Hand off animation strips

```json
{
  "handoff": [
    { "preset": "manifest" },
    { "preset": "godot:sprite-frames", "options": { "resource": "characters/{assetId}.tres" } }
  ]
}
```

- `resource`: the SpriteFrames, `{assetId}` replaced, ending in `.tres` (default `{assetId}.tres`).
- `loop`: whether animations loop (default true).
- `import`: Godot texture import options by their `.import` key (default `{}`), such as `{ "compress/mode": 0, "mipmaps/generate": false }` for pixel art. They apply only to a strip with no `.import` yet. Godot reads each back; a value it does not keep exits 6.

One SpriteFrames per asset holds every family handed off so far: `write-families` of `attack` after `idle` and `walk` gives all three. A spec with no `animationFamily` exits 2.

- An animation is named after its family, or `<action>_<facing>` (`walk_north`) when the family has both. Two families giving one name exit 2.
- Frame size and frame time are the spec's (or an imported strip's family's) `frames` when stated, else the profile's. Speed is 1000 / `durationMs` frames per second, 10 without one.
- Each frame is an `AtlasTexture` region `Rect2(i * width, 0, width, height)` of its strip.

**Merging.** An existing resource is loaded and merged into. The preset owns the animations named after handed-off families and never removes one. Every other animation, property and metadata key stays. It records what it wrote under the metadata `assetgrove_godot`: per animation, texture, frame count, frame size, speed and loop.

**Conflicts.** A family animation whose speed, loop, frame count or frame regions differ from that record is a conflict. The hand-off exits 6 `handoff_check_failed` with one problem per conflict, each starting `conflict:`, and writes nothing. Tell the person to rename the edited animation in Godot to keep it, or delete it to take the preset's.

**Refused resources.** An existing resource that carries a script, or references a script, a native library or a binary `.res` or `.scn`, exits 2 before Godot runs. Godot's editor would run its code on load. This holds for every preset that loads an existing resource.

## Hand off a tile set

`godot:tile-set` hands off any tile sheet as a Godot `TileSet`: an asset whose record carries `output.fields.layout` and `output.fields.grid` (`cellWidth`, `cellHeight`, `columns`, `rows`, `margin`, `spacing`). A layout is any name. Options: `project`, `resource` (default `{assetId}.tres`) and `import` (a new atlas only).

```json
{ "preset": "godot:tile-set", "options": { "resource": "tiles/{assetId}.tres" } }
```

**Grid.** The atlas source's region size is the cell size (cells need not be square), its margins the grid's margin, its separation the spacing. The atlas must be exactly `2 × margin + columns × cellWidth + (columns − 1) × spacing` wide, likewise high. A bad grid or no layout exits 2.

**Terrain.** A record with `output.fields.autotile` gets one terrain set between the spec's `fields.terrains`: terrain 0 the lower, 1 the upper. `autotile` holds `mode` and, per cell, `cell` (`r<row>c<column>`), centre `terrain` (0 or 1) and `peering` bits. A malformed `autotile` exits 2. A record without it (`none`) gets plain tiles. Modes map as:

- `corners`: Match Corners (`nw ne sw se`);
- `sides`: Match Sides (`n e s w`);
- `corners-and-sides`: Match Corners and Sides (all eight).

A `corner-16` record without `autotile` is read as the corner-16 table of 4 × 4 tiles. Tile `i` sits at column `i % 4`, row `floor(i / 4)`. Its corner bits, NW 1, NE 2, SW 4 and SE 8, are set where the corner is the upper terrain. Its centre is upper only when all four corners are. Without a grid its cells are its `output.fields.tileSize`, else the profile's `kinds["tiles:terrain"].tileSize`.

**Animated tiles.** `output.fields.animations` (`[{ "frames": ["r0c0", "r0c1"], "durationMs": 150 }]`) make one animated tile each on the first frame cell, with no tile on the other frame cells. Frames must run as Godot lays them: left to right along a row, or wrapping onto the rows below at one width (one: a column). Anything else, or animations on a sheet with terrain data, exits 2.

**An existing TileSet.** Only the atlas source whose texture is the asset's atlas changes (a new one at the next source id when there is none). Its texture, region size, margins, separation and tiles change; a missing tile is created. Every other source, terrain set, physics, navigation and custom-data layer, alternative tile and the `tile_size` stay.

- The preset never removes a tile. An owned tile outside the sheet's cells (a smaller grid, say) is a `conflict:`, and nothing is written.
- Only a tile the sheet declares animated has its animation changed. A plain tile from an earlier hand-off on a new animation's later frame cell is a `conflict:`: delete it in Godot's TileSet editor and hand off again. An animated tile the sheet now declares plain is a `conflict:`: set its frame count to 1 in Godot and hand off again.
- The owned tiles use the first of these terrain sets:
  1. the set in the mode they already use;
  2. a set in that mode whose terrains 0 and 1 are named after the lower and upper terrains;
  3. a new set added after the developer's.
- A developer's terrain sets are never changed, and never reused for terrains they do not name.

**Cell labels.** A sheet with `fields.cellLabels` (cells by `r<row>c<column>`: an imported sheet's from its spec, a generated sheet's as confirmed with `pick --labels`) gets:

- custom data layers `kind` (string), `walkable` (bool) and `draw` (string, `above` or `below`) on every owned tile, empty for an unlabelled one;
- on a physics layer of the preset's own, one whole-cell polygon on each tile that is not walkable. The layer is added after the TileSet's others, and its physics material carries the metadata `assetgrove_godot_labels`, so a later hand-off finds it however Godot renumbers it.

The TileSet's metadata `assetgrove_godot_labels` records the layers the preset added and the tiles it blocked per sheet source. A `kind`, `walkable` or `draw` layer the preset did not add, one of its own given another type, or its physics layer holding other polygons, is a `conflict:`. A label outside the grid exits 2. A re-hand-off without labels clears the earlier ones. `draw` is data only: `z_index` is left alone.

**Check.** Godot reloads the TileSet and checks it against the input: region size, margins and separation, a tile at every cell with its frames, and each tile's terrain set, centre and peering bits. A failure exits 6, naming the tile and, for a wrong bit, the neighbour.

## Hand off a 3D model

`godot:gltf` hands off a `.glb`: `output.mediaType` `model/gltf-binary`, or a media path ending in `.glb`. Anything else exits 2. It writes no `.tscn`.

```json
{
  "preset": "godot:gltf",
  "options": {
    "project": "game",
    "import": { "nodes/root_type": "CharacterBody3D", "animation/import": true }
  }
}
```

- `import`: Godot scene import options by their `.import` key, string, number or boolean (an integral number becomes an int). They apply to a new source's `.import` only; an existing `.import` keeps its options and UID.
- Godot imports the `.glb` in scratch. The hand-off exits 6 `handoff_check_failed` and writes nothing on:
  - a load error or any `ERROR` line;
  - a missing declared animation;
  - no `Skeleton3D` with the declared joint count (none for an unskinned `.glb`);
  - more `MeshInstance3D` meshes than the glTF nodes with a mesh.
- Declared animations are `output.clips[].name` and joints `output.bones`, when given. Otherwise, or when `model3d.handoff.clipFields` drops `name`, they come from the file through `GLTFDocument`.
- Core writes the `.glb`; the preset returns only a new `.import`.

## Hand off audio

`godot:audio` hands off an `sfx`, `ambience` or `music` version whose media is a WAV; anything else exits 2.

```json
{ "preset": "godot:audio", "options": { "project": "game" } }
```

- **WAV is the default.** The delivered WAV is the picked master. A loop carries its loop points in the RIFF `smpl` chunk (start 0, end the loop length), which Godot reads with its default loop mode, Detect From WAV. The preset writes no WAV `.import`.
- **Godot compresses WAV lossily by default.** Its WAV importer applies QOA (`compress/mode`). Tell the person to pick PCM in the import dock when they want the master's exact samples.
- **Ogg on request.** `"format": "ogg"` delivers the Ogg Vorbis rendition (`quality` −1 to 10, default 5). It goes to `ogg` (`{assetId}` replaced; default beside the WAV). Its AI mark is in Vorbis comments, and its C2PA sidecar is `<stem>.c2pa`. Core still writes the WAV where the profile's layout says; only the Ogg must be inside the project. A new Ogg `.import` gets:
  - `loop` and `loop_offset` 0 for a loop, `loop=false` otherwise;
  - `bpm`, `beat_count` (bars × beats per bar) and `bar_beats` for a music loop;
  - any `import` options.
- **Variant sets.** Each member (an `sfx` with `subject` and `variant`) joins one `AudioStreamRandomizer` per subject at `randomizer` (`{subject}` replaced; default `{subject}.tres` beside the stream). Godot replaces the member's stream or adds it at weight 1, keeps the others and their weights, orders them by path, and keeps the resource's UID.
- **Layer sets.** A picked stem edit of a music track (same frame count as its parent) joins one `AudioStreamSynchronized` per set at `layers` (`{root}` replaced; default `{root}.layers.tres` beside the root's stream): every member's stream (WAV, or Ogg with `format: "ogg"`), at 0 dB, in the hand-off's order (root first), UID kept. An existing file there that is not an `AudioStreamSynchronized` is refused, never overwritten.
- **Check.** It reads the WAV's `smpl` loop back. It exits 6, naming the file and setting, when the project's existing `.import` disagrees with the version. It compares an Ogg's `loop`, `loop_offset`, `bpm`, `beat_count` and `bar_beats`, and a WAV's `edit/loop_mode`, `edit/loop_begin` and `edit/loop_end`. Tell the person to fix that setting in Godot's import dock, or delete the `.import` and hand off again.

## Pixel art and the texture filter

Godot 4 sets the texture filter in the project (`rendering/textures/canvas_textures/default_texture_filter`), not per file. For a pixel-art profile (`style.edges` `crisp` with `style.color.rule` `palette`), `godot:sprite-frames` and `godot:tile-set` warn under `handoff[i].warnings` when the filter is not Nearest (`0`), unset included. The hand-off still succeeds, and the pack never edits `project.godot`. Tell the person to set Project Settings > Rendering > Textures > Canvas Textures > Default Texture Filter to Nearest.

## Usage before a replacement

A `pick` that replaces an asset's version lists, in its confirmation (`details.usage` and the summary), every `.tscn` and `.tres` in the preset's `project` that refers to the asset's media. A reference counts by `res://` path or by the UID in the media's `.import`, in an `[ext_resource]` line or a quoted value. Each gives its file, line and node or property. Only direct references are listed. Unresolved references are marked `UNRESOLVED`, binary or unreadable files `UNREADABLE`. The scan only reads the project; its cache in `<stateDir>/cache/usage/` is dropped on a file edit or a new Git `HEAD`.

## What comes back

- The resource, and the `.import` of each source the project had none for, written by core with the media. An existing `.import` is never touched; a replaced resource keeps its UID.
- The hand-off exits 6 `handoff_check_failed` and writes nothing on any of these, even when Godot exits 0:
  - any `ERROR` line from Godot (`ERROR:`, `SCRIPT ERROR:`, `SHADER ERROR:` or any other type);
  - a Godot that is not 4.7.2-stable;
  - a resource that does not load back, or a missing result.
- A non-zero exit from Godot fails it too. The problems quote Godot's lines.
- An option that puts a file outside the Godot project exits 2 `invalid_input`.

## Check the project

Run `assetgrove doctor --profile profile.json --target .` before a hand-off, or when Godot reports a missing UID, a tracked `.godot/` cache or text it cannot parse. It is read-only and needs no Godot. Each of the four presets checks its `project`; each finding has a path (and line), the problem and a correction:

- `orphan-uid`: a `.uid` or `.import` whose source is missing, or an `[ext_resource]` UID no file defines.
- `duplicate-uid`: one UID in several files; for a `.import`, the fix removes its `uid=` line and reimports.
- `tracked-engine-cache`: Git tracks `.godot/`; the fix is `git rm -r --cached` and a `.gitignore` line.
- `lfs-text-resource`: a `.import`, `.uid`, `.tres`, `.tscn`, `.gd`, `.gdshader` or `project.godot` in Git LFS; the fix is a `-filter -diff -merge text` line in the file's folder's `.gitattributes` and `git add --renormalize`.

Never apply a correction without the developer. The doctor never edits `project.godot` or `.gitattributes`.
