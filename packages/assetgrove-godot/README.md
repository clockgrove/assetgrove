<img src="https://media.githubusercontent.com/media/clockgrove/assetgrove/main/docs/img/icon.png" alt="Assetgrove logo" width="96">

# @clockgrove/assetgrove-godot

[![npm](https://img.shields.io/npm/v/@clockgrove/assetgrove-godot)](https://www.npmjs.com/package/@clockgrove/assetgrove-godot)
[![Downloads](https://img.shields.io/npm/dm/@clockgrove/assetgrove-godot)](https://www.npmjs.com/package/@clockgrove/assetgrove-godot)
[![CI](https://github.com/clockgrove/assetgrove/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/assetgrove/actions/workflows/ci.yml)
[![Node](https://img.shields.io/node/v/@clockgrove/assetgrove-godot)](https://www.npmjs.com/package/@clockgrove/assetgrove-godot)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/clockgrove/assetgrove/blob/main/LICENSE)

After settings approval, `extensions add godot` copies the installed pack’s `assetgrove-godot` skill into `.agents/skills` and `.claude/skills` alongside the core skills from `init`. If the person confirms in a terminal, repeat `extensions add godot` to install the skill. Repeat after updates. It replaces local edits to the packaged files.

Hand generated assets to a Godot 4 project as real Godot resources: SpriteFrames, TileSets, imported `.glb` models and sound settings, built by a pinned headless Godot.

This is a pack for [Assetgrove](https://www.npmjs.com/package/@clockgrove/assetgrove). It hands off:

- a SpriteFrames of a character's animations;
- a TileSet of a tile sheet;
- the import of a `.glb`;
- a sound's import settings and variant-set randomizer.

The pack writes no Godot resource by hand. A pinned, headless Godot 4.7.2 builds each one through its own API, saves it with `ResourceSaver` and loads it back with `ResourceLoader`. So the UIDs in a resource match the project's `.import` files.

**Pre-1.0.** This is a release candidate (`1.0.0-rc.N`, published on the `next` tag). Names and options may change before 1.0.

## Requirements

- Node 26 or later.
- `@clockgrove/assetgrove`, installed beside it (a peer dependency).
- A Godot 4 project (`project.godot`). Godot 4.7.2-stable runs every hand-off: the pack downloads it, or you name your own 4.7.2 binary.

## Quick start

In your game's repository:

```sh
npm install -D --save-exact @clockgrove/assetgrove@next @clockgrove/assetgrove-godot@next
npx assetgrove extensions add godot
```

`extensions add` lists the pack under `extensions` in the developer settings after one confirmation, then runs setup. Setup returns the Godot binary's path (`godot` in its result) but writes no settings. Every hand-off refuses (exit 2 `command_refused`) until `extensionSettings["@clockgrove/assetgrove-godot"].godot` in the developer settings holds the absolute path to that binary. So before your first hand-off, save the path there: the Godot setup downloaded, or your own 4.7.2-stable binary. By hand, list the pack and name the Godot it runs:

```json
{
  "extensions": ["@clockgrove/assetgrove-godot"],
  "extensionSettings": {
    "@clockgrove/assetgrove-godot": { "godot": "/opt/godot/Godot_v4.7.2-stable_linux.x86_64" }
  }
}
```

Then run `npx assetgrove extensions setup godot` once.

- With `godot` set, setup uses that binary without running it. Every hand-off then fails (`this is Godot …, not the pinned 4.7.2-stable`) unless it is 4.7.2-stable.
- Without it, setup downloads Godot 4.7.2 for this system from Godot's GitHub release: Linux x64 and arm64, macOS (universal), Windows x64 and arm64. It checks the SHA512 and unpacks under `<stateDir>/models/godot/4.7.2-stable/<platform>-<arch>/`.

### Claude Code and the MCP server

Register Assetgrove's MCP server in Claude Code. The command asks for your provider key without echo and writes the server's registration:

```sh
npx assetgrove keys --harness claude-code --providers vercel-ai-gateway
```

Quit and start Claude Code again. The server is `npx assetgrove mcp`; the pack's presets then work through it. Other harnesses and key rules are in the [keys guide](https://github.com/clockgrove/assetgrove/blob/main/docs/keys.md).

The [launch guide](https://github.com/clockgrove/assetgrove/blob/main/docs/launch-guide.md) walks a whole Godot workflow on a synthetic game. The pack is an independent project, not affiliated with or endorsed by the Godot Engine project or the Godot Foundation.

## What's in the box

| Part                     | What                                                                     |
| ------------------------ | ------------------------------------------------------------------------ |
| `godot:sprite-frames`    | SpriteFrames for strips (`sprite-strip`).                                |
| `godot:tile-set`         | A TileSet for kinds named `tiles:*`.                                     |
| `godot:gltf`             | Imports `.glb` models (`prop-3d`, `character-3d`).                       |
| `godot:audio`            | Imports `sfx`, `ambience` and `music`.                                   |
| `godot:engine` tool      | The Godot executable at the setting `godot`.                             |
| Usage and doctor         | A usage list before a replacement, and `npx assetgrove doctor` findings. |
| `assetgrove-godot` skill | Guidance for the agent, shipped with the pack.                           |

## One profile for a whole game

Each preset supports its own kinds (see the extension parts below), so one target profile can list all four. Each asset goes through the presets for its kind only. An entry may name its own `kinds` ([target-profile.md](https://github.com/clockgrove/assetgrove/blob/main/docs/target-profile.md#one-profile-for-a-whole-game)); here `atlas-pack` packs strips and stills but not tile sheets:

```json
{
  "handoff": [
    { "preset": "manifest" },
    { "preset": "atlas-pack", "kinds": ["sprite-strip", "still"] },
    {
      "preset": "godot:sprite-frames",
      "options": { "project": "game", "resource": "game/characters/{assetId}.tres" }
    },
    {
      "preset": "godot:tile-set",
      "options": { "project": "game", "resource": "game/tiles/{assetId}.tres" }
    },
    { "preset": "godot:gltf", "options": { "project": "game" } },
    { "preset": "godot:audio", "options": { "project": "game", "format": "ogg" } }
  ]
}
```

When the only presets that run for a kind are ones for every kind, such as `manifest`, the result warns under `handoffWarnings` that each Godot preset did not run.

Every preset takes `project`: the Godot project's folder (where `project.godot` is), relative to the target, default `""`. Everything a preset writes must be inside it, or the hand-off exits 2.

## The `godot:sprite-frames` preset

One SpriteFrames per asset, holding every animation family handed off so far. Handing off `attack` after `idle` and `walk` gives one resource with all three.

- An animation is named after its family, or `<action>_<facing>` (`walk_north`) when the family has both ([facing](https://github.com/clockgrove/assetgrove/blob/main/docs/animation.md#facing)). Two families that give one name exit 2.
- Each frame is an `AtlasTexture` region of the family's strip.
- Frame size and frame time are the spec's `frames` when it states them, else the profile's. Speed is `1000 / durationMs` frames per second, 10 without a duration.

| Option     | Default          | What                                                                             |
| ---------- | ---------------- | -------------------------------------------------------------------------------- |
| `project`  | `""`             | The Godot project's folder, relative to the target.                              |
| `resource` | `{assetId}.tres` | The SpriteFrames, relative to the target, `{assetId}` replaced; ends in `.tres`. |
| `loop`     | `true`           | Whether each animation loops.                                                    |
| `import`   | `{}`             | Texture import options for new strips.                                           |

### What a hand-off runs

1. The preset lays out a scratch Godot project outside the game. It holds the pack's own `project.godot` and its build script as the one editor plugin. It also holds the media, their existing `.import` files and an input file. An existing resource comes along with every file it references.
2. Core runs `godot --headless --editor -- project.godot addons/assetgrove_godot/plugin.cfg addons/assetgrove_godot/build.gd` there as the `godot:engine` [tool](https://github.com/clockgrove/assetgrove/blob/main/docs/extensions.md#tools). The names after `--` are the files whose bytes the approval hashes. One approval holds for every asset until Godot or the script changes. Headless settings need the run in `commands.approved`; attended, a person approves it once.
3. Godot imports the media, builds the resource, saves it keeping any earlier UID, and reloads it.
4. If Godot leaves no result file and prints no `ERROR` line, the pack runs the same build once more. A successful retry lets the hand-off continue. If it fails, the error says Godot ran twice and gives the second exit code and the last five nonblank lines from each output stream.

   The hand-off exits 6 `handoff_check_failed` and writes nothing when:
   - Godot prints any `ERROR` line (`ERROR:`, `SCRIPT ERROR:` and the rest);
   - the result reports a failure, such as a resource that does not load back;
   - Godot still leaves no result after the retry;
   - the final run exits non-zero.

   A zero exit code does not make it pass.
5. Core writes the resource, and the `.import` Godot made for each source that had none. An existing `.import` is never touched.

Each run points Godot's config, data and cache folders at a temporary folder that is removed afterwards. Scratch is removed too.

### Re-exports and the developer's changes

An existing SpriteFrames is merged into. The preset owns the animations named after handed-off families; every other animation and property stays. It records what it wrote in the resource's metadata `assetgrove_godot`.

When a family animation differs from that record (speed, loop, frame count or a frame's region), the hand-off exits 6 with one `conflict:` line per animation and writes nothing:

```
conflict: animation "idle": speed is 3 in characters/fern.tres, the preset wrote 10
```

To resolve it, rename the edited animation in Godot to keep it, or delete it to take the preset's. The preset never removes an animation.

An existing resource that carries or references a script, a native library, or a binary `.res` or `.scn` exits 2, because Godot's editor would run its code. The same holds for `godot:tile-set` and `godot:audio`.

## The `godot:tile-set` preset

One Godot `TileSet` per tile sheet, imported or generated: any asset whose record has `output.fields.layout` and `output.fields.grid`, the [tiles pack](https://github.com/clockgrove/assetgrove/blob/main/packages/assetgrove-tiles/README.md)'s sheet model. The TileSet comes from the record's data, so any layout name works.

| Option     | Default          | What                                                                        |
| ---------- | ---------------- | --------------------------------------------------------------------------- |
| `project`  | `""`             | The Godot project's folder, relative to the target.                         |
| `resource` | `{assetId}.tres` | The TileSet, relative to the target, `{assetId}` replaced; ends in `.tres`. |
| `import`   | `{}`             | Texture import options for a new atlas.                                     |

- **Grid.** One atlas source with a tile per cell. Its region size is the cell size, its margins the grid's margin, its separation the spacing. The atlas must be exactly the size the grid gives.
- **Terrain.** A record with `output.fields.autotile` gets one terrain set between the spec's two `fields.terrains`: terrain 0 the lower, 1 the upper. A record without it gets plain tiles.

  | `autotile.mode`     | Peering neighbours    | Godot terrain mode      |
  | ------------------- | --------------------- | ----------------------- |
  | `corners`           | `nw ne sw se`         | Match Corners           |
  | `sides`             | `n e s w`             | Match Sides             |
  | `corners-and-sides` | `n ne e se s sw w nw` | Match Corners and Sides |

- **Animated tiles.** `output.fields.animations` make one animated tile each, on its first frame cell. Frames must run as Godot lays them: along a row, or wrapping onto the rows below at one width. Animations on a sheet with terrain data exit 2.
- **Cell labels.** A sheet with `fields.cellLabels` gets custom data layers `kind`, `walkable` and `draw`, and a whole-cell collision polygon on each tile that is not walkable.
- **An existing TileSet.** Only the atlas source whose texture is the asset's atlas changes. Every other source, terrain set, layer and alternative tile stays. The preset never removes a tile: a change that would need it exits 6 with a `conflict:` and writes nothing. Resolve it in Godot, then hand off again:
  - A plain tile on a new animation's later frame cell: delete it in Godot's TileSet editor.
  - An animated tile the sheet now declares plain: set its frame count to 1.

Godot reloads the TileSet and checks the grid, every tile, its frames and its terrain bits against the input. One wrong bit fails the run, naming the tile and the neighbour. The [`assetgrove-godot` skill](https://github.com/clockgrove/assetgrove/blob/main/packages/assetgrove-godot/skills/assetgrove-godot/SKILL.md) holds the full merge, label and conflict rules.

## Import options for new 2D files

`godot:sprite-frames` and `godot:tile-set` take `import`: Godot texture import options by their `.import` key, with string, number or boolean values. A pixel-art game wants lossless compression and no mipmaps:

```json
{
  "preset": "godot:sprite-frames",
  "options": {
    "resource": "characters/{assetId}.tres",
    "import": { "compress/mode": 0, "mipmaps/generate": false }
  }
}
```

The options apply only to a strip or atlas with no `.import` yet. Godot writes them, reimports and reads each one back; a value Godot does not keep exits 6. An existing `.import` is left byte for byte.

## The texture filter warning

Godot 4 sets the texture filter in the project setting `rendering/textures/canvas_textures/default_texture_filter`. Its default, Linear, blurs pixel art.

For a pixel-art profile (`style.edges` `crisp` and `style.color.rule` `palette`), `godot:sprite-frames` and `godot:tile-set` read the game's `project.godot`. If the filter is not Nearest (`0`), including unset, the result carries a warning under `handoff[i].warnings`:

```
warning: godot:sprite-frames: project.godot leaves rendering/textures/canvas_textures/default_texture_filter at Godot's default, Linear (1); a pixel-art profile (style.edges crisp, a palette) wants Nearest (0): set it in Project Settings > Rendering > Textures > Canvas Textures > Default Texture Filter, or add textures/canvas_textures/default_texture_filter=0 under [rendering]
```

The warning never fails the hand-off. The pack never edits `project.godot`.

## The `godot:gltf` preset

Imports a `.glb`: an asset whose `output.mediaType` is `model/gltf-binary` or whose media path ends in `.glb`. Anything else exits 2. It writes no `.tscn`.

```json
{
  "preset": "godot:gltf",
  "options": { "project": "game", "import": { "nodes/root_type": "CharacterBody3D" } }
}
```

| Option    | Default | What                                                                                                            |
| --------- | ------- | --------------------------------------------------------------------------------------------------------------- |
| `project` | `""`    | The Godot project's folder, relative to the target.                                                             |
| `import`  | `{}`    | Scene import options by their `.import` key, e.g. `{ "animation/import": true }`. Applied to a new source only. |

Godot imports the `.glb` in scratch. The hand-off exits 6 and writes nothing when the scene:

- lacks an animation the asset declares;
- lacks a `Skeleton3D` with the declared joint count;
- has more meshes than declared.

Declared animations and joints are `output.clips[].name` and `output.bones` when given, else what `GLTFDocument` reads from the file. Core writes the `.glb`; the preset returns only a new `.import`.

## The `godot:audio` preset

Hands off an `sfx`, `ambience` or `music` version whose media is a WAV. Anything else exits 2.

```json
{ "preset": "godot:audio", "options": { "project": "game", "format": "ogg", "quality": 6 } }
```

| Option       | Default | What                                                                                                                                  |
| ------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `project`    | `""`    | The Godot project's folder, relative to the target.                                                                                   |
| `format`     | `"wav"` | `wav` delivers the master; `ogg` delivers its Ogg Vorbis rendition.                                                                   |
| `quality`    | 5       | The Ogg's libvorbis quality, −1 to 10.                                                                                                |
| `ogg`        | `""`    | The Ogg's path, `{assetId}` replaced, ending in `.ogg`; `""` is beside the WAV.                                                       |
| `randomizer` | `""`    | A variant set's `AudioStreamRandomizer`, `{subject}` replaced, ending in `.tres`; `""` is `{subject}.tres` beside the stream.         |
| `layers`     | `""`    | A layer set's `AudioStreamSynchronized`, `{root}` replaced, ending in `.tres`; `""` is `{root}.layers.tres` beside the root's stream. |
| `import`     | `{}`    | Further Ogg import options, applied to a new `.import` only.                                                                          |

- **WAV.** A loop carries its loop points in the WAV's `smpl` chunk, which Godot's importer reads by default. The preset writes no WAV `.import`. Godot compresses WAV with lossy QOA by default; pick PCM in the import dock to keep the master's samples.
- **Ogg.** Core writes the WAV where the profile's layout puts the media, and the Ogg with its C2PA sidecar `<stem>.c2pa`. Only the Ogg must be inside the project. A new Ogg `.import` gets `loop` and `loop_offset`, plus `bpm`, `beat_count` and `bar_beats` for a music loop.
- **Variant sets.** An `sfx` with `subject` and `variant` joins its subject's `AudioStreamRandomizer`. Godot replaces or adds the member's stream (weight 1) and keeps the others.
- **Layer sets.** A picked stem edit of a music track has the parent's frame count; the set (root first, then by asset id) becomes one `AudioStreamSynchronized` at `layers`, every member's stream (its WAV, or its Ogg with `format: "ogg"`) at 0 dB in that order, so a game brings parts in and out by volume while they play in step. Every member's hand-off writes the same resource, and Godot keeps its UID. A file already at `layers` that is not an `AudioStreamSynchronized` is refused (exit 2), never overwritten. In one `pick --batch`, the set's resource is written once, by its last member.
- **The check.** It exits 6, naming the file and setting, when the project's existing `.import` disagrees with the version's loop points or tempo.

## Usage before a replacement

Before a person confirms a `pick` that replaces an asset's version, each Godot preset lists where the project uses it. The list shows in the confirmation, the exit 8 `confirmation_required` record (`details.usage`) and `npx assetgrove confirm`.

- It reads every `.tscn` and `.tres` outside `.godot/` as text, and finds references by `res://` path or by the UID in the media's `.import`.
- For Ogg audio, the report names the delivered Ogg and includes references to both it and any in-project master WAV.
- Each reference gives its file, line and use, such as `node "Level/Player" texture`. Only direct references count.
- A reference that resolves to nothing is `UNRESOLVED`; a binary or unreadable file is `UNREADABLE`.
- The scan needs no Godot and writes nothing in the target. Its cache is `<stateDir>/cache/usage/`, reused only while a file is unchanged and Git `HEAD` is the same commit.

## The doctor

```sh
npx assetgrove doctor --profile profile.json --target .
```

Each preset checks its `project` folder. Every finding has a path (and line), the problem and a correction:

| Finding                | What it reports                                                                                           |
| ---------------------- | --------------------------------------------------------------------------------------------------------- |
| `orphan-uid`           | A `.uid` or `.import` whose source is missing, or an `[ext_resource]` UID no file of the project defines. |
| `duplicate-uid`        | One UID defined by several files; each after the first is reported.                                       |
| `tracked-engine-cache` | Git tracks files under the project's `.godot/` folder.                                                    |
| `lfs-text-resource`    | A `.import`, `.uid`, `.tres`, `.tscn`, `.gd`, `.gdshader` or `project.godot` stored in Git LFS.           |

```
game/scenes/main.tscn:3  orphan-uid
  problem: game/scenes/main.tscn line 3 references uid://oldhero, which no file of the project defines.
  correction: change uid="uid://oldhero" to uid="uid://hero1" on line 3 of game/scenes/main.tscn, or open and re-save game/scenes/main.tscn in the Godot editor
```

The doctor needs no Godot and writes nothing. The corrections are yours to make.
