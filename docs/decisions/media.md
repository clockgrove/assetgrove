# Media formats and transformation

## Media transformation core

Operations are declared once, by name and parameter schema, in `src/transform/operations.ts`. Engines implement them behind the `ImageEngine` adapter. The in-house engine `assetgrove-raster` bumps its version whenever an operation's output bytes change, so provenance names what made each file.

- Before writing any result, compare every destination, including provenance and previews, with every source by device and inode. Sources include mask files supplied through material step parameters in op and recipe. For materials, plan every scale, compressed file, report and preview before clearing the old report or starting derivation. A repainted map may live among the previous results. Linked directories, hard links and alternate case can all name the original. For new files use the real path of the nearest existing ancestor so a linked parent remains usable.
- Recipes are JSON (`assetgrove-recipe/1`). Parameter schemas use a small JSON Schema subset kept in the repository, so recipes need no parser or validator dependency.
- Provenance chains steps by pixel hashes, so intermediate images are never encoded. Sources and written files also record their file SHA-256. The record holds no time, so reruns are byte-identical.
- WebP output is lossless VP8L from an in-house encoder: it is deterministic and needs no native dependency.

## Raster size and compression

- Before decoding, reject images declaring more than 67,108,864 pixels. Even a tiny compressed file can require hundreds of megabytes as RGBA. Before any provider call, `stage`, `plan` and `apply` check the entire strip against the same cap. Rechecking saved plans prevents paying for frames that cannot be assembled.
- Shipped PNGs keep RGBA and filter once with the pinned `pngjs` packer. Smooth rows need a deeper zlib search (level 8) over a smaller window (16 KiB) to preserve sprite detail within the size budget. Other detail uses level 6, with run-length coding for noise that resists dictionary compression. Sparse and repeating rows share filtered bytes between regular and run-length compression because either can win. Sample isolated pixels to retain level 9 where repeated patterns benefit. Model and reference inputs keep their own encoding because the call journal hashes the bytes.

## The image XMP writer stays hand-written

The marking module (`src/metadata.ts`) writes the IPTC digital source type and model names (`AISystemUsed`) with its own XMP writer. It writes PNG (`iTXt`), JPEG (APP1) and WebP (`XMP ` chunk). The prompt is never written.

`exiftool-vendored` 39.5.0 wraps a Perl program shipped as a vendored binary, and other XMP libraries read packets or write one format. Re-marking must also leave a file unchanged. So `exiftool-vendored` is a devDependency only, reading the marks back in tests.

## Which reader checks each format, and why

| Format          | Written by                                                  | Read back in tests by                 |
| --------------- | ----------------------------------------------------------- | ------------------------------------- |
| PNG, JPEG, WebP | the XMP writer in `src/metadata.ts`                         | `exiftool-vendored`                   |
| glTF, GLB       | `KHR_xmp_json_ld` in the document's JSON                    | Khronos `gltf-validator` and the JSON |
| KTX2            | `ktx-parse`: the XMP packet under the key-value entry `XMP` | `ktx-parse`                           |

- KTX2 has no second reader that runs in Node without a native binary; the test also checks the level data survives.
- glTF-Transform's `KHRXMP` rewrites the whole file through `WebIO`. To preserve exact numbers and unknown GLB chunks, we mark only JSON with Node's raw number tokens and copy subsequent chunks unchanged.
- `writeKtx2Container` writes with `ktx-parse` (2.0.0) and then sets each key-value entry's length from its bytes, so an entry of 256 bytes or more reads back whole whatever length the writer put there; `ktx-parse` reads correctly.

[C2PA credentials](credentials.md#c2pa-content-credentials-on-the-cais-webassembly-sdk) are optional.

## Loop previews are H.264 MP4 through an optional peer

- **MP4, not animated WebP.** The Claude iPhone app plays an H.264 MP4 (yuv420p, index first) when tapped, and shows no animated WebP, GIF or APNG. So a 3D clip's `<clip>-preview.mp4` and a prop's `turntable-preview.mp4` are MP4. Animation QA's sprite loops stay WebP: they keep pixel art sharp and are no pick's preview.
- **The encoder is `h264-mp4-encoder`** 1.0.12, an optional peer dependency. It is MIT, minih264 and minimp4 compiled to WebAssembly: no native binary and no WebCodecs, about 7 MB unpacked. FFmpeg's wasm build is 30 MB or more and GPL; `mp4-wasm` only muxes, encoding through WebCodecs, which Node lacks. Core writes the index first itself.
- **Without it, loops are skipped, said.** A candidate gets a passed `loop-preview` reason with the install line, and the run's result and the pick list it under `previewsSkipped`.
