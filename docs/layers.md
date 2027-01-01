# Lift objects from an approved scene

Use the current human-approved library image. It must fill an opaque frame. Start with a proposal or supply your own list and skip the vision call. The MCP tool is `layer_scene`.

```sh
assetgrove layer-scene --source assets/square.png --profile .assetgrove/profile.json --target . --dry-run
assetgrove layer-scene --source assets/square.png --profile .assetgrove/profile.json --target .
```

Read the printed `note` and edit `things.json`. Check both required fields, `view` (`perspective`, `side`, `top` or `other`) and `light` (`one`, `several` or `none`). The proposal uses `null` for missing information and gives one or two sentences about awkward details in `note`, or `null`. Your edits decide which calls to make.

For a flat platform scene with distant hills, set `"view": "side"` and leave the three scale fields null. Even if numbers remain, Assetgrove ignores them. Use the list order to place a moving figure. For a lamplit street like the example below, keep perspective if sizes change with distance and set `"light": "several"` for multiple lamps.

Only perspective needs three scale values. The command converts fractions to whole pixels. The line where height falls to zero (`vanish`) can be negative above the frame. A grown person stands `person` pixels tall at foot line `foot`, which must be inside the picture or on its bottom edge and below `vanish`. If any entries fail to convert, use the saved `rawAnswer` to add the missing things, then delete `rawAnswer`. A reply cut short at the output limit stops the run.

List 1–32 uniquely named things from back to front. Choose whole things a moving figure could pass behind or in front of, including their supports. Correct duplicate names before running again. Give each object a pixel box from the upper left with a small margin, including hidden parts and excluding shadows. Boxes can overlap. Keep the combined box area within three frames. Set `grounded` for things with feet on the ground. Assetgrove looks for shadows near their feet first, then beside hanging things. Check that a hanging shadow resembles the object and that its support remains in the background. The optional absolute `groundY` defaults to the bottom edge of the cutout.

```json
{
  "view": "perspective",
  "light": "several",
  "note": "The street curves uphill.",
  "vanish": -30,
  "person": 210,
  "foot": 510,
  "things": [
    {
      "name": "well",
      "x": 100,
      "y": 300,
      "width": 200,
      "height": 180,
      "grounded": true,
      "groundY": 474
    },
    { "name": "right lamp", "x": 530, "y": 90, "width": 100, "height": 480, "grounded": true }
  ]
}
```

Forecast again with the list. Use the default edit route or any picture editor. Replies scale evenly to fill the frame, cropping equally on opposite sides for provider rounding. A ratio change over 3% stops the run.

Remove `--dry-run` to clear the background in one edit and lift each group of non-overlapping boxes in a separate edit. Each lift fills in hidden parts, such as a post's foot behind a well. Every view gets a mirror mask from the cleared background. A fully black mask means nothing mirrors. Only perspective budgets and runs a depth edit on the original.

```sh
assetgrove layer-scene --source assets/square.png --profile .assetgrove/profile.json --target . --things things.json --dry-run
```

The command aligns each cutout with one shift and checks the edited background and reconstruction before restoring visible pixels. It reports the object by name if alignment fails. The frontmost object at each pixel gets the approved colour. Soft edges retain their opacity with the underlying colour removed. The background keeps approved pixels wherever there was no object or shadow.

Open the returned `review` picture. Check the approved image, the cleared background and the rebuilt image across the top, then each cutout below. Inspect shade and mirrors. Perspective adds depth, ground and three figures at different distances. Check size, direction, leftover shadows and invented detail in exposed areas.
A wrong list or a missing, empty or unplaceable layer stops the run. Otherwise the command exits 0 and stages the whole set, even with faults. Read the names below the tiles in `review.png` or in `faults`.

- For `piece`, `background` or `rebuilt`, compare outlines and colours with the approved image. Check for leftover paint under a cutout (`removal`) or clipped shadows (`shadow`).
- For `depth` or `ground`, check that figures scale correctly and pass on the right side of each object. For `mirror`, check that white follows reflective surfaces.

Run `assetgrove pick --batch <returned-batch-path>` to take all layers together. If faults remain, pick stops and names them. Only a person can accept them, once per kind across the batch. For example, add `--accept-fault piece --accept-fault mirror` if both look right. The picked provenance records each occurrence in `acceptedFaults`. Headless settings cannot accept faults. To try again, increase `--round` on `layer-scene`. This pays for fresh edits.

If the background matches a tracked version, pick that run alone with its candidate and target. Selecting an existing version or exiting leaves the library unchanged. For a separate copy, repeat the same fault flags with `--duplicate keep-separate` after review.

## Scene JSON

For a source called `square`, the profile names the background as a still with asset ID `square-layers`. Keep its filename stable through pick. All files belong to one candidate and share its provenance. In `square-layers-scene.json`, filenames are relative to that file. Pixel coordinates start at the top left and increase right and down.

- `width` and `height` give the original size of the `background` and each map PNG.
- Only perspective includes `depth` and `ground`. `depth` names the greyscale image. Divide a byte by 255 for distance order from 0 (far) to 1 (near). `ground` marks exposed pixels matching their row's ground depth.
- `shade` marks darkening connected to grounded feet, restricted to exposed ground when available. `mirror` marks reflective ground such as puddles. White means yes in each mask.
- `pieces` lists cutouts back to front. Each has a `name`, PNG `file`, top-left `x` and `y`, cropped `width` and `height`, absolute `groundY` and, only in perspective, median visible `depth` on the same 0–1 scale. Draw each optional `shadow.file` at `shadow.x`, `shadow.y` before drawing any pieces.
- In perspective, `vanish`, `person` and `foot` copy the reviewed scale. For feet at row `y`, draw a figure of height `h = person * (y - vanish) / (foot - vanish)`. Compare depth at the feet with piece depths to place it between layers.
- Each piece with a shadow covering at least one pixel in 10,000 has its own `shadowColour` RGB factors. Smaller shadows use the scene colour.
- Only `light: "one"` with at least one visible tip and all such directions within 30° of the fit yields `sun`. It gives the shadow tip offset from the feet as `(h * sun.x, h * sun.y)`. Multiply unshaded ground RGB by the three `shadowColour` factors (0–1) under the projected figure. Skip the projection without a reliable sun. With no cast shadows, shade is black and the factors are all 1.

Correct the list or inspect the edits if checks fail. In perspective, ground must get nearer down the image. The middle 80% of each visible piece's depths must span at most 0.15. At most a quarter of nonblack mirror samples can be grey (25–230 inclusive).

## Walk through a picked scene

Serve the picked folder over HTTP and open `square-layers-walk.html`. The figure walks automatically until you click a destination. To walk a [picked puppet](puppet.md) instead, pick it into a folder named `fern` beside the page and open `square-layers-walk.html?puppet=fern`.

```html
<canvas></canvas>
<script type="module">
  import { loadScene } from "./square-layers-player.js"
  const scene = await loadScene("./square-layers-scene.json")
  const canvas = document.querySelector("canvas")
  canvas.width = scene.width
  canvas.height = scene.height
  const actor = {
    x: scene.width / 2, y: scene.height * .8,
    height: scene.perspective ? 1 : 80,
    draw(ctx, h) {
      ctx.fillStyle = "coral"
      ctx.fillRect(-h / 6, -h, h / 3, h)
    }
  }
  scene.draw(canvas.getContext("2d"), [actor])
</script>
```

Update the foot point `x, y` and call `scene.draw` each frame with all figures. In perspective, `height` is a multiple of adult height. In flat views it is pixels. Draw upwards from the foot origin `(0, 0)` using the supplied pixel height `h`. The drawing area extends two figure heights in each direction from the feet. For a wider pose or a high jump, set the figure’s optional `radius` in multiples of `h` to cover its full motion. The player orders figures and pieces, shades figures, reflects them in puddles and projects shadows onto ground. Without a sun it adds only a soft contact patch.
