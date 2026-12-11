# A bible from a reference image

Use this when the look comes from a reference image: a painting, a poster, a scan. It is local and classical, makes no model call and spends nothing.

1. Segment the art.

   ```text
   assetgrove look segment --image ref.png --out ref.mask.png --preview ref.preview.png --json
   ```

   Add `--exclude <x>,<y>,<w>,<h>` for each piece of lettering, seal, logo or watermark you see, and `--include <x>,<y>,<w>,<h>` for art the detection missed. You decide what a mark is by looking; Assetgrove does not recognise marks. Boxes are in the file's pixels, and an exclude wins over an include.

2. Look at the preview before measuring. Pixels outside the mask are dimmed and its outline is magenta. Rerun with boxes until only the art is bright. The mat, frame or torn border should be dim.

3. Measure the look from the art alone. Assetgrove has no command yet that measures a look, so read palette, value and texture from the bright pixels of the preview. Keep the printed `source` string (`ref.png#xywh=…&mask=ref.mask.art.png`): any option that takes a source image (`--photo`, `--source`, `--sheet`, …) reads only the art through it, and a measuring command will take it unchanged. Do not pass the reference to `stage-source` to measure it: that stages it as a candidate asset in a run.

Then write the bible from what you measured, following [the BIBLE.md reference](bible-format.md).
