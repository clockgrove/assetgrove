# Four-legged rigs and walks

Two skeleton templates for four-legged characters, each with a walk gait. They ship in the `@clockgrove/assetgrove` package, so a target profile names them and copies no file. The fields are described in [characters-3d.md](https://github.com/clockgrove/assetgrove/blob/main/docs/characters-3d.md#shared-rig-and-generated-gait).

| `model3d.rig.template`             | `model3d.gaits.walk`                    | Feet        | Fits                                                                      |
| ---------------------------------- | --------------------------------------- | ----------- | ------------------------------------------------------------------------- |
| `assetgrove:quadruped-plantigrade` | `assetgrove:quadruped-plantigrade-walk` | plantigrade | a short-legged, low-slung animal that puts its whole foot down            |
| `assetgrove:quadruped-digitigrade` | `assetgrove:quadruped-digitigrade-walk` | digitigrade | a long-legged animal that walks on its toes, with a raised hock and wrist |

Pick by how the animal stands at rest: if its heels and wrists are off the ground, use the digitigrade pair. The plantigrade template lays raised feet flat, which takes the wrists and ankles outside their stance limits.

`assetgrove:<name>` is the file `templates/<name>.json` or `gaits/<name>.json` in this directory. Any other name exits 2, listing the shipped ones.

## Shared conventions

- Each template has 30 joints. The body has a pelvis, three `spine` joints, neck, head, nose, two ears and a four-joint tail with its tip. Each leg has hip or shoulder, knee or elbow, ankle or wrist, and toe or paw. The left and right legs mirror each other.
- Rest positions are in body lengths, tail included. +z is forward, +y up, +x the animal's left. The nose is near z = +0.5 and the tail tip near z = -0.5.
- A positive x rotation pitches a forward-pointing bone down: on a wrist it curls the paw down, on the neck it lowers the head.
- Knees and elbows allow ±20° of yaw and roll, since a fitted leg's hinge is not exactly on the x axis.
- `ear_l` and `ear_r` are parented to the head, so they ride with it.
- Both walks use the lateral-sequence footfall: `hind_l`, `fore_l`, `hind_r`, `fore_r`.

## The plantigrade files

- Hips stand at 0.25 body lengths and shoulders at 0.22. Every foot has `plantigrade: true`, so the whole foot goes down in stance.
- In stance a wrist may flex to 30° and extend to -55°; an ankle stays within -40° to 35°. Both stay within ±15° of yaw and roll. In the swing a wrist may flex to 80°.
- The walk hunches the back (`backArchDeg` 22), carries the rump high (`hipHeightRatio` 1.1) and holds the head and tail low. Its steps are short and quick: 0.26 body lengths a stride at 0.35 a second.
- A deeper hunch (`backArchDeg` 24 to 26, `headPitchDeg` 30 to 32) pushes the stance wrist's yaw past ±15° and fails `joint-limits-walk`.

## The digitigrade files

- Hips and shoulders stand at about 0.44 body lengths. The hock rests at 0.15, behind the knee and the toe; the front wrist rests just above the ground. Every foot has `plantigrade: false`, so its `toe` or `paw` is the ground contact.
- The elbow rests behind the shoulder-to-wrist line and the knee ahead of the hip-to-hock line, so each leg bends the way the animal's does. A front leg drawn nearly straight loosens its bend plane, and the walk rolls the shoulder and elbow past their limits.
- In stance an ankle or wrist stays within ±30° of flex and ±15° of yaw and roll. So a toe-walking foot keeps its angle to the shin.
- The walk is longer and slower: 0.36 body lengths a stride at 0.45 a second, a 0.8 s cycle. It has a 0.62 duty factor, a nearly level back and a hanging tail (`tailPitchDeg` 40).

## Applying it to a model

Name a pair in your target profile's `model3d`:

```json
"rig": { "template": "assetgrove:quadruped-digitigrade", "kind": "quadruped" },
"gaits": { "walk": "assetgrove:quadruped-digitigrade-walk" }
```

Then run:

```sh
npx assetgrove rig --model model.glb --provenance provenance.json --spec character-3d.json --profile profile.json
```

Treat every number as a starting point for your own character:

- To tune a walk, put the walk file's fields in the profile in place of its name and change them. To compare against reference frames, add `"reference": "<dir of frames>"` there, relative to the profile.
- To change a template, copy its file beside the profile and name it by path.

A release may change a shipped file. Each model's provenance records the sha256 of the template and of each gait it was rigged with.
