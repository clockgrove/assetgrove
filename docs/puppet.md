# Walk a painted character in a browser

For a person, use a side view. For a dog, see [Walk a dog](#walk-a-dog). Start with Fern's approved painting, a style bible and a target profile. If Fern already has a [picked turnaround](turnaround.md) with a side view, skip the first two commands. Otherwise inspect the generated views before choosing a candidate. Substitute the printed run directories and your candidate for the examples.

```sh
assetgrove turnaround --photo fern.png --subject fern --bible art/BIBLE.md --profile art/target-profile.json
assetgrove pick --run "$VIEWS" --candidate c1
assetgrove puppet --subject fern --bible art/BIBLE.md --profile art/target-profile.json --held lantern --dry-run
assetgrove puppet --subject fern --bible art/BIBLE.md --profile art/target-profile.json --held lantern --cap 1
```

Omit `--held lantern` for empty hands. The forecast includes the sheet and two independent pin readings, plus any prompt checks. The vision routes `puppet-pins-a` and `puppet-pins-b` default to Gemini 3.8 Flash and GPT-6.1 Terra on Vercel AI Gateway. If you set `roles.vision`, override at least one reader in `routes` so the models differ. Declare the price, terms and output grant for each custom model. Confirm the spend. The MCP tool is `puppet`.

Open the run's `review.png` beside `walk.html`. The page works offline. Pause the walk and toggle speech and grip. Check the sheet against the approved picture, particularly joints flagged for disagreement. To fix Fern's near shoulder or shorten the forearm, use the run's pixel coordinates in `puppet.json`. Each edit updates both previews for free.

```sh
assetgrove puppet-edit --run "$RUN" --joint shoulder --x 36 --y 42
assetgrove puppet-edit --run "$RUN" --limb forearm --length 64
assetgrove pick --run "$RUN" --candidate c1 --target fern
```

For people, compare the standing head, clothes and exposed legs with the approved picture. A `height` fault means a difference over 5% of total height. A `proportion` fault names a body or leg span whose share of total height differs by over 10% from the approved share.

Inspect the new picture before picking. A fault blocks pick. Correct it or explicitly accept it, for example by adding `--accept-fault hand` to pick. Repeat for each fault. A person must confirm that choice. Keep the original profile file available. Pick checks its current licence against all three grants before confirmation, creates missing parent folders and writes a new folder. Each PNG carries the AI source mark.

## Walk a dog

Start with an approved painting of Pip. If Pip already has a picked left or right side view, skip the first two commands. Review the turnaround before picking, and set `VIEWS` and `RUN` to the respective run directories.

```sh
assetgrove turnaround --photo pip.png --subject pip --bible art/BIBLE.md --profile art/target-profile.json
assetgrove pick --run "$VIEWS" --candidate c1
assetgrove puppet --quadruped --subject pip --bible art/BIBLE.md --profile art/target-profile.json --dry-run
assetgrove puppet --quadruped --subject pip --bible art/BIBLE.md --profile art/target-profile.json --cap 1
```

Check the forecast before confirming. A quadruped `proportion` fault names a body height, body length or visible leg measurement off by more than 5% of standing height. Compare Pip's coat, leg lengths and flagged joints with the approved view in `review.png`. In `walk.html`, toggle **Run** to see a gallop. Correct faults before picking. For example, `arm` and `forearm` control both front legs, `thigh` and `shin` both hind legs. Adjust a far foot with `farShoulder` or `farHip`. The tail takes the held object's cell. Its `tail` joint is on the body and `tailPin` is on the tail.

```sh
assetgrove pick --run "$RUN" --candidate c1 --target pip
```

Save the page below as `pip/index.html`, run `python3 -m http.server --directory pip` and open the printed address. Pip walks by default. For a gallop use `draw(ctx, rig, parts, distance, false, false, "run")` and double the distance per second.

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
  const scale = 260 / Math.max(rig.quadruped ? parts.body.width + parts.head.width : 0,
    parts.head.height + rig.joints.hip.y,
    rig.lengths.thigh + parts.shin.height)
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

| Field                            | Meaning                                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `images`                         | Relative PNG paths keyed by head, open, body, arm, forearm, thigh, shin and optional held or tail      |
| `joints`                         | Body points neck, shoulder, farShoulder and hip. Head meets neck. Animals add farHip, tail and tailPin |
| `pins`                           | Each limb's measured top and bottom points in its own image                                            |
| `lengths`                        | Distance between those pins after scaling, for arm, forearm, thigh and shin                            |
| `approved`                       | For people, approved head and visible leg heights and body and leg widths divided by standing height   |
| `animalBuild`                    | Approved visible legs, body height and length divided by standing height, where available              |
| `farScale`                       | Extra scale for each far leg when its socket height differs, keyed by upper segment                    |
| `headScale`, `neckMask`          | Uniform head scale and optional neck polygon in fractional head coordinates behind the collar          |
| `stride`                         | World pixels travelled in a complete left and right cycle                                              |
| `walk`                           | Human sole corners, standing hip-to-ground distance and cumulative travel over half a stride           |
| `order`                          | Back to front layer keys. Far limbs reuse darker copies. The open head replaces head                   |
| `provenance`                     | Subject, lock version, source hashes, calls, readings, licence (`license`) and combined `outputGrant`  |
| `acceptedFaults`, `confirmation` | Measurements the person waived and the pick record                                                     |
