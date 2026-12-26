---
name: assetgrove-godot
description: Puts game assets made or imported with Assetgrove into a Godot 4 project as real Godot resources, merging with what the developer already has. Covers SpriteFrames for animation strips, a TileSet with terrain and collision for a tile sheet, imported .glb characters and props, and sounds with their loop points. Use when a game has a project.godot and someone wants sprites, a tileset, a 3D model or audio brought into Godot ("get this tileset into Godot", "set up the walk animation in my Godot game"), when a hand-off reports a conflict or a Godot error, or when imported pixel art looks blurry or a UID is missing. Needs the optional @clockgrove/assetgrove-godot pack. Not for writing GDScript or scenes, or for Godot projects that don't use Assetgrove.
license: MIT
compatibility: Needs @clockgrove/assetgrove and Node 26 or later. Every hand-off runs Godot 4.7.2-stable, which setup can download.
---

# Assetgrove for Godot

After settings approval, `extensions add godot` copies the installed pack’s `assetgrove-godot` skill into `.agents/skills` and `.claude/skills` alongside the core skills from `init`. If the person confirms in a terminal, repeat `extensions add godot` to install the skill. Repeat after updates. It replaces local edits to the packaged files.

The pack adds hand-off presets that run when a person picks an asset: `pick` or `write-families` writes the file, and the preset writes the Godot resource beside it. A pinned Godot 4.7.2, run headless, builds and checks each one. Making and picking the asset is the `assetgrove` skill's work; load it too.

## Set it up once

1. `extensions` shows whether the pack is loaded. If not, `extensions add godot` installs it, asks the person once to list it in the developer settings, and runs setup.
2. Setup returns the path of a Godot it downloaded (SHA512 checked) under `godot`. It writes no settings, so ask the person to put that path, or their own 4.7.2-stable binary's, in `extensionSettings["@clockgrove/assetgrove-godot"].godot`. Until then every hand-off exits 2 `command_refused`; with another Godot version it exits 6.
3. The first hand-off asks the person to approve running Godot, once (over the CLI, exit 8 with the hash to confirm): the approval holds for every asset while Godot and the pack's script are unchanged. Under headless settings the hash of the `godot:engine` tool run goes in `commands.approved` (kind `tool`).

`extensions setup godot` reruns setup. With the setting in place it uses that Godot without running it.

## Choose the preset

List the presets in the profile's `handoff`, after core's `manifest`. Each acts only on the kinds it supports, so one profile can list them all:

| Asset | Preset | Read for its options and rules |
| --- | --- | --- |
| Animation strips (`sprite-strip`) | `godot:sprite-frames` | [sprite-frames.md](references/sprite-frames.md) |
| Any tile sheet (`tiles:*`), made or imported | `godot:tile-set` | [tile-set.md](references/tile-set.md) |
| 3D models (`character-3d`, `prop-3d`) | `godot:gltf` | [models.md](references/models.md) |
| Sounds (`sfx`, `ambience`, `music`) | `godot:audio` | [audio.md](references/audio.md) |

```json
{
  "handoff": [
    { "preset": "manifest" },
    { "preset": "godot:sprite-frames", "options": { "resource": "characters/{assetId}.tres" } },
    { "preset": "godot:tile-set", "options": { "resource": "tiles/{assetId}.tres" } }
  ]
}
```

- `project`, on every preset, is the Godot project's folder relative to the target (default the target itself). A preset that would write outside it exits 2.
- An entry may name the `kinds` it hands off. A kind no entry applies to exits 2 `invalid_input`. When only presets for every kind (`manifest`) ran, `handoffWarnings` names each Godot preset that skipped it.
- A still picture needs no preset: Godot imports it from the library as it is.

Check the project before the first hand-off with `doctor --profile <profile.json> --target .` ([project.md](references/project.md)). It is free and needs no Godot.

## After the pick

The result has the resource, and an `.import` for each source that had none. An existing `.import` is never touched, and a replaced resource keeps its UID, so scenes keep working.

Before a pick that replaces a version, the confirmation lists every scene and resource that uses it. Tell the person when that list isn't empty ([project.md](references/project.md#what-uses-the-asset)).

## When it is refused

Exit 6 `handoff_check_failed` means nothing was written, so it is safe to fix and pick again. `error.problems` quotes Godot.

- **A `conflict:` problem:** the developer edited something the preset owns. Say what, and let them choose: keep their edit (rename or move it in Godot) or give it up (delete or reset it). Then pick again. Never settle it for them; it is their work.
- **Any `ERROR` line, a failed import or a resource that doesn't load back:** the file is wrong for Godot. Show the line. Godot's exit code alone doesn't tell, which is why the preset reads its output.
- **Exit 2 on an existing resource:** it carries or references a script, a native library or a binary `.res` or `.scn`, which Godot would run on load. The developer removes it, or names another `resource`.
- **A setting in an `.import` disagrees with a sound:** they fix it in Godot's import dock, or delete the `.import`.

## Gotchas

- **Blurry pixel art is a project setting,** not the file. Godot 4 sets the filter in Project Settings > Rendering > Textures > Canvas Textures > Default Texture Filter: ask the developer to choose Nearest. The preset warns under `handoff[i].warnings` and never edits `project.godot`.
- **Options under `import` apply only to a new source.** Once an `.import` exists, changes are made in Godot's import dock.
- **The pack writes no scenes.** It gives resources to assign to an `AnimatedSprite2D`, a `TileMapLayer` or an audio player.
- **Godot compresses WAVs by default.** For exact samples, the developer picks PCM in the import dock.

The [launch guide](https://github.com/clockgrove/assetgrove/blob/main/docs/launch-guide.md) runs the whole workflow on a synthetic game.
