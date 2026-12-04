# Four-legged rigs and walks (draft)

Two draft skeleton templates, each with a walk gait:

| Example                                                                                             | Fits                                                                                                                           | Feet        |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| `quadruped-template.json`, `walk.json`, `profile-fragment.json`                                     | a short-legged, low-slung animal that puts its whole hind foot down, such as a small burrowing or climbing mammal              | plantigrade |
| `quadruped-digitigrade-template.json`, `walk-digitigrade.json`, `profile-fragment-digitigrade.json` | a long-legged animal that stands and walks on its toes, with a raised hock and wrist, such as a hound-like or deer-like animal | digitigrade |

Pick by how the animal stands: if its heel and wrist are off the ground at rest, use the digitigrade example. The plantigrade template on such an animal lays its raised feet flat, which takes its wrists and ankles outside their stance ranges.

## The plantigrade example

A draft skeleton template and walk gait for a plantigrade four-legged character, drafted from a small mammal's anatomy. Its numbers are set so the generated walk on one generated model passes every QA check. Treat every number as a starting point for your own character.

The walk is plantigrade: the whole hind foot goes down, the front paws land flat like hands and curl down at the wrist in the swing. The back is hunched with the rump higher than the shoulders, the head is low, and the tail hangs low and sways with the hips. The steps are short and quick, and the feet stay planted in stance.

### Files

- `quadruped-template.json`: the skeleton template (joints, limits, four plantigrade feet).
- `walk.json`: the walk gait profile.
- `profile-fragment.json`: the `model3d` additions a target profile needs. It names the template by a path relative to the profile.

### Conventions

- Rest positions are fractions of body length, where body length is the whole front-to-back extent including the tail. The frame is +z forward, +y up, +x the animal's left. The origin is at the ground, on the body's midline, at the bounds' centre on z. The nose is near z = +0.5 and the tail tip near z = -0.5. The left and right legs mirror each other.
- Limits are degrees of local rotation from rest, as X-Y-Z Euler angles. A positive x rotation is a right-hand rotation about +x (the animal's left axis), which pitches a forward-pointing bone down. So positive x on a wrist curls the paw down (flexion), and negative x extends it. Positive x on the neck lowers the head.
- Weight-bearing wrists and ankles have `stanceLimits`. A wrist may flex at most 30° in stance, so it never folds. It may extend to -55°, because the paw stays flat while the forearm passes over it. Ankles are held to [-40, 35]°. Both are held to ±15° of yaw and roll in stance. The full `limits` let the wrist flex to 80° in the swing.
- The knee and elbow allow ±20° of yaw and roll, because a fitted leg's hinge axis is not exactly the animal's left axis.
- In the gait, positive `backArchDeg` hunches the back, positive `headPitchDeg` lowers the head, positive `tailPitchDeg` lowers the tail, and `hipHeightRatio` above 1 raises the rump. The footfall is the lateral-sequence walk.
- The template has `ear_l` and `ear_r`, parented to the head, so the ears ride rigidly on the head when it pitches down.

## The digitigrade example

A draft skeleton template and walk gait for a long-legged four-legged character that stands on its toes, drafted from a generated, made-up hound-like animal about 0.65 m high. Its numbers are set so the generated walk on that model passes every QA check. Treat every number as a starting point for your own character.

- The legs are long: hips and shoulders stand at about 0.44 of the body length, which includes the tail. The hind ankle (the hock) rests high, at 0.15, behind the knee and the toe; the front wrist rests just above the ground. Each foot's `toe` (or `paw`) is the ground contact, and every foot has `plantigrade: false`, so the foot is not laid flat in stance.
- The elbow rests behind the line from shoulder to wrist and the knee ahead of the line from hip to hock, so each leg bends the way the animal's does. A front leg drawn nearly straight leaves its bend plane loose, and the walk then rolls the shoulder and elbow past their ±25° and ±20°.
- A weight-bearing ankle or wrist is held to ±30° of flex and ±15° of yaw and roll in stance: a toe-walking foot keeps its angle to the shin, and only turns as the leg passes over it.
- The walk is longer and slower than the plantigrade one: 0.36 body lengths a stride at 0.45 body lengths a second, a 0.8 s cycle, with a 0.62 duty factor, a level back and a hanging tail (`tailPitchDeg` 40).
- The frame, axes and limit conventions are the plantigrade example's, above.

Use `profile-fragment-digitigrade.json` as the profile fragment, the same way.

## Applying it to a model

Merge the `model3d` fragment from `profile-fragment.json` into your target profile. Place `quadruped-template.json` so the template path resolves relative to that profile. Add `"reference": "<dir of frames>"` to the walk gait (relative to the profile) for a side-by-side with reference frames. Then run:

    npx assetgrove rig --model model.glb --provenance provenance.json --spec character-3d.json --profile profile.json

## Known limits

A deeper hunch (`backArchDeg` 24 to 26, `headPitchDeg` 30 to 32) pushes the stance wrist's yaw just past ±15° and fails joint-limit QA.
