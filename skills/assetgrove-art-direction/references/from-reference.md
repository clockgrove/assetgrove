# A bible from a reference image

Read this when the look comes from a reference image: a painting, a poster, a scan. Assetgrove only measures, locally: no model call, no spend. You write the axes, tone and subjects from looking at the image.

## Measure it

1. Sample the art.

   ```text
   assetgrove look sample --image ref.png --swatches ref.swatches.png --json
   ```

   Given no `#mask=`, it first segments the image as `look segment` does and measures only the `art`. It writes `ref.preview.png`, `ref.mask.png` and `ref.mask.art.png` beside the swatches, and prints `parts` and `source` as `look segment` does. It also prints `look` (the palette, value range and saturation tokens), `colours` with their roles (`ground`, `ink`, `mid-1`…, `accent-1`…), the `whitePoint` it used and what it `measured`.

2. Look at the preview and the swatches. In the preview, pixels left out are dimmed and the mask's outline is magenta: the background, mat, frame or torn border should be dim. The swatches show one block per colour, grouped by role.

3. Re-run with `--exclude <x>,<y>,<w>,<h>` (the file's pixels) only where a mark should not count, and `--include` for art the detection missed. Marks are excluded by your judgement, not by kind: a watermark or a caption that only adds noise goes, but a seal that carries the work's only accent colour stays in. Against a visible colour cast, `--white-point <x>,<y>,<w>,<h>` names a box that should be neutral; `--white-point none` measures colour as captured.

## Use it

In a project without a bible, save the `look` object as `look.json` and start one from it. `--preview` lists what `init` would write, and `--profile-preset painted` suits stills and scenes.

```text
assetgrove init --directory . --look look.json --json
assetgrove bible swatch --bible .assetgrove/art-direction/BIBLE.md --out swatch.png
```

Show the swatch, then go on with step 6. In a project that has a bible, never `init --overwrite` it; take every step below.

4. Propose axes, tone and subjects from looking at the image. Put the [measured colours](bible-format.md#measured-colours) in a temporary copy of the bible beside the original. Draw the proposed palette from that copy without calling a model.

   ```text
   assetgrove bible swatch --bible proposal.md --out swatch.png
   ```

5. Show the swatch and proposed edits, then delete the copy. Wait for the person's approval before [changing the project bible](bible-format.md#changing-the-bible).

6. Add the reference as a positive anchor. Pass the region you measured as `#xywh=…`, and the image's terms as `--license` (an SPDX ID, `LicenseRef-*` or `NOASSERTION`).

   ```text
   assetgrove bible anchor add --bible BIBLE.md --image ref.png#xywh=<x>,<y>,<w>,<h> --role positive --license <id> --json
   ```

   It copies the image into the bible's folder and lists it. Its JSON says what it took and wrote: `source` (the `--image` value), `region` (`{x, y, w, h}`, null without `#xywh=`), the copy's `width`, `height`, `mediaType`, `bytes` and `sha256`, and `anchors`, the bible's anchors after the change. Show the person the anchor from these; there is no need to read the bible back. `undo.command` is the exact `bible anchor remove` that takes it out again (`undo.mcp` gives the `bible` tool's arguments); it unlists the anchor and keeps the file, returning `path`, `role`, `fileKept` and `anchors`. Neither bumps `version`: bump it yourself when the look changed. A refused option names `field`, and `allowed` when it takes one of a fixed set.

## Segment separately

To segment separately, run `look segment --image ref.png --out ref.mask.png --preview ref.preview.png`, look at the preview, then sample with the mask: `look sample --image <source>`, where `source` is what `look segment` printed. Any option that takes a source image reads only the art through `source`. Do not pass the reference to `stage-source` to measure it: that stages it as a candidate asset in a run.
