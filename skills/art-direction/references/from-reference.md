# A bible from a reference image

Use this when the look comes from a reference image: a painting, a poster, a scan. It is local and classical, makes no model call and spends nothing.

1. Segment the art.

   ```text
   assetgrove look segment --image ref.png --out ref.mask.png --preview ref.preview.png --json
   ```

   Add `--exclude <x>,<y>,<w>,<h>` for each piece of lettering, seal, logo or watermark you see, and `--include <x>,<y>,<w>,<h>` for art the detection missed. You decide what a mark is by looking; Assetgrove does not recognise marks. Boxes are in the file's pixels, and an exclude wins over an include.

2. Look at the preview before measuring. Pixels outside the mask are dimmed and its outline is magenta. Rerun with boxes until only the art is bright. The mat, frame or torn border should be dim.

3. Measure the look from the art alone. Assetgrove has no command yet that measures a look, so read palette, value and texture from the bright pixels of the preview. Keep the printed `source` string (`ref.png#xywh=…&mask=ref.mask.art.png`): any option that takes a source image (`--photo`, `--source`, `--sheet`, …) reads only the art through it, and a measuring command will take it unchanged. Do not pass the reference to `stage-source` to measure it: that stages it as a candidate asset in a run.

4. Write the bible from what you measured: put the look and colours in a [look file](bible-format.md#passing-a-look) and run `assetgrove init --look <file.json>`, following [the BIBLE.md reference](bible-format.md).

5. Show the person the palette exactly as image models receive it. It calls no model.

   ```text
   assetgrove bible swatch --bible BIBLE.md --out swatch.png
   ```

6. Add the reference as a positive anchor. Pass the region you measured as `#xywh=…`, and the image's terms as `--license` (an SPDX ID, `LicenseRef-*` or `NOASSERTION`).

   ```text
   assetgrove bible anchor add --bible BIBLE.md --image ref.png#xywh=<x>,<y>,<w>,<h> --role positive --license <id> --json
   ```

   It copies the image into the bible's folder and lists it. Its JSON says what it took and wrote: `source` (the `--image` value), `region` (`{x, y, w, h}`, null without `#xywh=`), the copy's `width`, `height`, `mediaType`, `bytes` and `sha256`, and `anchors`, the bible's anchors after the change. Show the person the anchor from these; there is no need to read the bible back. `undo.command` is the exact `bible anchor remove` that takes it out again (`undo.mcp` gives the `bible` tool's arguments); it unlists the anchor and keeps the file, returning `path`, `role`, `fileKept` and `anchors`. Neither bumps `version`: bump it yourself when the look changed. A refused option names `field`, and `allowed` when it takes one of a fixed set.
