# Look tools

## Hand-written segmentation in `look segment`

`look segment` finds the art in a reference image with two classical passes: a flood fill from the image's edges through the border's most common colour (the background), then a test for a band of one colour just inside it (a mat, frame or torn paper border). Both are written in the repository, about 250 lines (`src/image/segment.ts`), over the raster already decoded by `pngjs`, `jpeg-js` and `@jsquash/webp`, which are existing dependencies.

- **Looked at.** `sharp` needs a native binary. `jimp` and `image-js` add a dependency and a second decoder for two short passes; neither offers the band test, and the flood fill is the smaller part. `opencv.js` is an 8 MB WASM build for two classical passes.
- **Determinism.** The mask, the preview and the printed parts are byte-for-byte the same on every run and machine. A fixed scan order over 8-bit pixels and integer dimming give that; no library looked at promises byte-identical output.
- **Revisit** if segmentation needs more than these two passes (for example soft edges or learned detection), as that justifies a library.

## Colour measurement in `look sample` uses colorjs.io

`look sample` converts sRGB to XYZ, OKLab and OKLCH, measures colour differences (ΔE OK) and adapts colours to a white point (the Bradford transform) with `colorjs.io` (MIT, maintained by the editors of CSS Color 4). Only the clustering is written in the repository: weighted k-means over an OKLab grid with deterministic seeds, then merging clusters closer than ΔE OK 0.05.

- **Looked at.** `culori` has OKLab and ΔE but no chromatic adaptation. `chroma-js` has neither ΔE OK nor adaptation. Clustering packages (`ml-kmeans`, `skmeans`) seed at random, add a dependency for a short loop, and do not merge by colour difference.
- **Loading.** colorjs.io's type declarations reference the DOM library, which clashes with Node's web types under this repository's `tsconfig.json`. `src/image/sample.ts` imports it by a specifier TypeScript does not follow and declares the few functions it uses.
- **Determinism.** Fixed seeds, a fixed iteration cap and key-ordered sums give byte-identical output on the same image and options.
- **Revisit** if colorjs.io's types stop referencing the DOM library: import it statically then.
