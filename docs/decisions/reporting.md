# Credits and Three.js examples

## The credits report's Markdown is written by hand

- `credits.report.json` is written with `JSON.stringify`. `credits.report.md` (a heading, a list and one table) is written by hand with the library's `escapeText` (`src/library/folder.ts`), as `index.md` and `log.md` are. One escaping rule means a credit cannot forge a link.
- `markdown-table` or mdast would add dependencies for twenty lines.
- `library check` compares the JSON; the Markdown is never parsed beyond its table rows.
- The names are `credits.report.*`, not `credits.*`: `credits` is a natural asset id, whose card would be `credits.md`.

## The Three.js load test runs Three.js's loaders in Node, with no browser

The release suite proves a hand-off loads with Three.js's own loaders ([release.md](../release.md#the-release-suite)). `scripts/three-load.ts` loads every item of a hand-off directory. `test/release/three-load.test.ts` runs it on a synthetic hand-off.

- **No browser.** The repository pins none, and one would add a download to CI. The loaders run in Node given the browser services they call.
- **What Node is given:** a Web `Worker` on `worker_threads` for the Basis transcoder; `self` and `ProgressEvent`; `createImageBitmap` through core's decoders (`pngjs`, `jpeg-js`); `decodeAudioData` through `@audio/decode` 4.4.0. A format these do not decode (WebP) fails, named.
- **Offline.** `three` (0.187.0) and `@audio/decode` are exact dev dependencies. Files reach the loaders as `blob:` URLs; non-local URLs are refused.
- **Items, by file name:** glTF and GLB (failing when a declared texture fails), an `atlas-pack` index with its pages and frames, PNG and JPEG with any strip frames, KTX2 and audio. Any other media file fails, named.
- `release-suite.yml` takes a `three-handoff` input directory, which the test loads too (`ASSETGROVE_THREE_HANDOFF`).

## The Three.js guide's calls are the example page's module

[threejs.md](../threejs.md) shows the calls of `docs/examples/sample-set/threejs/character.js`. The example page imports that module, and `test/release/threejs-guide.test.ts` runs it in Node, so the sample is code that ran.

- **The fixture is a real hand-off.** `rig` fits a shipped four-legged rig with a walk, an idle and a one-shot, and `pick` writes it. The test loads the picked `.glb` and its manifest, plays each clip and compares the file's loop flags and size with the manifest's. It also loads the sample set's robot when Git LFS has fetched it.
- **No new dependency.** The test uses the load test's pinned `three` and its browser services (above). Core and the packs import nothing from Three.js.
- **The page takes Three.js from jsDelivr**, at an exact version in its import map. A static page has no install step, and Three.js's installation guide shows this route. The repository's `node_modules` would need `pnpm install` and a server at the repository root.
- **Plain JavaScript.** A browser loads the module as it is, so it has no types; the test declares the two functions it calls.
