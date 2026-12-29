# Hand-off formats

## Layout checks and writes share template values

A pick must name the same working file that the write checks under lock, even before a card exists.
Use the profile's top-level style when present and otherwise keep `values.style`. Render the known
origin as `sourceKind` (`generated` for AI generation). This also lets stage catch path collisions
before spending. Leave the final media hash to the write because hand-off can change the bytes.

## A 3D candidate's phone preview is written as USDA, packed by `fflate`

`src/model3d/usdz.ts` writes each 3D candidate's `.usdz`: one USDA layer with `UsdPreviewSurface` materials and the model's images, in a zip of stored entries, each starting on a 64-byte boundary.

- **Package: `fflate`** 0.8.4 (MIT, no dependencies, 0.8 MB), imported only when a preview is written. Its `extra` field pads each local header to the boundary.
- **Scene: written here.** Nothing converts glTF to USD in Node:
  - three.js's `USDZExporter` draws every texture on a DOM canvas, so a textured model fails without a browser, and `three` is 21 MB.
  - `tinyusdz` on npm only loads USD into three.js.
  - Pixar's `usd-core`, Apple's `usdzconvert` and Blender are Python or native programs.
- The geometry is `posedPrimitives`' rest pose, the one the turntable renders draw, so the preview and the renders show the same model. Clips are left out.
- USDA, not binary `usdc`: a text layer is short to write and to check, and iPhones open both.
- `test/release/usdz.test.ts` checks the package layout, the size and the textures. Pixar's `usd-core` reads the sample robot's preview with no validator error.

## Existing pictures in a hand-off

Earlier family strips and pages used to repack an atlas go through the target path guard and
`readMedia`. A local LFS object must match its pointer, and family bytes must match the card
before they enter family content. An ordinary hand edit can still supply dimensions for
the recorded layout. Leaving its content out lets people adopt sibling edits in either
order and lets engines check the working file themselves. An unavailable or mismatched
LFS object is invalid input (exit 2). An absent strip still leaves the card available to metadata-only
presets, without content or layout. A replacement uses the new bytes. Presets request
media explicitly, including previous pictures used to detect edits and image or audio
dependencies imported into Godot. Indexes and text resources stay literal.

## Atlas writers are hand-written

The `atlas-json` and `aseprite-json` presets (`src/handoff/presets`) write their JSON themselves.

- The packers (`free-tex-packer`, TexturePacker wrappers, `spritesmith`) pack images into a new sheet and would repack a strip whose geometry is fixed. Aseprite tooling is the Aseprite program or readers of its export.
- The output is a few fixed-shape, byte-stable objects, and each preset reads it back and checks it ([handoff.md](../handoff.md)).

The `atlas-pack` preset does repack, so its rectangles come from `maxrects-packer` 3.0.0 (MIT, pure JavaScript). It adds frames in a fixed order, so placement is the same for the same input.

- `free-tex-packer-core` and `spritesmith` encode the page images themselves, which breaks the IPTC mark and determinism, and neither guarantees frame order.
- The multi-pack index is written by hand like the other two, and its check reads it back.

## Unity `.meta` files are written with `yaml`, and 3D goes through glTFast

The `unity` preset writes and reads a TextureImporter `.meta` with `yaml` 2.9.1. No maintained library writes Unity's importer settings, and Unity's `AssetDatabase` needs the editor and a licence.

- The preset sets only the keys it owns, so a newer Unity's added keys survive.
- IDs are derived from the media path and sprite names, so a re-hand-off or a lost `.meta` gives the same GUID and sprite IDs.
- For 3D, glTFast imports `.glb` and Unity writes the `.meta`. Writing it ourselves would pin one glTFast release's importer GUID. The preset warns when the package is missing.

## Tiled `.tsx` files are written with `fast-xml-parser`

The `tiled` preset writes and reads its `.tsx` with `fast-xml-parser` 5.12.1 (MIT, pure JavaScript). With `preserveOrder`, a merge sets only what the preset owns and keeps the developer's tile properties, objects and Wang sets. Its validator refuses a file that is not well-formed. A TMX package would add nothing: the merge needs a generic, order-preserving XML tree. Tiled is not run in CI; the check applies the TMX tileset rules to the parsed file.

## Aseprite files are parsed by `ase-parser`, composited by us

`stage-source` reads an editable Aseprite file and renders its frames as a strip. `ase-parser` 0.0.19 (MIT, no dependencies) reads the header, layers, cels, tags and palette.
The typed `ase-parser` API parses all frames at once. Assetgrove reads the canvas width and height beside the magic number first so it can reject oversized canvases before decoding.

No maintained library composites Aseprite frames, and the Aseprite tools are a native binary. So layer compositing in `src/source/aseprite.ts` is written here, for the normal blend only. A layer with another blend mode, or a visible group with its own blend mode or partial opacity, is refused rather than drawn wrongly. A hidden layer is not drawn.

The selected frames carry their durations and the tag's direction through hand-off. A spec's explicit `frames.durationMs` overrides the source, but a profile default cannot override the artist's timing. The library version records the effective frame layout and projects it into the card lock so a new SpriteFrames resource can rebuild earlier families even after a timing-only edit. Aseprite JSON writes the tag direction. Atlas animation lists express one cycle in playback order so a ping-pong strip can reuse its cells. A preset that loses timing or direction warns by name so the developer knows which export to change.

## KTX2 textures: Basis Universal through `ktx2-encoder`'s WebAssembly build

- **Library: `ktx2-encoder`** 0.6.0, pinned exactly (MIT; it bundles a WebAssembly build of Basis Universal, Apache-2.0). Binomial publishes no npm encoder, and `@loaders.gl/textures` fetches its WebAssembly from a CDN. three.js and glTF-Transform ship the transcoder only. The KTX-Software tools and `basisu` are native.
- **Its module, not its wrapper.** The build prints progress to stdout, corrupting `--json` output. So `src/image/ktx2.ts` instantiates the bundled `dist/basis/basis_encoder.js` with output silenced. That path is not in the package's `exports`; the exact pin keeps it.
- **Determinism.** The build is single-threaded: same pixels and settings, same bytes. `KTX2_ENCODER` records the version in each entry.
- **The check.** Each texture's full-size level is transcoded by the same build and compared with its source (RMSE over RGBA). The limit is `textures.ktx2.maxRmse`, by default 4 for UASTC and 12 for ETC1S (`DEFAULT_MAX_RMSE`). A texture above it is refused before anything is written. Mip levels are not compared.
- KTX2 carries the AI mark in its `XMP` key-value entry and takes no C2PA manifest.

## Matching 3D animations

LOD checks and hand-off measurements match the nth occurrence of a clip name to the nth animation with that name in file order. Names can repeat, and a manifest can omit or reorder clips. Each match consumes one animation so a missing take cannot borrow another take’s length or samples.

## Compressed 3D hand-off: meshopt and KTX2 through glTF-Transform

- **Libraries.** glTF-Transform's `EXTMeshoptCompression` (4.5.1) with meshoptimizer's WebAssembly (1.3.0), and `KHRTextureBasisu` with the `ktx2-encoder` build above. `gltfpack` optimises the whole scene, so the file checked would not be the file handed off; `@gltf-transform/functions` quantizes and shells out to native tools.
- **Lossless.** Meshopt without quantization or filters, so QA stays true to the file handed off.
- **Only material textures** become KTX2: a material slot gives the colour space.
- **The self-check.** Each compressed `.glb` is validated and measured against the uncompressed file, each texture compared by RMSE; a file that differs is refused before anything is written.
- glTF-Transform drops an image's `uri`, `MSFT_lod` and `asset.generator`; the hand-off restores them.
