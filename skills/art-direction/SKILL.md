---
name: art-direction
description: Load when generating or reviewing art for a world using Assetgrove, or when reading, writing or changing its style bible (BIBLE.md).
---

# Art direction

A world's look lives in its style bible, `.assetgrove/art-direction/BIBLE.md`, which the target repository owns. `assetgrove init` writes it, and a target-owned `art-direction` skill that links it. A tool that knows the look passes it as `init --look <file.json>`; see [passing a look](references/bible-format.md#passing-a-look).

Before generating or reviewing art, read the bible: front matter, positive and negative anchor images, Do's and Don'ts. A brief adjusts only what the bible's `adjustable` section allows.

To read, write or change a bible, follow [the BIBLE.md reference](references/bible-format.md); `assetgrove bible describe` validates one without a model call. [A bible from a reference image](references/from-reference.md) starts with `look segment`.

Starting presets: [Cozy storybook (painterly)](presets/cozy-storybook.md), [Flat cartoon, kids](presets/flat-cartoon-kids.md), [Dark gritty isometric](presets/dark-gritty-isometric.md). `assetgrove bible preset` rewrites a bible's look and tone from one and keeps its palette, anchors and identity locks. `init` copies the [prompt template](default.md) to `.assetgrove/prompts/default.md`.

To steer generation with the game's own approved art, list it under `styleReferences`. Refresh it when new art shows the look better; drop an entry whose asset was rejected. See [style references](https://github.com/clockgrove/assetgrove/blob/main/docs/style-references.md).
