// The calls docs/threejs.md shows. index.html runs them in a browser and
// test/release/threejs-guide.test.ts in Node.
import { AnimationClip, AnimationMixer, LoopOnce, LoopRepeat } from "three";

/** Loads a handed-off `.glb` with a `GLTFLoader`. Add `scene` to yours as it is. */
export async function loadCharacter(loader, url) {
  const gltf = await loader.loadAsync(url);
  return { scene: gltf.scene, clips: gltf.animations, mixer: new AnimationMixer(gltf.scene) };
}

/** Plays the clip named for an animation family, repeating only when its loop flag is set. */
export function playClip(character, family, manifestClips = []) {
  const clip = AnimationClip.findByName(character.clips, family);
  if (!clip) throw new Error(`the model has no "${family}" clip`);
  const listed = manifestClips.find((c) => c.name === family);
  const loop = listed ? listed.loop : clip.userData.loop; // the manifest, else the file
  const action = character.mixer.clipAction(clip);
  action.setLoop(loop ? LoopRepeat : LoopOnce, loop ? Infinity : 1);
  action.clampWhenFinished = !loop; // a one-shot holds its last pose
  return action.reset().play();
}
