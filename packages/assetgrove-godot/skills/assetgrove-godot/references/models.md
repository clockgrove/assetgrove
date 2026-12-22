# 3D models: `godot:gltf`

Read this to hand a `.glb` off to Godot.

`godot:gltf` hands off a `.glb`: `output.mediaType` `model/gltf-binary`, or a media path ending in `.glb`. Anything else exits 2. It writes no `.tscn`.

## Options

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
