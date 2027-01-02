---
name: assetgrove-art-direction
description: Sets and changes the look of a game's art through its Assetgrove style bible (BIBLE.md), the palette, rendering, mood, limits and reference pictures every generated asset follows. Use when someone wants their game's art to look a certain way ("make everything storybook", "match this painting", "use these colours"), gives a picture of how the game should look, says assets don't match each other or the style, or when reading, writing, changing or checking a BIBLE.md, and before generating or reviewing art for a game that has one. Not for the look of a web page or app, or for making the assets themselves, which the assetgrove skill covers.
license: MIT
---

# Art direction

A game's look lives in [its style bible](../../../.assetgrove/art-direction/BIBLE.md): data at the top that every generation follows, then prose. `assetgrove init` installs this skill and writes the bible. The game owns the bible, so the person agrees to each change.

In examples, replace `BIBLE.md` with `.assetgrove/art-direction/BIBLE.md` from the project root. Commands below run as `assetgrove <command>` or as the MCP tools `bible`, `look_sample` and `look_segment`. For a paid review of misplaced subject details, run `bible check --bible BIBLE.md` (MCP `bible_check`). The other steps here are free.

## Before generating or reviewing art

Read the bible, look at its anchor images and follow its Do's and Don'ts. A brief can change only what `adjustable` allows; anything else belongs in the bible. `bible describe --bible BIBLE.md` checks the file and prints what the commands read.

Under the palette rule, the palette is a hard limit. The picture uses only its colours, even when the subject description names another. In full colour the palette guides the look and other colours can appear. Compare the dry run’s list with the description and agree on any palette change before generating.

Use `axes` for how every figure is drawn, such as six heads tall. Put the lighthouse keeper’s broad build, oilskin coat and lantern in `subjects.keeper.description`.

## Set the look

**From a picture** they have (a painting, sketch or screenshot):

1. [Measure the picture](references/from-reference.md) with `look sample`. Propose axes, tone and subjects from looking at it.
   In a project without a bible, start one from the measurement: save the `look` object from its JSON as `look.json`, run `init --directory . --look look.json`, then show the palette with `bible swatch --bible .assetgrove/art-direction/BIBLE.md --out swatch.png` and go on with step 4.
2. In a project that has a bible, [apply the measured colours](references/bible-format.md#measured-colours) to a temporary copy of the project bible beside the original.
3. Show the person the proposed palette with `bible swatch --bible proposal.md --out swatch.png`. Delete the copy and follow **Change it** below for the agreed edits.
4. Add the picture itself: `bible anchor add --bible BIBLE.md --image <file> --role positive --license <id>`. Ask whether it is theirs; that sets the licence.

**Without a picture**, describe the three presets in a line each and let them choose: [cozy storybook](presets/cozy-storybook.md), [flat cartoon for kids](presets/flat-cartoon-kids.md) or [dark gritty isometric](presets/dark-gritty-isometric.md). `bible preset` changes an existing bible's look and tone to one, keeping its palette, anchors and identity locks.

Then show them the swatch and the look in a few plain bullets, and ask what is off.

## Change it

1. Use the `bible` action for the field, or, where there is none, show the exact lines and edit them after their yes: [changing the bible](references/bible-format.md#changing-the-bible).
2. Before their yes, describe the change by its effect ("brighter greens, softer shadows"), not raw values. Say that art already made stays as it is until it is remade, and offer to list or remake it. For new colours, show the new palette: `bible swatch` can't take a proposed change, so make the change in a copy of the bible beside it, draw the swatch from the copy, and delete the copy.
3. After it, run `bible describe` and read its `warnings`.
4. Raise `version` when the look changed. Nothing does it for you, and it is how the library knows which assets were made under the old look.

## Keep new art matching the old

List the game's best approved art under `styleReferences`, and new pictures are steered toward it. Suggest a refresh when newer approved art shows the look better, and drop an entry whose asset was rejected. See [style references](https://github.com/clockgrove/assetgrove/blob/main/docs/style-references.md).

`init` also copies the [prompt template](default.md) to `.assetgrove/prompts/default.md`, which `plan` uses unless `--template` names another.
