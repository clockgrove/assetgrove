---
name: art-direction
description: Load when generating or reviewing art for a world using Assetgrove, or when reading, writing or changing its style bible (BIBLE.md).
---

# Art direction

A world's look lives in its style bible, `.assetgrove/art-direction/BIBLE.md`, which `assetgrove init` writes and the target owns. To read, write or change it, follow [the BIBLE.md reference](references/bible-format.md); `assetgrove bible describe` validates it without a model call.

Before generating or reviewing art, read the bible, its anchor images and Do's and Don'ts. A brief adjusts only what `adjustable` allows.

## A bible from a reference image

1. Write the image's look and colours as a [look file](references/bible-format.md#passing-a-look) and run `assetgrove init --look <file.json>`. [Measure them first](references/from-reference.md) with `look sample`.
2. Show the person `assetgrove bible swatch --bible BIBLE.md --out swatch.png`: the palette models receive.
3. Add it: `assetgrove bible anchor add --bible BIBLE.md --image <file>[#xywh=…] --role positive --license <id>`. `bible anchor remove` unlists an anchor. Bump `version` yourself.

Presets: [Cozy storybook](presets/cozy-storybook.md), [Flat cartoon, kids](presets/flat-cartoon-kids.md), [Dark gritty isometric](presets/dark-gritty-isometric.md). `assetgrove bible preset` rewrites a bible's look and tone from one, keeping palette, anchors and locks. `init` copies the [prompt template](default.md).

List the game's approved art under `styleReferences` to steer generation; drop rejected assets. See [style references](https://github.com/clockgrove/assetgrove/blob/main/docs/style-references.md).
