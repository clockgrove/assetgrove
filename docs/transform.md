# Media transformation (images and audio)

The transform core runs deterministic operations on any image, and on any PCM WAV ([below](#audio)). Operations chain into recipes, declared as JSON. Each operation records one provenance step. The sheet import ([sheet-import.md](sheet-import.md)) is built on it.

## Commands

```sh
# One operation. With --profile, the profile's style and frame size supply the defaults.
assetgrove op matte hand-painted.png --out clean.png
assetgrove op trim clean.png --out trimmed.png --params '{"margin": 2}' --profile profile.json

# A recipe file.
assetgrove recipe sheet-to-renditions.json sheet.png --out out/ --profile profile.json

# Every operation, its parameter schema, and the engines that implement it.
assetgrove ops --json
```

- When `--out` has an extension, it is the single output, and the extension must match the output's format. Otherwise `--out` is a directory and each output is `<name>.<extension>` there.
- A header declaring more than 67,108,864 pixels exits 2 before decoding. The error gives the dimensions and limit.
- An input keeps its format when an engine can encode it; JPEG is written as PNG unless a `convert` step says otherwise.
- Outputs are named after the source: `slice` adds `-f001`, `-f002`…, `renditions` adds `@1x` and `@2x`, `join` adds `-strip` or `-sheet`.
- For each input, the transform reads the picked provenance file or manifest, falling back to `<source>.provenance.json` when no location is recorded. If a current review exists, a missing fallback record stops the transform. It lists each record file and its SHA-256 under `sources[].provenance` and keeps the supplier’s terms.
- The provenance record goes beside the output as `<out>.provenance.json`, or `<dir>/provenance.json`.
- An input file is never overwritten.

## Operations

`assetgrove ops --json` lists each operation's parameters and defaults. Unknown parameters are refused. "Each" operations run per image; "all" operations take every image together.

| Operation     | Scope | What it does                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `crop`        | each  | Cuts out `x`, `y`, `width`, `height`.                                                                                                                                                                                                                                                                                                                                                                                          |
| `trim`        | each  | Cuts to the box of pixels at or above the alpha `threshold` (default: the style's), keeping `margin` px.                                                                                                                                                                                                                                                                                                                       |
| `pad`         | each  | Adds transparent `top`, `right`, `bottom` and `left` px.                                                                                                                                                                                                                                                                                                                                                                       |
| `scale`       | each  | Resamples by one of `factor`, `width` or `height`, keeping the aspect. `filter` defaults to the style's edges: `crisp` (nearest neighbour) or `antialiased` (premultiplied).                                                                                                                                                                                                                                                   |
| `slice`       | each  | Splits a sheet into figures, dropping labels, specks and background, with the sheet import's parameters.                                                                                                                                                                                                                                                                                                                       |
| `matte`       | each  | Removes the background to the style, unmixing soft edges and removing halo and fringe, and runs the halo and leftover-background checks. A sliced figure is matted with its slice mask.                                                                                                                                                                                                                                        |
| `regrid`      | each  | Puts generated pixel art back on its true grid: detects the art-pixel size and offset, then resamples to one colour per art pixel. An image with no larger grid passes unchanged. The step's `report` holds the `grid` (`size`, `offset`, `cells`) or `grid: null`, the `reason` and `rejected` ([design decision](decisions/stills.md#pixel-art-is-put-back-on-its-grid-by-xpritepixelate)).                                  |
| `fit-art`     | all   | Fits pixel art (each image a frame's cropped art) to the asked `height`: recovers any grid left, then, when the tallest on a recovered grid is over a sixth taller, resamples those by one factor onto the asked grid. Art with no recovered grid is left as is. Never enlarges. `report`: `height`, `factor`, each size `from` and `to` ([design decision](decisions/stills.md#pixel-art-comes-out-at-the-asked-art-height)). |
| `apply-style` | each  | Re-applies the style's binary alpha and palette snap, and clears the colour of transparent pixels.                                                                                                                                                                                                                                                                                                                             |
| `register`    | all   | Puts every image into one `frame` size at one common scale, with its feet baseline and pin point on `anchor` (default: bottom centre). `pins` is `center` (default) or `footprint` per image; `families` normalises scale per family. Records each image's jitter.                                                                                                                                                             |
| `join`        | all   | Lays the images left to right in `columns` columns (default: one row). Cells are the size of the largest image.                                                                                                                                                                                                                                                                                                                |
| `flip`        | each  | Mirrors each image: `direction` `horizontal` (default) or `vertical`.                                                                                                                                                                                                                                                                                                                                                          |
| `renditions`  | each  | One copy per entry in `scales` (default `[1, 2]`), treating the input as 1x.                                                                                                                                                                                                                                                                                                                                                   |
| `convert`     | each  | Sets the output format by extension or media type. The in-house engine encodes PNG and lossless WebP.                                                                                                                                                                                                                                                                                                                          |

## Audio

The audio engine, `assetgrove-audio`, reads and writes PCM WAV through `wavefile`: 8, 16, 24 or 32-bit integer, or 32 or 64-bit float. Compressed WAV is refused. An output keeps its source's sample rate and bit depth unless an operation changes them. It is written with only its `fmt ` and `data` chunks, plus the AI mark when a source type is declared.

`op` and `recipe` take WAV inputs as they take images. A run's inputs are all WAV or all images.

```sh
assetgrove op gain take.wav --out take-gained.wav \
  --params '{"target": -23, "truePeakCeiling": -1, "encoderHeadroom": 1}'
assetgrove op loop take.wav --out loop.wav \
  --params '{"bars": 4, "beatsPerBar": 4, "bpm": 140, "crossfadeMs": 50, "curve": "equal-gain"}'
```

| Operation      | Scope | What it does                                                                                                                                                                                                                                                                                                              |
| -------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `trim-silence` | each  | Cuts leading and trailing frames below `floorDb` (default −60 dBFS), keeping `marginMs` (default 10).                                                                                                                                                                                                                     |
| `fade`         | each  | Fades in over `inMs` and out over `outMs` (default 10 each), linearly.                                                                                                                                                                                                                                                    |
| `cut`          | each  | Cuts a sound longer than `seconds` at the last zero crossing within `windowMs` (default 10) before it, then fades out over `fadeMs` (default 50); a shorter sound is kept. A model that picks its own length (Lyria) has its track cut so.                                                                                |
| `fit`          | each  | Trims the end or pads silence so the sound is exactly `frames` long; Lyria stem edits keep their parent's length so.                                                                                                                                                                                                      |
| `gain`         | each  | Gains to `target` LUFS, measured `integrated` (default) or `momentary` (the loudest 400 ms window, for an `sfx`). No limiter: it refuses when true peak would pass `truePeakCeiling` minus `encoderHeadroom`.                                                                                                             |
| `mono`         | each  | Folds to one channel, the mean of the channels.                                                                                                                                                                                                                                                                           |
| `resample`     | each  | Changes the sample rate to `sampleRate` with libsamplerate. `converter` is `sinc-best` (default), `sinc-medium` or `sinc-fastest`.                                                                                                                                                                                        |
| `encode`       | each  | Writes an Ogg Vorbis rendition at `quality` (−1 to 10, default 5) through `@audio/encode-ogg`. It must be a recipe's last step, and takes at most two channels. The same samples and quality give the same bytes.                                                                                                         |
| `loop`         | each  | Makes a seamless loop from a file generated with an overhang: `floor(bars × beatsPerBar × 60 / bpm × sampleRate)` frames, or `floor(seconds × sampleRate)`. It folds the overhang into the head over `crossfadeMs`, `curve` `equal-gain` (music) or `equal-power` (ambience). The loop is written to a RIFF `smpl` chunk. |

Loudness comes from `@audio/loudness-lufs` (ITU-R BS.1770-4, gated) and true peak from `@audio/loudness-truepeak` (4× oversampled). `test/release/audio-loudness.test.ts` runs the EBU Tech 3341 test vectors.

Audio steps are chained by sample hashes: the SHA-256 of `pcm <bitDepth> <channels>x<sampleRate>\n` followed by the `data` chunk's samples. Other chunks never change it. Sources and outputs record `samples` in place of `pixels`.

## Recipes

```json
{
  "format": "assetgrove-recipe/1",
  "name": "sheet-to-renditions",
  "steps": [
    { "op": "slice" },
    { "op": "matte" },
    { "op": "register", "params": { "frame": { "width": 64, "height": 64 } } },
    { "op": "trim" },
    { "op": "pad", "params": { "top": 2, "right": 2, "bottom": 2, "left": 2 } },
    { "op": "scale", "params": { "factor": 0.5 } },
    { "op": "renditions", "params": { "scales": [1, 2] } },
    { "op": "convert", "params": { "format": "webp" } }
  ]
}
```

Every step is checked against its operation's schema before anything runs. A step may name an `engine`; otherwise the first engine that implements the operation runs it. The same input, recipe and engine versions give the same output bytes, and the provenance holds no time.

## Named renditions from a mezzanine version

`rendition` builds a recipe from a recipe directory against a source pinned by its SHA-256:

```sh
assetgrove rendition --recipes .assetgrove/recipes --recipe icon \
  --source mezzanine/hero.png --source-sha256 <64-hex-sha256> --out build/icons \
  --preview --json
```

- `--recipe` is a recipe file's stem. Remove `--preview` to write.
- `--preview` runs the transform in memory and reports the output paths, byte hashes and provenance path, writing nothing.
- Outputs go to `<out>/<digest>/`, named `rendition` plus any operation suffixes, with a `provenance.json`. The digest covers the source bytes, the resolved recipe, the engine and encoder versions, the style and the disclosure, so any change gives a new directory. Recipe formatting and key order do not.
- The rendition saves the picked record or sidecar under `sourceProvenance`. Use `--source-provenance` to supply a record explicitly. It must identify the same source bytes and cannot remove a picked supplier’s terms.
- An undeclared source needs `--digital-source-type`.
- A WAV source takes a recipe of audio operations; an image source takes only raster ones.
- `rendition` writes build files only; it never selects, approves or adds a library version.

**Ogg Vorbis renditions.** A recipe ending in `encode` turns a WAV master into an Ogg:

```json
{
  "format": "assetgrove-recipe/1",
  "steps": [{ "op": "encode", "params": { "quality": 6 } }]
}
```

The Ogg carries the AI mark as Vorbis comments. With `contentCredentials` configured, it also gets a C2PA sidecar, `<stem>.c2pa` ([disclosure.md](disclosure.md#content-credentials)). The output's `contentCredentials` names the sidecar, its sha256 and the signer. A rebuild keeps a sidecar that still holds for the same bytes and certificate. A preview signs nothing: it reports the sidecar's sha256 only when the one already in `<out>/<digest>/` still holds.

## Delivery sets from exact library versions

A selection file names the asset versions to deliver and the recipe for each:

```json
{
  "format": "assetgrove-delivery/1",
  "recipes": "recipes",
  "items": [
    {
      "asset": "../target/assets/lantern.md",
      "version": 1,
      "recipe": "icon",
      "to": "icons",
      "name": "lantern"
    }
  ]
}
```

`recipes` and each `asset` (a card) are relative to the selection file. `version` is a stack number or a sha256. `to` is a folder under the delivery root (`.` for the root). `name` and `digitalSourceType` are optional. A version's bytes come from the library media file or the local `.git/lfs/objects`; nothing is fetched.

```sh
assetgrove deliver --selection delivery.json --out build/delivery --preview --json
```

`--preview` resolves every item and writes nothing. Problems are reported for all items at once, with exit 2: `asset_missing`, `version_missing`, `object_missing`, `recipe_missing`, `item_invalid` and `output_collision`. Without `--preview`, a delivery with any problem writes nothing; otherwise it writes every output, then `delivery.json`.

`delivery.json` (`assetgrove-delivery-manifest/1`) lists per item the asset id, version, mezzanine sha256, recipe name and sha256, rendition digest, build and outputs. It holds no time and no path outside the delivery, so the same versions and recipes give the same files. An existing file with the same bytes is accepted; different bytes, or a path used twice, is `output_collision`. Delivery never adds a version or changes a pick.

### The release gate

A delivery without `--preview` or `--draft` is a release delivery. It refuses, writing nothing, an item whose selected version fails a check. The result's `policy` lists each check with its status, the asset, version, message and `evidence`:

| Check            | Applies                                             | Fails when                                                                                                                                                                          | Code                   |
| ---------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `placeholder`    | always                                              | A person marked the version a placeholder (`review --placeholder`, [library.md](library.md#review-actions)).                                                                        | `placeholder_selected` |
| `origin-terms`   | the card's origin is third-party or does not parse  | The supplier's terms do not say `yes` to commercial use, modification and redistribution; unstated redistribution counts as no ([sheet-import.md](sheet-import.md#supplier-terms)). | `origin_terms`         |
| `approval`       | the `--profile`'s `release.requireApproval` is true | The version's status ([library.md](library.md#review-records)) is not `approved`.                                                                                                   | `version_unapproved`   |
| `license-window` | the `--profile` lists `release.licenseWindows`      | The card has no `license`, it does not parse as SPDX, or it fails on the delivery date.                                                                                             | `license_window`       |

A placeholder mark is on one exact version, so selecting another version clears it.

The card's `license` is parsed with `spdx-expression-parse`. A licence id passes when every window naming it holds on the delivery date in `release.timeZone`; an id no window names passes. `AND` needs every part to pass; `OR` needs one, and the evidence names it. The gate only reads approvals a person recorded.

`--preview` and `--draft` report the same `policy` but never refuse on it. The result's `release` is true only for a release delivery that passed and was written. A draft writes like a release, and its `delivery.json` carries `"draft": true`.

## Provenance

The record (`generator: "transform"`) lists:

- `sources`: each input's path, file SHA-256, media type, pixel hash and decoding engine (`decodedBy`);
- `style`: the style the operations followed;
- `steps`: per operation, `op`, `params` with defaults filled in, `engine`, the input and output pixel hashes, and sometimes a `report`;
- `outputs`: each file's path, SHA-256, media type, size, pixel hash, encoding engine (`encodedBy`) and measurements.

A pixel hash is the SHA-256 of `rgba8 <width>x<height>\n` followed by the RGBA bytes. Embedded metadata never changes it; a file's `sha256` covers the whole file. Strips from the sheet import carry the same `steps` in their provenance.

## Digital Source Type disclosure

An asset with a known source type carries `digitalSourceType` in provenance and the same IPTC URI in its embedded mark ([disclosure.md](disclosure.md#the-marks)). From the [IPTC vocabulary](https://cv.iptc.org/newscodes/digitalsourcetype/):

| Origin                                                                    | URI                                                                                   |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Model-generated, including deterministic processing of generated pixels   | `http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia`              |
| Model edits of human-made media, or human-made and generated pixels mixed | `http://cv.iptc.org/newscodes/digitalsourcetype/compositeWithTrainedAlgorithmicMedia` |
| Declared hand-made media with deterministic transforms only               | `http://cv.iptc.org/newscodes/digitalsourcetype/digitalCreation`                      |

A recorded generation call sets `trainedAlgorithmicMedia`. Deterministic operations keep an input's source type. References that guide generation do not by themselves make a composite.

Assetgrove never infers `digitalCreation`. Declare a source type with `--digital-source-type <code or URI>`; provenance records the declaration and who made it. Without one, provenance records `undeclared` and the file gets no source type. Staging and previews still work, but writes into a target, hand-offs and packages refuse an undeclared asset.

Writing the mark is an `embed-digital-source-type` step with identical input and output pixel hashes. Operations never sign. With signing enabled, hand-off adds C2PA credentials, and `rendition` signs an Ogg's sidecar ([disclosure.md](disclosure.md#content-credentials)).

## Engines

An engine adapter (`ImageEngine` in `src/transform/types.ts`) has a name, a version, the operations it implements, its encoders by media type, and a decoder. The in-house engine, `assetgrove-raster`, decodes PNG and JPEG and encodes PNG and lossless WebP. Its version changes whenever an operation's output bytes change. Another engine runs ahead of it when passed to the runner first or named by a step. The material-maps runner registers the material and KTX2 operations ([materials.md](materials.md)).

## Programmatic use

`runOperation`, `runRecipe`, `parseRecipe` and `transformFiles` in `src/transform/run.ts`, and `runAudioRecipe` and `transformAudioFiles` in `src/audio/run.ts`, are the entry points. The CLI and the MCP tools `op`, `recipe` and `ops` call them.
