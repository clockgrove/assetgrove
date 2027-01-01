# Walk a painted character in a browser

Use a side view of any person or a four-legged animal with a tail. Clothing, proportions and surface can vary, from a child in shorts to a knight in armour or a scaly lizard. Every person uses the same adult gait, including children. Every animal uses a walk measured on dogs. Check that the movement suits your figure.

For an animal, see [Walk a dog](#walk-a-dog). For a person, start with Fern's approved painting, a style bible and a target profile. If Fern already has a [picked turnaround](turnaround.md) with a side view, skip the first two commands. Otherwise inspect the generated views before choosing a candidate. Substitute the printed run directories and your candidate for the examples.

```sh
assetgrove turnaround --photo fern.png --subject fern --bible art/BIBLE.md --profile art/target-profile.json
assetgrove pick --run "$VIEWS" --candidate c1
assetgrove puppet --subject fern --bible art/BIBLE.md --profile art/target-profile.json --held lantern --dry-run
assetgrove puppet --subject fern --bible art/BIBLE.md --profile art/target-profile.json --held lantern --cap 1
```

A choice on `puppet-clean` reads the nose direction from the picture. The person faces right in the run’s `side.png`, including when the approved view faced left. Four edits lift the body, the near arm, the head with the near leg, and the whole picture with the mouth open. Omit `--held lantern` to skip the separate object edit. The forecast includes inspections, two joint readings, any prompt checks and the maximum cost of possible separate lifts, corrections and rechecks within the cap. If the group contains joined or missing parts, the run tries to lift those individually from the approved picture before inspection. These lifts take priority over corrections. A clean, separate part costs no extra calls.

Confirm the spend after checking the forecast. Open `review.png` beside the offline `walk.html`. Pause the walk and toggle speech and grip. Compare the standing pose with the approved picture. The run tries once to correct each faulty part, then inspects it again. If the edit is unusable or the cap leaves too little for the edit and checks, the run explains why it kept the old paint. A remaining armhole, patch or similar mark gets a warning. Leftover parts, including animal leg stumps below the belly, get a `repaint` fault. With those faults, a higher `--round` in the same runs directory corrects just the named parts from their latest usable paint. Check the new forecast first.

The readers on `puppet-pins-a` and `puppet-pins-b` must use distinct models. Check disagreements and any reader notes about unusual features in the command result or `review.png`. These warnings do not block a pick. Move a joint using pixels from the top left of `side.png`. Editing recuts the limbs and updates both previews for free.

```sh
assetgrove puppet-edit --run "$RUN" --joint elbow --x 492 --y 720
assetgrove pick --run "$RUN" --candidate c1 --target fern
```

A `silhouette` fault means a standing edge differs by more than 1% of approved height or the shapes overlap by less than 90%. Look for holes (`body`), detached parts (`gap`) and a held object covering the face (`face`). Inspect the refreshed picture before picking. Correct each fault or explicitly accept it with a separate `--accept-fault`, for example `--accept-fault gap`. A person must confirm. Keep the profile available. Pick checks the licence against every call’s grant and writes marked PNGs to a new folder.

## Walk a dog

Start with an approved painting of Pip. If Pip already has a picked left or right side view, skip the first two commands. Review the turnaround before picking, and set `VIEWS` and `RUN` to the respective run directories.

```sh
assetgrove turnaround --photo pip.png --subject pip --bible art/BIBLE.md --profile art/target-profile.json
assetgrove pick --run "$VIEWS" --candidate c1
assetgrove puppet --quadruped --subject pip --bible art/BIBLE.md --profile art/target-profile.json --dry-run
assetgrove puppet --quadruped --subject pip --bible art/BIBLE.md --profile art/target-profile.json --cap 1
```

Pip starts with three edits. One lifts the body, another the head with both near legs and tail, and the last opens the mouth. Check the legs and tail in the review. Toggle **Run** in `walk.html` to see a gallop. Use shoulder, elbow and hand for the front leg and hip, knee and foot for the hind leg. A `reach` fault means the paw cannot follow the stride with those joints. Playback shows the closest bend it found. Correct the joint with `puppet-edit` and check the walk again. Adjust the far sockets with farShoulder and farHip, and the tail root with tail. During the walk the far sockets follow the near ones in height and stay within 5% of the shoulder-to-hip span horizontally.

```sh
assetgrove pick --run "$RUN" --candidate c1 --target pip
```

Save the page below as `pip/index.html`, run `python3 -m http.server --directory pip` and open the printed address. Pip walks by default. For a gallop use `draw(ctx, rig, parts, distance, false, false, "run")` and set distance to `ms * rig.runStride * 2 / 1000` for two cycles per second.

## Browser page

Save this as `fern/index.html` and serve the folder over HTTP, for example with `python3 -m http.server --directory fern`. Open the server's address in a browser.

```html
<canvas width="1000" height="700"></canvas>
<script type="module">
import { draw } from "./puppet.js"
const rig = await (await fetch("./rig.json")).json()
const parts = {}
await Promise.all(Object.entries(rig.images).map(async ([key, path]) => {
  const image = new Image()
  image.src = path
  await image.decode()
  parts[key] = image
}))
const ctx = document.querySelector("canvas").getContext("2d")
function frame(ms) {
  const distance = ms * rig.stride / 1000
  ctx.clearRect(0, 0, 1000, 700)
  ctx.save()
  ctx.translate(500, 350)
  const scale = 480 / Math.max(parts.body.width, parts.body.height)
  ctx.scale(scale, scale)
  ctx.translate(-distance - rig.joints.hip.x, -rig.joints.hip.y)
  draw(ctx, rig, parts, distance, ms % 1000 < 300, Boolean(parts.held))
  ctx.restore()
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
</script>
```

The camera follows Fern. To walk across a scene, remove `-distance` from the camera translation. The module already moves the body. Omit distance to stand still. The fifth and sixth arguments open the mouth and raise the held object.

## rig.json

Coordinates are pixels from the top left, right and down positive. The body starts at the world origin.

| Field                            | Meaning                                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `images`                         | PNG paths for head, open, body, arm, forearm, thigh, shin and optional held, tail, armBlend or thighBlend     |
| `joints`                         | Shared frame points neck, shoulder, elbow, hand, hip, knee, foot and farShoulder. Animals add farHip and tail |
| `pins`                           | Each limb segment’s two joints in the same frame                                                              |
| `lengths`                        | Distances between the pins for arm, forearm, thigh and shin                                                   |
| `stride`                         | World pixels travelled in a complete walking cycle                                                            |
| `runStride`                      | Gallop distance for a quadruped or the shortened cycle distance under a long garment                          |
| `skirt`                          | Optional human hem height and leg swing factor for a long garment                                             |
| `coat`                           | Optional animal trunk columns that bound the feathered leg images                                             |
| `paws`                           | Animal ground level and painted outlines of the hind and front paws                                           |
| `walk`                           | Human sole corners, standing hip-to-ground distance and cumulative travel over half a stride                  |
| `order`                          | Back to front layer keys. Far limbs reuse darker copies. The open head replaces head                          |
| `provenance`                     | Subject, lock version, source hashes, calls, readings, licence (`license`) and combined `outputGrant`         |
| `acceptedFaults`, `confirmation` | Measurements the person waived and the pick record                                                            |
