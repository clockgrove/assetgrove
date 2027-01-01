# Lift objects from an approved scene

Use the current human-approved library image. It must fill an opaque frame. Start with a proposal or supply your own list and skip the vision call. The MCP tool is `layer_scene`.

```sh
assetgrove layer-scene --source assets/square.png --profile .assetgrove/profile.json --target . --dry-run
assetgrove layer-scene --source assets/square.png --profile .assetgrove/profile.json --target .
```

Open the returned `things.json` and check the names, order, boxes and feet. Vision proposes fractions from 0 to 1. The command rounds them to whole pixels inside the frame. If any entries fail to convert, use the saved `rawAnswer` to add the missing things, then delete `rawAnswer`. A reply cut short at the output limit stops the run.

List 1–32 uniquely named things from back to front. Choose whole objects a person could walk behind or in front of. Include the lamp, post and foot together. Leave small goods on shelves or in windows in the background. Give each object a pixel box from the upper left with a small margin, including hidden parts and excluding shadows. Boxes can overlap. Keep the combined box area within three frames. Set `grounded` for things with feet on the ground. Assetgrove looks for shadows near their feet first, then beside hanging things. Check that a hanging shadow resembles the object and that its support remains in the background. The optional absolute `groundY` defaults to the bottom edge of the cutout.

```json
{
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

Remove `--dry-run` to clear the background in one edit and lift each group of non-overlapping boxes in a separate edit. Each lift fills in hidden parts, such as a post's foot behind a well.

```sh
assetgrove layer-scene --source assets/square.png --profile .assetgrove/profile.json --target . --things things.json --dry-run
```

The command aligns each cutout with one shift and checks the edited background and reconstruction before restoring visible pixels. It reports the object by name if alignment fails. The frontmost object at each pixel gets the approved colour. Soft edges retain their opacity with the underlying colour removed. The background keeps approved pixels wherever there was no object or shadow.

Open the returned `review` picture. Check the approved image, the cleared background and the rebuilt image across the top, then each cutout below. Look for leftover shadows and invented detail in exposed areas. Failed checks report measurements and leave no pick batch. After reviewing a passing scene, run `assetgrove pick --batch <returned-batch-path>` to take all layers together.

## Scene JSON

The profile names the background as a still with asset ID `square-layers` for a source called `square`. Keep its filename stable through pick. Beside it, `square-layers-scene.json` records the original `width`, `height`, the relative `background` filename and the `pieces` array. Each piece has a `name`, PNG `file`, top-left `x` and `y`, cropped `width` and `height`, absolute `groundY` and zero-based `depth` increasing toward the viewer. Coordinates are integer pixels, right and down. Draw each optional `shadow` PNG at its own `x`, `y` before drawing any pieces. Move or remove it with its owner.

## Walk between two objects

Save this as `index.html` beside the picked files and serve that folder over HTTP. For the example above the walker crosses in front of the well and behind the lamp. Change the JSON filename for another scene.

```html
<!doctype html>
<title>Walk across the square</title>
<canvas style="max-width:100%"></canvas>
<script type="module">
const scene = await (await fetch("square-layers-scene.json")).json()
const canvas = document.querySelector("canvas")
canvas.width = scene.width
canvas.height = scene.height
const ctx = canvas.getContext("2d")
const pieces = scene.pieces
const shadows = pieces.flatMap(p => p.shadow ? [p.shadow] : [])
const layers = [{file:scene.background,x:0,y:0}, ...shadows, ...pieces]
await Promise.all(layers.map(async layer => {
  layer.image = new Image()
  layer.image.src = layer.file
  await layer.image.decode()
}))
function draw(layer) {
  ctx.drawImage(layer.image, layer.x, layer.y)
}
function walk(time) {
  const x = (time / 8) % (canvas.width + 80) - 40
  const y = (pieces[0].groundY + pieces[1].groundY) / 2
  layers.slice(0, 1 + shadows.length).forEach(draw)
  draw(pieces[0])
  ctx.font = "80px sans-serif"
  ctx.textAlign = "center"
  ctx.fillText("🚶", x, y)
  pieces.slice(1).forEach(draw)
  requestAnimationFrame(walk)
}
requestAnimationFrame(walk)
</script>
```
