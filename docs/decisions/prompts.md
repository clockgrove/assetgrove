# Art direction and prompts

## Generation constitutions

Art direction lives in a target-owned Markdown bible: validated YAML front matter, prose rationale, and Do's and Don'ts. Palette, outline, lighting, fog, saturation and value bounds use DTCG 2025.10 typed tokens. Profiles, specs and recipes stay JSON.

- The target owns an Agent Skill that links the bible and starting presets. DESIGN.md contributes UI colour context only.
- `assetgrove init` copies the prompt templates into the target repository, where they are versioned.
- `plan` records the compilation and model inputs. `apply` checks their hashes and authorizes generation spend; it never approves an asset.

## One style bible

`BIBLE.md` is the one style bible, and every command that takes `--bible` reads it. `plan` and `apply` compile it. The other commands read its style view (`styleBibleOf`, `src/bible-view.ts`), derived on every load and never written, so the two cannot drift.

- The view's references are the positive anchors, then each identity lock's turnaround and references. The perspective sample is left out when it names no subject.
- Requests, checks and the constitution use the palette rule when either the bible or delivery requires it, so a repair can keep the colours it requests. With `full`, `tokens.palette` sets the mood and descriptions can name other colours. With `palette`, only those inks are allowed. A framed still edit uses the same rule as staging because the reply may need resizing. Judge a converted image against its output palette so required substitutions pass review.
- The style notes render every axis, the audience and the content limits. An axis a look overrides is marked, so a spec with no look keeps the world's style.
- A JSON file given as `--bible` is refused, naming `BIBLE.md`.

## Sheet generation first

The model generates a whole animation cycle as one contact sheet, because one sheet keeps identity consistent. A per-frame reference edit is the fallback for fixing one frame. Generated contact sheets from other tools take the same import path ([sheet-import.md](../sheet-import.md)).

- A vision model proposes the families, order and mirror pairs. The author confirms them by setting the grouping file's status to `confirmed`; Assetgrove never does.
- When importing a sliced sheet, the RGB under transparency can match an outline. The matte checks therefore use background colour to detect halos and leftover background only on opaque sheets.
- A failed frame check makes `import` exit 5 and list failures by frame before the author confirms anything. `write-families` refuses a grouping that uses a failed frame.
- Registration pins a planted family by its ground footprint and a moving family by its centre of mass. Pinning the other point would slide the feet or the body.

## Finished art keeps its grid

A generated sheet needs registration, which can move and rescale even correctly sized frames. So `import` reports the preview transforms and `write-families` reports the transforms actually written. A fractional scale can distort crisp pixels, so those results direct the artist to `stage-source` when edges are crisp and scaling is fractional.

For a finished PNG or WebP grid, `stage-source` uses the still image decoders and copies complete cells into a PNG strip. Explicit frame dimensions and count prevent guessing boundaries. Zero-based row-major indices let several animation specs share a sheet. The strip is limited to 65,536 frames and 67,108,864 pixels to bound preview work and memory when cells repeat.

A tile sheet can be the artist's own work. So `import --spec` requires a declared origin, with authorship evidence for human-made art and supplier, purchase evidence and licence terms for third-party art.

## Style profile

The target profile's optional `style` (alpha mode, colour rule, edges) decides post-processing, so Assetgrove is not tied to one visual style. Without a style, the sheet import uses soft alpha and full colour, and `stage` uses binary alpha and the bible palette.

Picture checks for hand edits and change requests use the same alpha default as style processing and bounds. Pixel rendering implies binary alpha unless explicitly overridden. Other edits default to soft alpha. Resolve only rendering and alpha for this check because the palette may live in a bible that adoption does not have. Binary alpha failures include the partial pixel count in `partialAlphaPixels` so callers can read it independently of the diagnostic wording.

## A cut-out needs a ground distinct from the subject

On routes without native alpha, stills and sheets ask for a flat hex ground outside the subject palette. Choose the muted candidate in `src/image/ground.ts` whose nearest colour in OKLab is farthest away, taking the first on a tie. Count the bible palette and every non-transparent subject reference pixel, including key poses and existing directions. The sent prompt records the choice. The matte still measures the returned ground because the model can ignore the request.

On `google/gemini-3-pro-image` we made one 1024 × 1024 still per wording per subject, without image references or a seed. Both used flat illustrated game art, standing in three-quarter view with clean contours, and palette `#fffbee #e8d5b2 #8c7666`. We replaced “on a plain background” with “Use one flat, uniform #303030 background outside the subject only, exempt from the palette. No shadow, gradient or reflected background colour on the subject.”

| Subject             | Plain ground returned                                   | Requested ground returned |
| ------------------- | ------------------------------------------------------- | ------------------------- |
| Cream baby elephant | `#fbf8df`, face and body lost                           | `#303030`, intact         |
| White rabbit        | `#fbf7dd`, face and body lost, cream flecks in the ears | `#313131`, intact         |
| Ivory polar bear    | `#fcf6dc`, back and legs lost                           | `#323232`, intact         |

We compared each original with the binary matte over a contrasting colour before resizing. A clean cut-out kept the whole subject without attached ground. Plain gave **0/3** clean, with no distinct fringe on the surviving elephant and bear outlines. The hex request gave **3/3** clean with no visible charcoal tint on any edge. Edges held up in this small comparison, so we use the hex wording.

## Stage's background removal is the sheet path's matte, judged by a model

- A generated image counts as already cut out only when more than 2% of its border pixels, and at least two, are below alpha 128. It keeps its own alpha.
- Every other image is matted as opaque by the sheet import's matte (`wholeImageFigure` then `matteFigure`, `src/sheet/matte.ts`). A pale belly next to a light background then stays the subject's.
- Whether the cut-out is right is a judgement no pixel rule makes. Each candidate gets one `cutout` decision ([models.md](../models.md)). It asks whether any part of the subject is missing, or background is still attached. A yes at probability 0.5 or more is a failing `cutout` reason. It is advisory until measured ([model-backed checks](model-checks.md#model-backed-checks-advisory-at-01)).
