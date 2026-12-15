# A 3D character in a Three.js scene

A picked `character-3d` is one binary glTF (`.glb`) that Three.js's `GLTFLoader` loads as written. This page takes it from the game's library into a scene, in order: find the files, ask the developer, load the model, play a clip by its animation family, and loop only the clips flagged to loop. A `prop-3d` loads the same way and has no clips.

The sample set has a [runnable page](#the-example-page) that does all of it.

## 1. Find what the pick wrote

| File                            | Where                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------- |
| The model                       | The target profile's `layout.media`, such as `assets/source/robot/robot.glb`.   |
| The manifest                    | `layout.manifest`, such as `assets/manifests/robot.json`.                       |
| Card, provenance, review record | Beside the model: `robot.md`, `robot.glb.provenance.json`, `robot.review.json`. |

The profile is `<game>/.assetgrove/profile.json` unless `pick` was given another. Its `manifest` template names the manifest's fields, so read the names there. The value written from `{{output.path}}` is the model's path from the game's root.

The manifest holds only what its template names. A Three.js game reads these three, under any names; the sample set's are:

```json
"source": { "path": "{{output.path}}" },
"bounds": "{{output.bounds}}",
"clips": "{{output.clips}}"
```

Add `"missingClips": "{{output.missingClips?}}"` to list the families that were asked for and not made. A template changed after `stage` applies at the next `pick`, with no new stage ([the profile at pick](characters-3d.md#the-profile-at-pick)).

Whether a person approved the asset is the card's `state`. The manifest's review field stays pending. Read the state as `asset.state` from `assetgrove ls asset://<game>/<assetId>/ --json`.

## 2. Ask before changing the game

Ask the developer before adding a file or a dependency to their repository. That covers `three` when the game lacks it, a copy of the model in another folder, and any new module. `GLTFLoader` ships inside `three` (`three/addons`), so a game that has `three` needs no other package.

Ask too how the game serves files. The model sits with its card, provenance and review record, and a folder published whole publishes those records. Serve or bundle the `.glb`, and the manifest when the game reads it at run time.

## 3. Load it and play a clip

```js
import { AnimationClip, AnimationMixer, LoopOnce, LoopRepeat } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

// Paths here are from the game's root, as the manifest gives the model's.
const manifest = await (await fetch("assets/manifests/robot.json")).json();
const gltf = await new GLTFLoader().loadAsync(manifest.source.path);
scene.add(gltf.scene);
const mixer = new AnimationMixer(gltf.scene);

function playClip(family) {
  const clip = AnimationClip.findByName(gltf.animations, family);
  if (!clip) throw new Error(`the model has no "${family}" clip`);
  const listed = manifest.clips.find((c) => c.name === family);
  const loop = listed ? listed.loop : clip.userData.loop; // the manifest, else the file
  const action = mixer.clipAction(clip);
  action.setLoop(loop ? LoopRepeat : LoopOnce, loop ? Infinity : 1);
  action.clampWhenFinished = !loop; // a one-shot holds its last pose
  return action.reset().play();
}

playClip("walk");
// Every frame: mixer.update(secondsSinceLastFrame);
```

The example page's module, [`character.js`](examples/sample-set/threejs/character.js), makes the same calls. `test/release/threejs-guide.test.ts` runs that module on a four-legged character handed off by `rig` and `pick`, with a looping `idle` and `walk` and a one-shot, and on the sample set's robot where Git LFS has fetched it.

## What the model is

- **Units and placement.** Metres, +y up. It stands on y = 0, centred on x and z, scaled to the spec's `heightM` when the spec gives one. `bounds` is its box, `{ min, max }`, in metres. Add the loaded scene as it is, with no scaling, turning or re-centring.
- **Facing.** Its front faces the profile's `model3d.forward`, `+z` unless set. With `+z`, `Object3D.lookAt` turns the front toward its target.
- **Clips.** One per family in the spec's `clips`, named exactly the family (`idle`, `walk`). Each manifest clip is `{ name, durationMs, loop }`.
- **Loop flags.** glTF has no loop flag, so each animation carries `extras.loop`. `GLTFLoader` copies it to the clip's `userData.loop`. The manifest's `loop` is the same value.
- **A generated walk** ([shared rig](characters-3d.md#shared-rig-and-generated-gait)) stays in place. Its manifest clip adds `speedMps`, the ground speed that keeps its feet planted.
- **Colour.** `GLTFLoader` sets each texture's colour space. Set none yourself.

## Mistakes that happen

- **A one-shot that never stops.** Three.js repeats every clip unless told otherwise. Set the loop mode from the flag, as above.
- **A clip that is not there.** A family Assetgrove could not make is left out, never faked, and the pick still succeeds. `AnimationClip.findByName` then finds nothing. Check the manifest's `clips`, or `gltf.animations`, before tying a family to game logic.
- **Scaling the model again.** It is already in metres. Size the scene around `bounds`.
- **A Git LFS pointer served as the model.** `pick` requires that Git sends media to LFS. A checkout or deploy without LFS then holds a three-line text file in place of the `.glb`, and `GLTFLoader` rejects it with a `SyntaxError`. Fetch LFS in the build: `git lfs pull`, or `lfs: true` in `actions/checkout`.
- **A compressed model and a bare loader.** When the profile sets `model3d.handoff.meshopt` or `ktx2`, the loader needs `setMeshoptDecoder` and `setKTX2Loader` ([compression](characters-3d.md#compression)).

## The example page

[`examples/sample-set/threejs/index.html`](examples/sample-set/threejs/index.html) reads the [sample set](examples/sample-set/README.md)'s robot from its manifest and plays its looping `walk`. It takes Three.js from a CDN at a pinned version, so it needs a network connection and no install. The sample set's media is in Git LFS:

```sh
git clone https://github.com/clockgrove/assetgrove.git
cd assetgrove
git lfs pull -I "docs/examples/sample-set/**"
python3 -m http.server --directory docs/examples/sample-set 8000
```

Open <http://localhost:8000/threejs/>. Any static file server works in place of Python's. A browser does not run the page from disk (`file:`).

`node scripts/three-load.ts <dir>`, run in a clone, checks that every file of a hand-off directory loads in Three.js ([handoff.md](handoff.md#threejs)).
