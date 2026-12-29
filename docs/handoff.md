# Generic hand-off presets

Before hand-off, `stage`, `vary` and `request-change` return `candidate_error` (exit 1) if Assetgrove crashes processing every candidate. The run keeps generated pictures and audio and a redacted `candidate-N.stack.txt` for each crash. Repeat the same request to reuse those outputs without paying for them again. Generation provider failures return `provider_error` (exit 4). If a picture check fails, the run keeps the picture with the check marked missing. With no passing candidate, a missing answer returns `provider_error` (exit 4). Repeat the request to resume. Completed QA that rejects all candidates returns `qa_found_nothing` (exit 5).

Besides `manifest`, core has five presets, listed in the target profile's `handoff` ([target-profile.md](target-profile.md#hand-off-presets)):

| Preset          | Writes                                                                                         |
| --------------- | ---------------------------------------------------------------------------------------------- |
| `atlas-json`    | Sprite-atlas JSON beside a strip.                                                              |
| `aseprite-json` | The same with explicit frame durations and tags.                                                        |
| `atlas-pack`    | Every image kind (strips, stills, tile sheets) on shared pages ([below](#packed-atlas-pages)). |
| `unity`         | A Unity `.meta` beside a sprite or tile sheet ([below](#unity)).                               |
| `tiled`         | A Tiled tileset beside a tile sheet ([below](#tiled)).                                         |

Every preset reads back what it wrote. A problem exits 6 `handoff_check_failed` and the validator does not run.

## Validator exchange

An [approved validator](target-profile.md#validator-decisions) can ask about the generated image being picked. Include the exact argument `{{decide}}` in the command template and check for `--assetgrove-decide` in the resulting arguments before requesting a decision. Write and flush one line to stdout (LF or CRLF), with a space between the prefix and JSON.

```text
ASSETGROVE_DECIDE {"question":"Does a pale halo surround the cut-out?","shape":"boolean"}
```

Read one JSON line from stdin before exiting. For example, this answer gives a 90% probability that a halo is present.

```json
{ "answer": { "type": "boolean", "probability": 0.9 } }
```

A refusal looks like `{"refusal":"cap_reached"}`.

| Refusal                 | Meaning                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------- |
| `cap_reached`           | The call would exceed the budget.                                                       |
| `no_provider`           | No decision provider is available in settings.                                          |
| `confirmation_required` | The required spend confirmation was missing or declined.                                |
| `provider_error`        | The provider call failed.                                                               |
| `invalid_request`       | The request is malformed or asks for an unsupported shape. Only `boolean` is supported. |
| `unavailable`           | The write lacks a generating run or image.                                              |
| `limit_reached`         | Only one request is allowed per invocation.                                             |

The validator chooses its threshold and what to do on refusal. Exit zero to accept or non-zero to reject. A rejection does not refund spend. Assetgrove supplies the image and uses the settings' `decisions` role under the run cap and ledger limits. The validator receives no provider keys.

After a successful call, read `validatorDecision.question`, `validatorDecision.answer`, `validatorDecision.call.model` and `validatorDecision.call.costUsd` in the write's provenance. The generation cost stays separate.

## Atlas JSON

```json
"handoff": [{ "preset": "atlas-json", "options": { "shape": "array" } }]
```

| Preset          | Option `shape`              | Writes                                                                                                                               |
| --------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `atlas-json`    | `hash` (default) or `array` | `frames` named `<assetId>_<nnn>`, each with `frame`, `rotated`, `trimmed`, `spriteSourceSize` and `sourceSize`; `meta`; `animations` |
| `aseprite-json` | `array` (default) or `hash` | The same, plus a `duration` in milliseconds on each frame and `meta.frameTags`: one tag named for the animation, from 0 to count - 1 |

Both support strip kinds only and write from the strip's own geometry; nothing is repacked. The file sits beside the media, with `.atlas.json` or `.aseprite.json` in place of the extension. `meta` holds `app` (`assetgrove`), `version`, `image` (the strip's file name), `format` (`RGBA8888`), `size` and `scale` (`"1"`). `animations` maps the animation (`animationFamily`, else `assetId`) to its frame names in order.

The check reads the JSON and the PNG back: shape, size, each frame's rectangle, frame count, image path, and that `animations` and `meta.frameTags` cover every frame.

For fractional or unspecified frame times, `atlas-json` includes the rounded or default duration too. Explicit whole times keep the original compact shape unless the strip has per-frame timing or a playback direction.

Phaser's `load.atlas` reads `atlas-json` in either shape, and `load.aseprite` reads `aseprite-json` in the `array` shape. PixiJS's `Spritesheet` reads `atlas-json` in the `hash` shape.

## A strip's bounds

A strip's `output.bounds` (`x`, `y`, `width`, `height`) is the smallest box, from a frame's top-left, that holds the figure in every frame. A pixel counts when its alpha is at or above `style.alpha.threshold`: by default 1 for soft alpha and 128 for binary. Every path that writes a strip computes it the same way. A manifest template reads it as `{{output.bounds}}`.

## Three.js

Three.js loads a hand-off with `GLTFLoader` (meshopt and KTX2 included), `KTX2Loader`, `ImageBitmapLoader` and `AudioLoader`. `node scripts/three-load.ts <dir>` loads every item of a hand-off directory with them and names each failure ([design decision](decisions/threejs.md#the-threejs-load-test-runs-threejss-loaders-in-node-with-no-browser)).

[threejs.md](threejs.md) takes a picked 3D character into a scene: where its files are, loading it, playing a clip by its family and reading each clip's loop flag.

## Packed atlas pages

`atlas-pack` packs every image handed off through it onto shared PNG pages, with one index:

```json
"handoff": [{ "preset": "atlas-pack", "options": { "index": "atlas/sprites.json", "maxSize": 2048, "padding": 2 } }]
```

Tile sheets are image kinds, so they are packed too. Name `kinds` in the entry to leave them whole ([target-profile.md](target-profile.md#one-profile-for-a-whole-game)).

| Option    | Default              | Meaning                                                                                                 |
| --------- | -------------------- | ------------------------------------------------------------------------------------------------------- |
| `index`   | `atlas/sprites.json` | The index, relative to the target. Pages are written beside it as `<index without .json>-<n>.png`.      |
| `maxSize` | `2048`               | The largest page width and height, in pixels.                                                           |
| `padding` | `2`                  | Transparent pixels between frames.                                                                      |
| `formats` | `["png"]`            | `png`, `ktx2` or both; `ktx2` also writes each page as `<page>.ktx2` ([KTX2 textures](#ktx2-textures)). |

Each hand-off repacks every sprite in the index, reading earlier sprites back from the pages, with this hand-off's sprite replacing its earlier version. A sprite's id is its library id: `<assetId>-<animationFamily>`, or `<assetId>` without a family. A strip's frames are `<id>_<nnn>`; a still is one frame named `<id>`. Frames are copied unchanged. Packing uses [maxrects-packer](https://github.com/soimy/maxrects-packer) with sprites sorted by id, so the same picks give byte-identical pages and index before optional signing. A frame larger than `maxSize` exits 2.

The index is TexturePacker's JSON multi-pack format. `textures` lists one sheet per page with `image`, `format`, `size`, `scale`, `frames` and `checksums` (the SHA-256 of each page file as written). With `ktx2` a sheet also names its `ktx2` page; when `formats` omits `png`, `image` names the KTX2 page and `repackSource` the PNG page, which a build leaves out. Each frame carries `sha256`, the hash of its pixels, and a strip's frames their `duration`. `meta.sprites` maps each id to its `assetId` and `animationFamily`, so a name is never split at a hyphen. `meta.sources` holds each sprite's digital source type and models. Phaser reads the index with `load.multiatlas`; PixiJS does not read the multi-pack format.

A page shared by several sprites carries their source types combined and all their models, and core signs that mark when credentials are configured ([disclosure.md](disclosure.md#content-credentials)).

A page edited or replaced without its index does not match the frames' `sha256`, and the next hand-off exits 2 naming the frame. Hand off the pages and index together, or remove both and hand off every sprite again. A page left unused after a repack is not deleted.

`pick --batch` entries, or `write-families` families, that share an index are packed together: the last writes the pages once, under one confirmation. If a write fails after the pages are written, `unwrittenInAtlas` names the entries or families whose sprites are on the pages but not written; write those again.

### Checking committed atlases in CI

```sh
assetgrove atlas check --target . --profile .assetgrove/profile.json
```

For each `atlas-pack` preset of the profile, it reads the index and every page and compares them with the library's picks. It needs no network, provider key or signing key. It exits 6 `handoff_check_failed` with `error.problems` entries `{preset, file, code, reference, problem}`:

| Code                                        | Problem                                                                           |
| ------------------------------------------- | --------------------------------------------------------------------------------- |
| `index_missing`, `index_invalid`            | The index is missing or unreadable.                                               |
| `page_missing`, `page_invalid`              | A page is missing or does not decode at its `size`.                               |
| `page_checksum_mismatch`                    | A page file's SHA-256 differs from the index's `checksums`.                       |
| `page_checksum_missing`                     | The index has no checksum for a page; a hand-off rewrites it.                     |
| `ktx2_missing`, `ktx2_invalid`              | A KTX2 page is missing, does not decode, or is outside the `textures.ktx2` error. |
| `frame_outside_page`, `frame_hash_mismatch` | A frame lies outside its page, or its pixels do not hash to its `sha256`.         |
| `frame_source_mismatch`                     | A frame's pixels differ from its picked source.                                   |
| `sprite_missing`                            | A picked strip or still is missing from the index, or has fewer frames.           |
| `source_unreadable`                         | A card's media leaves the target or reaches the settings or state.                |

Media and pages left as Git LFS pointers are read from the local LFS objects. `--json` gives `atlases`, `sprites` and `problems`. A GitHub Actions job:

```yaml
jobs:
  atlas:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          lfs: true # the pages and media are in Git LFS
      - uses: actions/setup-node@v7
        with:
          node-version: 26
      - run: npx --yes @clockgrove/assetgrove@<version> atlas check --target . --profile .assetgrove/profile.json
```

Pin the Assetgrove version the game hands off with, so the check reads the index as that version writes it. Each version's tarballs are also attached to its [GitHub release](https://github.com/clockgrove/assetgrove/releases).

## Presets and the target

A preset returns its files and core writes them: it checks each path, writes them with the media and reads them back through the preset's check. A preset reads the target only through core, which refuses paths outside the target, in `.git`, or in the settings or state (exit 2). It may add advisory `handoff[i].warnings`. The preset API (`supports`, `scope: "families"`, `usage`, `doctor`) is in [extensions.md](extensions.md#engine-presets).

## Godot

The optional pack `@clockgrove/assetgrove-godot` adds four presets ([its README](../packages/assetgrove-godot/README.md)):

| Preset                | Hands off                                                                                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `godot:sprite-frames` | One SpriteFrames per asset holding every animation family handed off so far; a faced family is `<action>_<facing>` ([animation.md](animation.md#facing)). |
| `godot:tile-set`      | A tile sheet as a `TileSet`, with animated tiles and a terrain set for an autotile sheet.                                                                 |
| `godot:gltf`          | A model kind or `.glb`, checked by importing it in a scratch Godot project.                                                                               |
| `godot:audio`         | An audio version as WAV (loop points in its `smpl` chunk) or Ogg Vorbis with its `.import`; a variant set as an `AudioStreamRandomizer`.                  |

A pinned headless Godot builds and checks each resource. `godot:sprite-frames` and `godot:tile-set` merge into an existing resource, keep the developer's own data, and exit 6 with a `conflict:` problem rather than overwrite an edit.

## Unity

```json
"handoff": [{ "preset": "unity", "options": { "pixelsPerUnit": 16 } }]
```

| Option          | Default                                          | Meaning                                                                              |
| --------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `project`       | `""` (the target)                                | The Unity project's folder, holding `Assets` and `Packages`, relative to the target. |
| `pixelsPerUnit` | The profile's `camera.pixelsPerUnit`, else `100` | The sprites' Pixels Per Unit.                                                        |

For an image it writes `<media>.meta` beside the media: texture type Sprite, sprite mode Multiple, no mipmaps, no power-of-two scaling. A profile with `style.edges: "crisp"` gets Point filtering and no compression; any other gets Bilinear and normal-quality compression. The sprites:

- a strip: one per frame, `<assetId>_<nnn>`, pivoted at `output.anchor` (else the bottom centre);
- a tile sheet (an output with a `layout` and a `grid`): one per cell, `<assetId>_r<row>c<column>`, pivoted at its centre;
- a still: one, `<assetId>`, pivoted at its anchor.

**IDs.** A new `.meta`'s GUID is the first 16 bytes of the SHA-256 of `assetgrove:<media path>`. Each sprite's `internalID` and `spriteID` derive from its name. An existing `.meta` keeps its GUID and IDs, so scenes, prefabs and clips keep their references when a sprite is replaced. A lost `.meta` is rewritten with the same IDs.

**A `.meta` the developer changed.** The preset merges into an existing `.meta` and keeps every key it does not set. In its own sprites it sets only name, rect, alignment and pivot, so Sprite Editor data stays. It records a hash of what it sets in the importer's `userData`. When a setting it owns differs and the recorded hash does not match, the hand-off exits 6 with a `conflict:` problem naming the setting, before writing. Set it back in Unity, or delete the `.meta`; its GUID is derived again. A `userData` holding something else is refused the same way.

**Checks.** The check parses the YAML without Unity: the GUID, every setting, the hash, each sprite's name, rectangle, alignment and pivot, unique IDs, and `nameFileIdTable`. It warns when the media is outside the project's `Assets` folder.

**3D models.** Unity imports `.glb` through [glTFast](https://docs.unity3d.com/Packages/com.unity.cloud.gltfast@latest) and writes its own `.meta`. The preset writes nothing for a model. It warns when `Packages/manifest.json` lists neither `com.unity.cloud.gltfast` nor `com.atteneder.gltfast`.

## Tiled

```json
"handoff": [{ "preset": "tiled" }]
```

It takes no options. A tile sheet is an output with a `layout` and a `grid`; a corner-16 sheet without a grid uses its tile size. For each tile sheet it writes `<sheet>.tsx` beside the image, named after the asset:

- the grid: tile size, `margin`, `spacing`, `columns`, `tilecount` and the `<image>`;
- animated tiles: each group of the sheet's `animations` is one tile on its first frame's cell, each frame lasting the group's `durationMs`;
- a Wang set for a sheet with an `autotile`: type `corner` for `corners`, `edge` for `sides` and `mixed` for `corners-and-sides`. Colour 1 is the lower terrain and colour 2 the upper. A corner-16 sheet without `autotile` uses corner-16's table: tile `i` has its north-west, north-east, south-west and south-east corners upper where bits 1, 2, 4 and 8 of `i` are set.

Any other image gets no `.tsx` and a warning.

**A `.tsx` the developer changed.** The preset sets the grid, the image's source and size, the tiles' animations, and its own Wang set's type, colours and `wangtile`s. It keeps everything else, such as tile properties, collision objects and other Wang sets. It records a hash of what it sets in the tileset property `assetgrove`. When a part it owns differs and the recorded hash does not match, the hand-off exits 6 with a `conflict:` problem naming `grid`, `image`, `animations` or `wangset`. An `assetgrove` property holding something else is refused the same way.

**Checks.** The check parses the `.tsx` without Tiled and applies the TMX tileset rules:

- tile size, count and columns follow from the image as Tiled computes them;
- tile ids and animation frames fall inside the tile count;
- each Wang set has a valid type, at most 254 colours and well-formed `wangid`s.

It then checks the hash and what the preset set.

## KTX2 textures

```json
{
  "textures": {
    "formats": ["png", "ktx2"],
    "ktx2": { "mode": "uastc", "mipmaps": true, "colorSpace": "srgb" }
  }
}
```

| Setting           | Default                   | Meaning                                                                                                         |
| ----------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `formats`         | `["png"]`                 | `png`, `ktx2`, or both.                                                                                         |
| `ktx2.mode`       | `uastc`                   | `uastc` (Zstandard supercompressed) or `etc1s` (BasisLZ, quality 150).                                          |
| `ktx2.mipmaps`    | `false`                   | Write the full mip chain.                                                                                       |
| `ktx2.colorSpace` | `srgb`                    | `srgb` or `linear`.                                                                                             |
| `ktx2.maxRmse`    | 4 (`uastc`), 12 (`etc1s`) | The largest RMSE, in 8-bit levels over RGBA, of the decoded texture against its source where either is visible. |

The `textures` block applies to 2D outputs (PNG and JPEG). The texture is written beside the media as `<media name>.ktx2`. `output.ktx2` holds its `path`, `sha256`, `masterSha256`, `format`, `mode`, `mipmaps`, `colorSpace`, `rmse`, `maxRmse` and `encoder`; the provenance's `renditions` records the same. When `formats` omits `png`, `output.masterInSourceOnly` is true: the PNG is still written as the library's master, and a manifest should ship `output.ktx2.path`.

- Every KTX2 is padded with transparent pixels at its right and bottom to multiples of 4, as WebGPU requires; frame rectangles stay valid.
- Every KTX2 carries an alpha channel.
- Every texture is decoded and compared with its source. One over `maxRmse` exits 2, naming the file, before anything is written.
- The encoder refuses an image over 16384 px a side, and fails at 4096x4096 (4096x2048 encodes). Either refusal stops the whole hand-off, PNG included, so leave `ktx2` out of `formats` for such art. Small art whose edge shares a 4x4 block with the padding can exceed the `uastc` limit; raise `maxRmse` or use sizes that are multiples of 4.
- The same pixels and settings give the same bytes.
- The AI mark is in the KTX2's XMP entry; KTX2 gets no C2PA credentials.
- `.ktx2` files must go to Git LFS; `init`'s rules send them there.

The encoder is [ktx2-encoder](decisions/handoff.md#ktx2-textures-basis-universal-through-ktx2-encoders-webassembly-build)'s Basis Universal WebAssembly build.

## Writer

The atlas writers are hand-written ([design decision](decisions/handoff.md#atlas-writers-are-hand-written)).

## Portable style recipes

Add this top-level field to the [target profile](target-profile.md) before picking. Use public words that describe the look used for the set. Omit the field to skip this export.

```json
{
  "styleRecipe": { "name": "woods", "style": "Muted greens, dry brush on paper" }
}
```

A pick writes `style-recipes/woods.json` under the target. A batch groups entries by target and name, with one style and library root per group. Use lowercase letters, digits and interior or trailing hyphens in the name. The last member writes the snapshot. A later hand-off with the same name replaces it. Submit the whole set together.

### Reading version 1

Parse JSON and require `format` equal to `assetgrove-style-recipe/1`. The [JSON Schema](style-recipe.schema.json) defines the fields. Their names, types, meanings, path base and hash algorithm stay stable within version 1. Ignore unfamiliar optional fields. Breaking changes get a new version.

- `name` identifies the set. Each entry in `files` gives the library ID in `name`, the media `path`, the review `state` after any pick-time approval and the recorded image `calls` in order. Review or storage changes do not update old exports. Regenerate before sharing.
- Choose a call. Use its `route` and `model` with your own provider credentials. Append a new subject to `style` for the prompt. Apply the recorded `settings` when present, including seed, requested output options, per-call pixel dimensions and tiling axes. If present, load `settings.palette` by path and verify its hash like a reference.
- Read `references` in order. Resolve every `path` from the target root using slash separators. Verify each source file against its lowercase hexadecimal `sha256` before stripping metadata or sending pictures. A call can have no pictures. An imported file can have no calls.

### Public data

The export omits private and local cards, raw prompts, arbitrary provider options and pictures or palettes that cannot be verified in the target. The writer tries recorded paths from the target root and then from the standard bible directory (`.assetgrove/art-direction`). Keep style words free of secrets and paths. Slashes and backslashes are refused. Review the snapshot and picture rights before sharing.
