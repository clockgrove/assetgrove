# Godot pack

## Godot builds the Godot pack's resources in its headless editor

Godot's exit codes do not report import errors, and a hand-written `.tres` with a wrong UID breaks silently. So `@clockgrove/assetgrove-godot` writes no Godot resource itself: Godot 4.7.2 builds each one with its API and loads it back.

- **The editor.** Godot writes a UID into `ext_resource` lines only through its editor's file system. So the pack's script is an editor plugin of a scratch project, run as `godot --headless --editor`. The project and plugin files follow `--`, so their bytes enter the approval hash.
- **The game only as data.** The scratch project is the pack's own `project.godot`, never the game's, which can name autoloads and plugins. Strips, existing `.import` files and resource UIDs reach it as data.
- **Errors by output.** An `ERROR` line or a failed build result ends the hand-off immediately (exit 6 `handoff_check_failed`). Godot can stop without either and succeed on a second try. Only when both the result file and error lines are absent does the pack repeat the same build once in fresh scratch. If that fails, the error reports both attempts, the second exit code and the end of the second run’s output.
- An existing `.import` is never returned, so it is never touched.
- **Libraries.** The setup unpacks Godot's release zip with `fflate`. The Godot text lines the pack reads are parsed with small regular expressions: no maintained JavaScript library reads Godot's text formats.

## The Godot pack sets new 2D files' import options and warns of a linear texture filter

A pixel-art game wants sprites imported lossless, without mipmaps, and filtered nearest-neighbour. Godot keeps the first two per file in `.import` and the filter in `project.godot`.

- `godot:sprite-frames` and `godot:tile-set` take `import`, as `godot:gltf` does. The build script sets those options on each new source's `.import` through `ConfigFile` and reimports it.
- The pack never writes `project.godot`. For a pixel-art profile (`style.edges` `crisp`, `style.color.rule` `palette`), a filter other than Nearest is a warning under `handoff[i].warnings`.

## The Godot pack merges into the developer's SpriteFrames and refuses overwriting their edits

A developer keeps working on a handed-off SpriteFrames: new animations, scenes, retimed frames. A new export must keep that and never silently undo an edit.

- **The existing resource reaches scratch as data**, with every file it references, and the build script merges into it. Scenes and `.import` files are never returned.
- **The project's code never runs.** Godot's editor runs a resource's tool script on load. So the pack first reads the resource and each text resource it references, and refuses (exit 2) any script resource or `script` property. References reach scratch only from an allow-list of images and `tres`/`tscn` text resources; anything else, including binary `.res` or `.scn`, is refused.
- **The merge.** The preset owns the animations named after the families handed off; everything else is the developer's.
- **The record.** The resource's metadata `assetgrove_godot` holds each family animation's texture, frame count, frame size, speed and loop.
- **A conflict** is a family animation whose speed, loop, frame count or frames differ from the record. It fails the hand-off (exit 6 `handoff_check_failed`, a problem starting `conflict:`), and nothing is written. To keep the edit, rename the animation; to take the preset's, delete it.

## The Godot pack shows where scenes and resources use an asset before it is replaced

Replacing an asset's media changes every scene and resource that refers to it, so `pick`'s confirmation shows which.

- The pack's presets implement `usage`. Audio uses the same stream path as delivery and checks both the stream and any in-project master because a pick can replace both. It reads the asset's UID from its `.import`. It then scans the project's `.tscn` and `.tres` files as text for references by path or UID. A UID wins over a path, as in Godot. Unresolved and unreadable files are listed as such.
- The scan's cache is in `<stateDir>/cache/usage/`, never the target, reused only while a file's size, mtime and ctime hold at the same Git revision.
- Core calls `usage` only for `pick`'s replacement preview, outside the digest. A `usage` that throws shows as unknown and never stops the pick.
