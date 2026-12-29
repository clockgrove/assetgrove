# The Godot project: usage, output and hygiene

Read this to see what a replacement would touch, what a hand-off writes and fails on, or to fix a missing UID, a tracked `.godot/` cache or text Godot cannot parse.

## What uses the asset

A `pick` that replaces an asset's version lists, in its confirmation (`details.usage` and the summary), every `.tscn` and `.tres` in the preset's `project` that refers to the asset's media. For Ogg audio the report names the Ogg and also lists uses of the WAV if it is in the project. A reference counts by `res://` path or by the UID in the media's `.import`, in an `[ext_resource]` line or a quoted value. Each gives its file, line and node or property. Only direct references are listed. Unresolved references are marked `UNRESOLVED`, binary or unreadable files `UNREADABLE`. The scan only reads the project; its cache in `<stateDir>/cache/usage/` is dropped on a file edit or a new Git `HEAD`.

## What comes back

- The resource, and the `.import` of each source the project had none for, written by core with the media. An existing `.import` is never touched; a replaced resource keeps its UID.
- The hand-off exits 6 `handoff_check_failed` and writes nothing on any of these, even when Godot exits 0:
  - any `ERROR` line from Godot (`ERROR:`, `SCRIPT ERROR:`, `SHADER ERROR:` or any other type);
  - a Godot that is not 4.7.2-stable;
  - a resource that does not load back, or a missing result.
- A non-zero exit from Godot fails it too. The problems quote Godot's lines.
- An option that puts a file outside the Godot project exits 2 `invalid_input`.

Each run gives Godot a temporary config, data and cache folder, removed afterwards.

## Check the project

Run `assetgrove doctor --profile profile.json --target .` before a hand-off, or when Godot reports a missing UID, a tracked `.godot/` cache or text it cannot parse. It is read-only and needs no Godot. Each of the four presets checks its `project`; each finding has a path (and line), the problem and a correction:

- `orphan-uid`: a `.uid` or `.import` whose source is missing, or an `[ext_resource]` UID no file defines.
- `duplicate-uid`: one UID in several files; for a `.import`, the fix removes its `uid=` line and reimports.
- `tracked-engine-cache`: Git tracks `.godot/`; the fix is `git rm -r --cached` and a `.gitignore` line.
- `lfs-text-resource`: a `.import`, `.uid`, `.tres`, `.tscn`, `.gd`, `.gdshader` or `project.godot` in Git LFS; the fix is a `-filter -diff -merge text` line in the file's folder's `.gitattributes` and `git add --renormalize`.

Never apply a correction without the developer. The doctor never edits `project.godot` or `.gitattributes`.
