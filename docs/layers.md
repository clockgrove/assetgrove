# Lift objects from an approved scene

Use the current human-approved library image. It must fill an opaque frame. Start with a proposal or supply your own list and skip the vision call. The MCP tool is `layer_scene`.

```sh
assetgrove layer-scene --source assets/square.png --profile .assetgrove/profile.json --target . --dry-run
assetgrove layer-scene --source assets/square.png --profile .assetgrove/profile.json --target .
```

Copy the returned `proposal` to `things.json` and edit it. Correct any duplicate names, fractional coordinates or boxes outside the picture. If the reply could not be parsed, use the saved `rawAnswer` to fill in `things`, then delete `rawAnswer`.

List 1–32 uniquely named things from back to front. Give each a box in pixels from the upper left. Stay inside the canvas and include a small margin. Boxes can overlap. Each separate shape goes to the smallest box that contains it. Check touching objects closely in the review. Where a shape inside a rear box crosses a front box, the front piece keeps the overlap if that shape covers the most visible pixels in the front box. Fit the front box closely to the visible object. Keep the combined box area within three frames. Set `grounded` for things with feet on the ground. Assetgrove looks for shadows near their feet first, then beside hanging things. Check that a hanging shadow resembles the object and that its support remains in the background. The optional absolute `groundY` defaults to the bottom edge of the cutout.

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

Choose an edit route in developer settings with the exact pixel size of the original, for example `"size": "1536x1024"`. Ratio and size-tier routes cannot guarantee alignment. Forecast again with the list. Remove `--dry-run` to make two edits, one to clear the background and one to isolate the objects.

```sh
assetgrove layer-scene --source assets/square.png --profile .assetgrove/profile.json --target . --things things.json --dry-run
```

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
