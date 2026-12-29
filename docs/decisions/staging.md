# Staging and decoding images

## Manifest palettes describe the delivered pixels

Games build colour tables from `output.palette`. Filter the allowed palette in order to colours present in pixels with nonzero alpha, using lowercase hex across stage, apply and sheet imports. Keep the whole allowed palette for model inputs, checks and plan digests. Save it separately on staged candidates so edits and hand adoption can measure the final pixels even when a previously unused bible colour appears.

## Staging a list checks every file before publishing runs

A person can review images, strips, sounds and models together. `stage-source` checks every entry and reports all failures before staging any candidate. Even for one file, unknown origin or missing digital source type exits 2 so every candidate has provenance. AI source types and a human declaration establish origin. Other files need an explicit origin.

A batch requires a shared or per-entry target. It reuses intact runs even after a pick, so editing one file stages only its new version. It returns one entry per distinct run in input order because `pick --batch` takes one candidate per run. Only the pick asks for confirmation and writes to the target.

## Staging checks the original still before decoding

A crop, mask or rotation can discard metadata. So `stage-source` inspects the original first. A single 8-bit PNG cannot preserve 16-bit PNG samples, animation in PNG or WebP, or a non-sRGB colour space without conversion. These inputs exit 2 with export guidance. Candidate reasons describe decoding or compositing without promising pixel identity.

The [container walks](metadata.md#metadata-is-removed-at-the-container-exif-reader-reads-the-orientation) expose depth, animation and colour chunks before decoders discard them. `icc` 4.0.0 (Apache-2.0) reads the colour space and profile description, including multilingual descriptions. A name alone cannot establish sRGB. `icc` omits the matrix and transfer curves, and LittleCMS needs a native library. A bounded tag comparison therefore accepts only the known sRGB matrix and curves from LittleCMS’s `cmsCreate_sRGBProfile`, refusing unverified profiles and alternative transforms. EXIF interoperability index R03 identifies Adobe RGB even with an uncalibrated colour space. PNG profile inflation stops at 16 MiB to bound memory. Unspecified colour primaries or transfer characteristics keep decoder defaults.

`op`, `recipe` and `import` apply EXIF orientation once on input, like staging, so stripping the tag leaves the picture upright. Internal rasters and library media still use stored coordinates.

## WebP stills are decoded by libwebp through `@jsquash/webp`

`stage-source` takes a still as a PNG (`pngjs` 7.0.0), JPEG (`jpeg-js` 0.4.4) or WebP.

- **WebP: `@jsquash/webp`** 1.5.0, pinned exactly (Apache-2.0), Squoosh's WebAssembly build of libwebp. `src/image/webp-decode.ts` hands it the package's own `.wasm`, so it fetches nothing.
- Not `sharp` (a native binary), nor a hand-written VP8/VP8L decoder while a library fits.
- The decoded pixels are staged as a PNG, so every raster path takes the still. `sourceFile.sha256` keeps the original file's hash.

## HEIC and HEIF images are decoded by libheif through `libheif-js`

A HEIC or HEIF, a phone's default photo format, is read wherever a source or reference image is (`src/image/decode.ts`).

- **Decoder: `libheif-js`** 1.23.7, pinned exactly (LGPL-3.0): libheif and libde265 as WebAssembly, about 9 MB unpacked, with no install script, native binary or dependency. `src/image/heif-decode.ts` imports it only when such a file is read.
- **LGPL.** The audio rules pass over LGPL packages where a permissive one fits; none does here. Core's build bundles no dependency, so it stays a separate, replaceable package. A bundler of the CLI should leave it external.
- **Not the MIT decoders**, measured on libheif-written files and phone photos: `@stacksjs/ts-heic` 0.0.4 ignores the crop box (`clap`) and refuses 10-bit files; `@ohah/heic` 0.2.0 mirrors on the other axis from libheif and FFmpeg. Each is under three months old.
- **Not `heic-decode`**, the usual wrapper: it leaves `libheif-js` unpinned and uses its `HeifDecoder` class, which prints a failure to standard output, where a command's JSON and the MCP server's messages go. Core calls libheif's own functions.
- **As displayed.** libheif applies the file's rotation, mirror and crop (`irot`, `imir`, `clap`), not the EXIF orientation. References lose the profile. For staging, libheif’s WebAssembly getters expose the primary image’s ICC or `nclx` profile so Display P3 is refused.

## A HEIC or HEIF reference goes on as a JPEG, its region as a PNG

No provider, contact sheet or raster path reads a HEIC or HEIF file itself, so its decoded pixels go on (`readSourceImage`, `loadReference`).

- A region or mask gives a lossless PNG, as any image's does. So does a whole image a command takes as the asset (`stage-source`, `import --sheet`).
- A whole image a model is sent or a bible keeps (a photo, an anchor, a reference) is written as a JPEG at quality 92, or as a PNG when a pixel is not opaque, which a JPEG cannot hold (`encodeDisplayed`).
- Measured on a 12-megapixel phone photo of 1.3 MB: 1.7 MB as that JPEG, 31.7 MB as a PNG (`encodePng`), which a provider may refuse for its size.
- Records keep the file's own sha256 and media type; a call's reference hash is of the bytes sent.

## Edge fringe against the matte's background

`edge-halo` measures a soft edge pixel against nearby opaque colours. That misses a pale fringe on a pale subject and fails painterly soft edges, so a matted frame gets a second measure.

**The measure.** A frame's provenance may record the background its matte removed: the last `matte` step with `mode: "unmix"`, or `stage`'s `parameters.matteBackgrounds`. The check then counts edge pixels strictly closer to that background than to every opaque interior colour within 4 px. A frame fails when that share is over `animation.thresholds.edgeFringeShare`. It is exact.

- A frame with no recorded background keeps the `edgeHaloShare` measure on the paths that run it (sheet writes, `animation-qa`, `fix-frame`). The two measures differ, so each has its own threshold.
- **The default, 0.08**, comes from `test/fixtures/fringe.ts`: a backdrop fringe measures 21.7%, clean mattes and painted soft strokes 0%. Changing it means re-measuring them (`test/release/animation-fringe.test.ts`).

**Binary alpha.** Under a binary-alpha style, `stage` and `apply` measure each frame as the matte left it, at the model's resolution. On the styled, scaled-down strip, a dark outline counts as fringe on a dark backdrop. `animation-qa` and `fix-frame` read an already-styled strip, so under binary alpha they measure no fringe.
