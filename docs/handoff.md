# Generic hand-off presets

Besides `manifest`, core has two presets that write sprite-atlas JSON beside a sprite strip, for engines and tools that read a standard atlas rather than a game's own manifest, one, `atlas-pack`, that packs the target's sprites onto shared pages ([below](#packed-atlas-pages)), `unity`, which writes the import settings a Unity project reads ([below](#unity)), and `tiled`, which writes a Tiled tileset beside a tile sheet ([below](#tiled)). List them in the target profile's `handoff` ([target-profile.md](target-profile.md#hand-off-presets)):

```json
"handoff": [{ "preset": "atlas-json", "options": { "shape": "array" } }]
```

Both write from the strip's own geometry (`frames` width, height, count and `durationMs`); nothing is repacked. Both support the kinds whose frames trait is `strip`: an entry that names no `kinds` is left out of a hand-off of any other kind, and an entry that names `kinds` for a kind without frame geometry (a still, a 3D model) is invalid input (exit 2). The JSON is written beside the media, at the media path with `.atlas.json` or `.aseprite.json` in place of the extension.

| Preset          | Option `shape`              | Writes                                                                                                                                                              |
| --------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `atlas-json`    | `hash` (default) or `array` | `frames` named `<assetId>_<nnn>`, each with `frame`, `rotated`, `trimmed`, `spriteSourceSize` and `sourceSize`; `meta`; `animations`                                |
| `aseprite-json` | `array` (default) or `hash` | the same, including `animations`, with a `duration` in milliseconds on each frame and `meta.frameTags`, one tag named for the animation, `from` 0 to `to` count - 1 |

`meta` holds `app` (`assetgrove`), `version`, `image` (the strip's file name, in the same directory), `format` (`RGBA8888`), `size` (`w`, `h`) and `scale` (`"1"`). `animations` maps the animation (the spec's `animationFamily`, else its `assetId`) to its frame names in order.

## A strip's bounds

A sprite strip's `output.bounds` (`x`, `y`, `width`, `height`, in pixels) says where its figure sits within a frame, so a game can place and collide it: the smallest box, relative to a frame's top-left, holding the figure in every frame. It is the union of each frame's own box, so a figure that moves between frames widens it, and it never spans the strip. A pixel counts as figure when its alpha is at or above the profile's `style.alpha.threshold` (1 for soft alpha and 128 for binary unless set), on every path that writes a strip: `stage` with or without a style, `plan` and `apply`, sheet import (`write-families`), `stage-source` and `render-sprite`. A fainter pixel under soft alpha stays in the image; the box only leaves it out. A manifest template reads it as `{{output.bounds}}`.

## Checks

Each preset reads the JSON and the PNG back. A problem exits 6 `handoff_check_failed` and the validator does not run. The checks are: the **shape** (`frames` is an object or an array as chosen), the **size** (`meta.size`, and the PNG's own width and height, equal frame width times count by frame height), every frame's **rectangle** (`x` is index times frame width, `y` is 0), the **frame count**, the **image path** (`meta.image` is a relative path with `/` that names the written PNG), and the **tag coverage** (`animations` holds exactly the animation the preset wrote, listing every frame name in order, so a missing `animations`, a renamed animation or a dropped frame fails; `meta.frameTags` cover frames 0 to count - 1 without naming a frame outside that range, and each frame has its `duration`).

## Engines

Phaser reads both: `load.atlas` takes `atlas-json` in either shape, and `load.aseprite` takes `aseprite-json` (`array` shape, with its `frameTags`). PixiJS's `Spritesheet` reads `atlas-json` with the `hash` shape and its `animations`.

Three.js loads a hand-off with its own loaders: `GLTFLoader` (meshopt and KTX2 included), `KTX2Loader` and `ImageBitmapLoader` for the atlas pages and strips, and `AudioLoader`. The release suite runs `test/release/three-load.test.ts`, which uses `node scripts/three-load.ts <dir>`; it loads every item of a hand-off directory and names each one that fails with the loader's error ([decisions.md](decisions.md#the-threejs-load-test-runs-threejss-loaders-in-node-with-no-browser-745)).

## Packed atlas pages

A browser or mobile game loads a few texture pages, not one image per asset. The `atlas-pack` preset packs the sprites handed off into the target through it, from every image kind, onto shared PNG pages, and writes one index that says where every frame is:

```json
"handoff": [{ "preset": "atlas-pack", "options": { "index": "atlas/sprites.json", "maxSize": 2048, "padding": 2 } }]
```

| Option    | Default              | Meaning                                                                                                                                                |
| --------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `index`   | `atlas/sprites.json` | the index, relative to the target; the pages are written beside it as `<index without .json>-<n>.png`, n from 0                                        |
| `maxSize` | `2048`               | the largest page width and height, in pixels (2048 is the size every WebGL 2 device supports)                                                          |
| `padding` | `2`                  | transparent pixels between frames, so filtered textures do not bleed into each other                                                                   |
| `formats` | `["png"]`            | `png`, `ktx2` or both; `ktx2` also writes each page as `<page>.ktx2` with the profile's `textures.ktx2` settings (see [KTX2 textures](#ktx2-textures)) |

Each hand-off repacks the target's sprites: the ones already in the index, their pixels read back from the pages, and this hand-off's sprite in place of any earlier version of the same library id. A sprite is named by its library id: `<assetId>-<animationFamily>`, or `<assetId>` when the spec names no family; `meta.sprites` maps each sprite id to its `assetId` and `animationFamily`, so the name is never split at a hyphen. A sprite recovered from an index without this record gets it when it is handed off again. A strip's frames are `<id>_<nnn>`, and a still is one frame named `<id>`. Frames are copied unchanged, with no resampling, trimming or rotation. Packing uses [maxrects-packer](https://github.com/soimy/maxrects-packer), with the sprites sorted by id. A strip that does not fit the rest of a page continues on the next one, and each page is cropped to the area it uses. The same picks and profile give byte-identical pages and index as the preset writes them. Core then signs each page's content credentials. A page whose pixels and claim are unchanged keeps the bytes already in the target, but two fresh targets get two different signatures. A frame wider or taller than `maxSize` is refused before anything is written (exit 2 `invalid_input`), naming the frame.

The index is TexturePacker's JSON multi-pack format. `textures` lists one array-format sheet per page, each with `image` (the page's file name beside the index), `ktx2` (the KTX2 page's file name, when `formats` includes `ktx2`), `repackSource` (the PNG page's file name, when `formats` omits `png`), `format` (`RGBA8888`), `size`, `scale`, `frames` and `checksums` (the SHA-256 of each page file of the sheet, by file name: the PNG page and, with `ktx2`, the KTX2 page, of the bytes exactly as written, after core signs them). Each frame has `filename`, `frame`, `rotated`, `trimmed`, `spriteSourceSize`, `sourceSize`, `sha256` (the hash of its pixels) and, in a strip, its `duration` in milliseconds. `animations` maps each strip's id to its frame names in order, and `meta` holds `app`, `version`, `maxSize`, `padding`, `sources` (each sprite's digital source type and models) and `sprites` (each sprite id's `assetId` and `animationFamily`, absent without a family, so a consumer never splits the name). Phaser and PixiJS ignore `sprites`. Phaser reads it with `load.multiatlas`. PixiJS's `Spritesheet` does not read it as written: it takes one JSON file per page with `image` and `size` under `meta`.

With `formats` of `["ktx2"]`, `image` names the KTX2 page, and Phaser should load that. The PNG pages are still written beside it as the repack source, as the frame hashes are checked against them, and each sheet's `repackSource` names its PNG page: a build ships `image` and leaves the files `repackSource` names out, as a manifest ships `output.ktx2.path` when `output.masterInSourceOnly` is true. Each KTX2 page is decoded and compared with its page; one outside the profile's `textures.ktx2` error is refused (exit 2 `invalid_input`), naming the page, before anything is written.

A hand-off recovers the earlier sprites' pixels only when they still hash to each frame's `sha256`. A page replaced or edited without its index (an interrupted hand-off, a restore of one file) is refused with exit 2 `invalid_input`, naming the frame, rather than repacked as the earlier sprite. Hand off the page and index together, or remove both and hand off every sprite again. Likewise, each page's AI mark must still be its sprites' `meta.sources` combined, and `meta.sources` takes only full IPTC source terms (or `undeclared`): an index edited without its pages, such as a sprite's source type changed by hand or by a bad merge, is refused the same way, so a repacked page is never marked with sources its pages were not signed with.

The check reads the index and every page back; each page file must hash to its `checksums` entry; with `ktx2` it also reads each KTX2 page, which must exist, decode at its PNG page's size padded to multiples of 4 and be within the error of that page, and `image` must name the page that `formats` says, and `repackSource` the PNG page exactly when `formats` omits `png`. Each page must decode at its `size`, within `maxSize`, and each frame's rectangle must lie inside its page. Every frame's pixels must hash to its `sha256`. This hand-off's frames must be listed in order, with their durations, and their pixels must equal the media's. A page that holds only this hand-off's sprite carries its AI mark and content credentials. A page shared with other sprites carries their source types combined, as core combines them elsewhere (a generated sprite beside a person's work makes the page `compositeWithTrainedAlgorithmicMedia`), and every model of its sprites; core signs the page's content credentials with that mark and reads it back. Each asset's provenance stays the record of its own source. A page left over after a repack needs fewer pages is not deleted, and the index does not name it. A `pick --batch` whose entries write the same index, and a `write-families` of several families into a target that lists `atlas-pack`, share it: each entry or family is packed reading the earlier ones' pages, and the last one writes the index and pages once with every sprite. The earlier ones write none of the pages and are checked against them after it; one confirmation covers the whole call. A write that fails after the shared pages are written stops there and lists, in `unwrittenInAtlas`, the ones whose sprites the pages hold unwritten: `pick --batch` numbers its entries (`writer`, `entries`, `files`), `write-families` names its families (`writer`, `families`, `files`). Write those again, once the failure is fixed; each repacks its own sprite in place.

### Checking committed atlases in CI

`assetgrove atlas check` re-reads the atlases a target has committed, as a game's CI checks them out, against their indexes and the library's picks:

```sh
assetgrove atlas check --target . --profile .assetgrove/profile.json
```

For each `atlas-pack` preset the profile lists, it reads the index and every page it names. It fails (exit 6 `handoff_check_failed`) and names the page or frame in `error.problems` (`{preset, file, code, reference, problem}`) when a page file's SHA-256 differs from the index's `checksums` (`page_checksum_mismatch`; `page_checksum_missing` for an index without them, which a hand-off rewrites), a page is missing or does not decode at its `size`, a KTX2 page is missing (`ktx2_missing`) or does not decode or is outside the profile's `textures.ktx2` error of its PNG page (`ktx2_invalid`), a frame lies outside its page or does not hash to its `sha256`, a frame's pixels differ from its picked source (`frame_source_mismatch`, the frame as `reference`), or a picked sprite is missing from the index or a strip's index lists fewer frames than its media holds at the frame width (`sprite_missing`, the sprite or missing frame as `reference`). The frames on a page that is missing or does not decode are that page's problem, not missing sprites; a KTX2 page is still checked for presence and checksum when its PNG page is missing. A picked sprite is a library card of a kind with frames (a still or a strip) whose media is a PNG or JPEG; its id is its sprite id, a strip's frames are cut from its media in `animations` order, and a still is the whole image. Media or a page left as a Git LFS pointer reads as its local LFS object, and is otherwise unreadable. A card's media is read through the same guard as the pages: a `resource` that leaves the target or reaches the Assetgrove settings or state is refused as `source_unreadable`, never read. `--json` gives `atlases`, `sprites` (the picked sprites checked) and `problems`; with none it exits 0.

It runs offline: it reads the target and nothing else, makes no network or model call, and needs no provider keys and no signing key, so it runs in a game's CI on every pull request. A job in a hosted CI workflow, for example:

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
          node-version: 24
      - run: npx --yes @clockgrove/assetgrove@<version> atlas check --target . --profile .assetgrove/profile.json
```

The `npx` form works for every version from 0.3.2 on, the first on npm. Each version is also a [GitHub release](https://github.com/clockgrove/assetgrove/releases) with its tarballs attached, so the last step may install core's tarball from it instead, which is the route for 0.3.0 and 0.3.1:

```yaml
- run: gh release download v<version> --repo clockgrove/assetgrove --pattern 'clockgrove-assetgrove-<version>.tgz*'
  env:
    GH_TOKEN: ${{ github.token }}
- run: sha256sum -c clockgrove-assetgrove-<version>.tgz.sha256
- run: npm install --no-save ./clockgrove-assetgrove-<version>.tgz && npx assetgrove atlas check --target . --profile .assetgrove/profile.json
```

Pin the Assetgrove version the game hands off with, so the check reads the index as that version writes it. Any other CI runs the same command after fetching the LFS objects (`git lfs pull`).

## Presets and the target

Every preset's `write` is async and gets `read`, which reads a file of the target, such as an engine's `.import` file, under the rule every hand-off write follows: a path outside the target, in `.git`, or in the settings or state is refused (exit 2). A preset returns its files and core writes them: it checks each path, writes them with the media, reads them back through the preset's check and lists them under `handoff` in the result. A preset may add advisory warnings about the target there (`handoff[i].warnings`), which never fail the hand-off. A preset may also declare `usage`, which the replacement preview of `pick` calls to list where the target refers to the asset being replaced (see [library.md](library.md)). A preset may declare `doctor`, which `assetgrove doctor` calls to report the target's hygiene problems read-only, each with its path and a safe correction (see [extensions.md](extensions.md#engine-presets)). A preset may declare `supports(kind)`, which says whether it hands off a kind (`{ kind, media, frames? }`): a profile entry that names no `kinds` runs only for the kinds its preset supports, and a preset without `supports` supports every kind. A preset may declare `scope: "families"`: it then writes once for every animation family handed off for the asset so far, read from the library, not only the families of this run, so rewriting one family keeps the others in its output. `manifest`, `atlas-json`, `aseprite-json`, `atlas-pack`, `unity` and `tiled` write for one hand-off. See [extensions.md](extensions.md#engine-presets).

## Godot

The optional Godot pack, `@clockgrove/assetgrove-godot`, adds the preset `godot:sprite-frames` (families scope): one SpriteFrames per asset holding every animation family handed off so far, each frame an AtlasTexture region of its strip; an animation is named after its family, or `<action>_<facing>` (`walk_north`) for a family with a facing ([animation.md](animation.md#facing)). A pinned Godot 4.7.2 builds it headless in a scratch project, saves it and loads it back, and the preset returns the resource and the `.import` of each new strip, so the UIDs match. When the resource already exists, it is merged into: only the animations named after handed-off families change, the developer's own animations, scene data, UIDs and `.import` files are kept, and a family animation the developer edited is refused before anything is written (exit 6, a problem starting `conflict:`). Any `ERROR` line from Godot fails the hand-off (exit 6). Its preset `godot:tile-set` hands any tile sheet (an asset whose record carries the tiles pack's `layout` and `grid`, imported or generated) off as a Godot `TileSet`: the atlas source takes the grid's cell size, margin and spacing, with a tile per cell (a sheet's `animations` make one animated tile, with its frames and frame time, from its frame cells), and a sheet whose record carries `autotile` gets one terrain set in its mode (corners: Match Corners, sides: Match Sides, corners-and-sides: Match Corners and Sides; terrain 0 the lower, 1 the upper), whatever the layout's name; in an existing one only the atlas source of that atlas changes, and every other source, layer, terrain set and alternative tile is kept. The preset removes no tile and changes the animation only of a tile the sheet declares animated, so an earlier tile on a new animation's later frame cell, or an animated tile the sheet declares plain, is a `conflict:` the developer resolves in Godot (the pack's README says how). Godot reloads it and checks the source's grid and every tile with its frames, and each tile's terrain data against the input. Its preset `godot:gltf` hands any kind whose `media` is `model` (`character-3d`, `prop-3d`), or any `.glb`, to a Godot project: Godot imports it in scratch, and the hand-off fails unless the imported scene has every declared animation family by name, a `Skeleton3D` with the asset's joint count and no more meshes than declared. A new source's `.import` comes from that import, with the scene import options the preset's `import` option names; an existing `.import` is never touched, so a replaced `.glb` keeps its UID. Its preset `godot:audio` hands off an `sfx`, `ambience` or `music` version: a WAV by default, the picked master with an ambience or music loop's loop points in its RIFF `smpl` chunk and no `.import` written (Godot's default WAV compression, QOA, is lossy, and is left to the developer); with `format` `ogg`, the Ogg Vorbis rendition with its C2PA sidecar, and, when the project has none, the `.import` Godot writes in scratch with `loop`, `loop_offset`, `bpm`, `beat_count` and `bar_beats`; and for a variant set one `AudioStreamRandomizer` per subject that Godot builds, keeping its UID. Its check fails, naming the setting, when the project's existing `.import` disagrees with the version's loop points or tempo. See [its README](../packages/assetgrove-godot/README.md).

## Unity

The `unity` preset hands sprites to a Unity project with their import settings, so nothing is set by hand:

```json
"handoff": [{ "preset": "unity", "options": { "pixelsPerUnit": 16 } }]
```

| Option          | Default                                          | Meaning                                                                                     |
| --------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `project`       | `""` (the target)                                | the Unity project's folder, the one holding `Assets` and `Packages`, relative to the target |
| `pixelsPerUnit` | the profile's `camera.pixelsPerUnit`, else `100` | the sprites' Pixels Per Unit                                                                |

It supports image and model kinds. For an image it writes `<media>.meta` beside the media, the TextureImporter Unity reads: texture type Sprite (2D and UI), sprite mode Multiple, the Pixels Per Unit above, no mipmaps and no power-of-two scaling, and, for pixel art (a profile whose `style.edges` is `crisp`), Point filtering and no compression (Bilinear and normal-quality compression otherwise). The sprites are:

- a strip: one per frame, named `<assetId>_<nnn>` as `atlas-json` names them, each pivoted at the frame's pin point, `output.anchor` (the bottom centre when absent);
- a tile sheet (an output with a `layout` and a `grid`, as `godot:tile-set` reads it, imported or generated): one per grid cell, named `<assetId>_r<row>c<column>`, with the grid's margin and spacing, pivoted at its centre;
- a still: one, `<assetId>`, the whole image, pivoted at its pin point.

Unity measures a rectangle from the image's bottom-left, so a tile sheet's first row has the largest `y`.

**IDs.** A new `.meta`'s GUID is the first 16 bytes of the SHA-256 of `assetgrove:<media path>`, and each sprite's `internalID` and `spriteID` derive from its name, so a lost `.meta` is written back with the same IDs. An existing `.meta` keeps its GUID and each sprite's IDs by name. A replaced strip, still or sheet therefore keeps its references in scenes, prefabs and animation clips; a frame added to a strip gets a new sprite, and one dropped loses its own.

**A `.meta` the developer changed.** An existing `.meta` is merged: every key the preset does not set is kept, so Unity's own and the developer's other settings stay. In a sprite the preset already wrote, it sets only the name, rect, alignment and pivot, so a border, outline, physics shape or other Sprite Editor data stays. 64-bit IDs are kept digit for digit, and pivots are written as the float32 values Unity stores, so a `.meta` Unity re-serialised reads back alike. `userData` is the developer's field too: the preset writes its record there only when it is empty or holds an earlier record, and otherwise refuses with a `conflict:` problem rather than replace it. The preset records a hash of the settings it sets (those above and the sprite sheet) in the importer's `userData`, which Unity keeps. When the file no longer holds that hash and one of those settings differs from what the preset writes, the developer changed it, and the hand-off is refused before anything is written: exit 6 `handoff_check_failed`, a problem starting `conflict:` that names the setting. The developer sets it back in Unity, or removes the `.meta` (its GUID is derived again, so references to it hold). A `.meta` Unity wrote before the first hand-off is treated the same way: it is merged when its settings already match, else refused.

**Checks.** The check parses the written YAML, with no Unity install or licence: `fileFormatVersion` 2, a GUID of 32 lowercase hex digits, every setting above, the recorded hash, each sprite's name, rectangle, alignment and pivot against the hand-off's, a unique non-zero `internalID` and a unique 32-hex `spriteID` per sprite, and `nameFileIdTable` mapping each sprite to its `internalID`. A problem exits 6 `handoff_check_failed`. The preset warns, without failing, when the media is outside the project's `Assets` folder, which Unity does not import.

**3D models.** Unity reads `.glb` through [glTFast](https://docs.unity3d.com/Packages/com.unity.cloud.gltfast@latest) (`com.unity.cloud.gltfast`), which imports it with its own importer at its defaults; Unity writes the `.meta`, and a replaced `.glb` keeps it, so its GUID and references hold. The preset writes nothing for a model, and warns when the project's `Packages/manifest.json` lists neither `com.unity.cloud.gltfast` nor its older name `com.atteneder.gltfast`.

## Tiled

The `tiled` preset hands a tile sheet to [Tiled](https://www.mapeditor.org) as a tileset, so a map uses it with nothing set by hand:

```json
"handoff": [{ "preset": "tiled" }]
```

It takes no options and supports image kinds. For a tile sheet (an output with a `layout` and a `grid`, as `godot:tile-set` and `unity` read it, imported or generated; a corner-16 sheet without a grid takes its tile size) it writes `<sheet>.tsx` beside the image, in the TMX format's tileset form, named after the asset:

- the grid: `tilewidth` and `tileheight` from the cell size, `margin`, `spacing`, `columns` and `tilecount`, and `<image>` naming the sheet beside it with its size;
- animated tiles: each group of the sheet's `animations` is one animated tile, on its first frame's cell, its frames in order with the group's `durationMs` each;
- a Wang set for a terrain sheet: a sheet whose record carries `autotile` gets one Wang set named after the asset, of type `corner` for the mode `corners`, `edge` for `sides` and `mixed` for `corners-and-sides`; colour 1 is the lower terrain and colour 2 the upper (their names from `terrains`), and each cell the autotile lists gets a `wangid` with its corners' or sides' colours on the matching positions and 0 elsewhere. A corner-16 sheet staged without `autotile` is read as corner-16's table: tile `i` has its north-west, north-east, south-west and south-east corners upper where bits 1, 2, 4 and 8 of `i` are set.

Any other image gets no `.tsx`, and the preset says so in `handoff[i].warnings`.

**A `.tsx` the developer changed.** An existing `.tsx` is merged: the preset sets the tileset's grid attributes, the `<image>`'s source and size, the tiles' animations and, in the Wang set named after the asset, its type, its colours' names and colours and its `wangtile`s, and keeps everything else, such as the `<image>`'s `trans`, the Wang set's and its colours' `tile`, `class` and `probability`, such as a tile's properties, type and collision objects, the developer's own properties and Wang sets. It records a hash of what it sets in the tileset property `assetgrove`, which Tiled keeps. When the file no longer holds that hash and one of those parts differs from what the preset writes, the developer changed it in Tiled, and the hand-off is refused before anything is written: exit 6 `handoff_check_failed`, a problem starting `conflict:` that names the part (`grid`, `image`, `animations` or `wangset`). A property `assetgrove` that holds something else is the developer's, and is refused the same way rather than replaced, as is a `<tile>` carrying the developer's data whose id falls outside a grid the re-hand-off shrank (the conflict names the tile).

**Checks.** The check parses the written `.tsx` back, with no Tiled install, and applies the TMX format's tileset rules: a name, whole-number tile size, count and columns, an `<image>` with a source and size, `columns` and `tilecount` following from the image, margin, spacing and tile size as Tiled computes them (`(width - margin + spacing) / (tilewidth + spacing)`, the margin taken once; the preset refuses a sheet whose grid Tiled would read with another column or row count), every `<tile>` id unique and inside the tile count, every animation frame inside it with a positive duration, and every Wang set of type `corner`, `edge` or `mixed` with at most 254 `#rrggbb` colours (Tiled saves a new terrain set with none), each `wangtile` inside the tile count with a `wangid` of 8 of its colour indices, set only on corners in a corner set and only on sides in an edge set. Then it checks the recorded hash and what the preset set against the hand-off. A problem exits 6 `handoff_check_failed`.

## KTX2 textures

A profile asks for GPU-compressed textures for 2D outputs (PNG and JPEG) with `textures`:

```json
{
  "textures": {
    "formats": ["png", "ktx2"],
    "ktx2": { "mode": "uastc", "mipmaps": true, "colorSpace": "srgb" }
  }
}
```

| Setting           | Default                   | Meaning                                                                                                                                                  |
| ----------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `formats`         | `["png"]`                 | `png`, `ktx2`, or both.                                                                                                                                  |
| `ktx2.mode`       | `uastc`                   | `uastc` (Zstandard supercompressed) or `etc1s` (BasisLZ, quality 150).                                                                                   |
| `ktx2.mipmaps`    | `false`                   | Write the full mip chain.                                                                                                                                |
| `ktx2.colorSpace` | `srgb`                    | `srgb` (sRGB transfer function, perceptual encoding) or `linear`.                                                                                        |
| `ktx2.maxRmse`    | 4 (`uastc`), 12 (`etc1s`) | The largest RMSE, in 8-bit levels over R, G, B and A, of the decoded full-size level against its source, over the pixels where either has alpha above 0. |

The texture is written beside the media as `<media name>.ktx2`, and `output.ktx2` holds its `path`, `sha256`, `masterSha256`, `format`, `mode`, `mipmaps`, `colorSpace`, `rmse`, `maxRmse` and `encoder` (name and version); the provenance's `renditions` records the same entry. When `formats` omits `png`, `output.masterInSourceOnly` is true: the PNG is still written at `layout.media` as the library's master, and a manifest should ship `output.ktx2.path`.

Every KTX2, a single output's or an atlas page's, is padded at its right and bottom edges with transparent pixels (alpha 0, carrying the colour of the nearest edge pixel so the encoder's blocks keep the art's colours) to a width and height that are multiples of 4, which WebGPU requires of a block-compressed texture and WebGL 2 accepts; no pixel moves, so an atlas index's frame rectangles hold for the KTX2 page as for the PNG page, while `size` stays the PNG page's. Every KTX2 carries an alpha channel, even when every pixel is opaque, so every texture has one channel layout (UASTC's RGBA channel; ETC1S's RGB and alpha slices). Every texture is decoded with the Basis Universal transcoder and compared with its source, padded the same way. Where the art shares a 4x4 block with the padding, UASTC spends part of that block on the alpha change, so a source a few pixels across whose colour or alpha varies at its right or bottom edge can exceed the `uastc` limit where the same art at a multiple of 4 would not; such a source is refused like any other, and a profile raises `ktx2.maxRmse` or hands off art whose size is a multiple of 4. One outside `maxRmse` is refused (exit 2 `invalid_input`), naming the file, before anything is written. So is an image the encoder cannot take, with its size: the pinned build takes at most 16384 px a side, and fails at 4096x4096 while 4096x2048 encodes. Either refusal stops the whole hand-off, PNG included; a profile that hands off such stills or strips leaves `ktx2` out of `formats`. A pick asks Git about the `.ktx2` as it does the media, so it must go to LFS too (`init`'s rules send `*.ktx2` there). The same pixels and settings give a byte-identical file: the encoder is pinned and its version is in `encoder`. The AI mark is in the KTX2's XMP key-value entry; no C2PA credentials are written for it. The encoder is [ktx2-encoder](decisions.md#ktx2-textures-basis-universal-through-ktx2-encoders-webassembly-build-700)'s Basis Universal WebAssembly build.

## Writer

The writers are hand-written: no maintained library writes these formats, and the output is a few fixed-shape JSON objects. See [decisions.md](decisions.md#atlas-writers-are-hand-written).
