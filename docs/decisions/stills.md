# Stills and editing

## Subject references can guide a fresh drawing

A still defaults to `exact` so existing designs and requests stay stable. With `concept`, generation and vision review preserve the subject and its named features while allowing a new drawing, composition and pose. Identity locks and animation frames require continuity, so planning refuses that freedom before spend.

## First still

Report independent missing inputs together in `error.missingInputs` so the author can fix the spec and bible in one pass. Mark optional guidance separately. Include blocking spec rules in planning so a missing project field surfaces alongside missing files. The still generator declares its need for subject references and a perspective sample at stage time. Single-frame extensions choose their own inputs. Planning can design a new subject. Without a spec description, its prompt carries the subject's bible description while no identity lock exists and no picture of the subject goes with the request, because nothing else says what it looks like. Once one does, `exact` follows the picture alone, so the text cannot pull against it. A camera description supplements the sample. Dry runs show the delivery palette, including any profile override. Core stills and sprite strips both map unstyled frames to the bible palette. They declare that delivery rule separately from still input checks so strips show the limit even when every frame is an edit. Other image kinds use the resolved style, which defaults to full colour. Palette mapping takes precedence over colour words in the description. Full-colour output can include other colours, so its preview labels the palette as guidance.

## Room around a generated subject

Ask for at least 10% clear on each side. Include this in the fixed directives of planned stills so compiler output cannot drop it. Check each generated still, edit and strip frame before fitting can hide a cutoff. Filter edge contact with the frame number and side, and stop before paying for a finer redraw. For an in-place masked edit, check only pixels inside the mask because the rest come from the original. One clear pixel is enough to pass. A strip repair may keep feet already on the bottom row when that row is the registration anchor. Supplied art, compositions and full-frame scenes are exempt. An opaque edit of an unframed swatch has no figure to check when the source foreground falls below the slicer’s speck threshold.

## Style references: the game's own art steers new images

The bible's `styleReferences` (positive anchors, or library assets marked `own` or `licensed`, [style-references.md](../style-references.md)) go with each new-image call, beside the subject's own references, capped by the route's `styleReferences` count: 4 on the default `still` and `sheet` routes. OpenAI edits take none by default. An explicit count fills only the slots left by the required inputs and mask so the edit stays within 16 images.

Compare the hashes of the images as sent before applying the style limit. Exclude the perspective sample on still and sheet calls and the composition image on stills so those inputs leave room for other styles. Metadata can differ between copies of the same picture, so comparing file hashes can waste a slot when the caller drops the duplicate. Keep file hashes for input validation and source provenance.

Measured on a synthetic linocut look with grey clay subject references ([results](../../bench/style-references/)): with three style references 14 of 16 candidates passed the set audit's style check, without them 2 of 16. Text alone does not hold the look.

## The style check can run on a decision model

`routes.vision` on a gateway decision model makes `audit`'s style check a Score question with per-level probabilities. A model taking fewer images than a call sends is refused (`route_unavailable`) before reserving, never cut to fit. On the bench candidates `google/gemini-decision-1` agreed with flash less often than flash with itself ([results](../../bench/style-decision/README.md)). Agreement is not accuracy, so `routes.vision` stays `google/gemini-3-flash`. Re-judging `sheet` with `animation-qa`'s decision routes on two newer decision models gives the same result ([results](../../bench/nano-banana-3/rejudge/README.md)).

## Pixel art is put back on its grid by `@xprite/pixelate`

Image models draw "pixel art" at high resolution with uneven pixel sizes, so fitting it into the frame puts art pixels off the frame's. Under `style.rendering: "pixel"`, `stage` and `apply` run each frame through `regrid` first and places the art one art pixel per frame pixel. Both reject the strip through `combineQa` if it fails either of the exact `pixel-grid` and `pixel-fit` checks ([target-profile.md](../target-profile.md), [transform.md](../transform.md#operations)). `apply` checks these alongside the edge before paid scoring, so a known failure costs no verdict. The rejection keeps the image, provenance and cost for review.

- **Library: `@xprite/pixelate`**, pinned exactly (MIT). It cuts on colour edges, follows uneven cells, reports whether its grid is reliable, and is deterministic. A published mesh method written here accepted 1 of 13 generated candidates, against its 13 of 13.
- **Our checks.** A grid is accepted only when its cells are about square, within 15% (`src/image/pixel-grid.ts`), and at least 80% of pixels are within 32 of their cell's colour. Other art passes unchanged with the reason recorded.
- **Placement** is at scale 1, no margin, never shrunk: oversized art fails `pixel-fit` as a size miss.

Measured on 13 `openai/gpt-image-2` candidates: `pixel-grid` passed none before `regrid`, and after it 9 at 64 x 64 and 13 at 128 x 128. Size a profile's frame for the art its model draws.

## Pixel art comes out at the asked art height

Image models ignore a pixel art size asked in words (4 and 7 of 20 came near an asked 48 px). So under `style.rendering: "pixel"`, a spec's `frames.artHeight` is met in three steps, all keeping one art pixel per frame pixel.

- **Ask.** The still prompt asks for the subject twice as tall, measured top to bottom (`PIXEL_ASK_FACTOR`).
- **Fit.** `fit-art` recovers any grid left after `regrid` and the matte. Art on a recovered grid taller than the band (within a sixth, rounded inward) is resampled onto the asked grid with `@xprite/pixelate`'s even blocks and `two-stage` picker, so nothing blurs. A strip shares one factor. Art with no recovered grid is never resampled; `pixel-fit` refuses it when too tall.
- **Redraw.** Coarser art cannot be enlarged without mixing pixel sizes. The still route shows the model its own art and asks for it again with 2 or 3 times as many pixels, at most twice (`PIXEL_REFINE_ROUNDS`, reserved at plan). Art still coarser fails `pixel-fit`, naming both sizes.

Measured ([bench/pixel-size/](../../bench/pixel-size/table.md)): 20 subjects through the `still` generator, 48 px asked in a 96 px frame. 20 of 20 per model land within 40 to 56 px with `pixel-grid` passed and no grid found in the PNG; `gpt-image-2` redraws 9, Nano Banana 3 none. Cost $0.642 and $1.466. Three runs without the redraw passed 11 to 16 of 20 per model: wording does not fix small, round subjects.

## Image calls state every output option and check the report

- **Stated.** Explicit settings keep quality and spend predictable. Sunburst and Flare ask for size, `high` quality, PNG and an opaque background except on [cut-out calls](../models.md#transparent-backgrounds). Kontext asks for PNG. `Route.unstatedOutput` names each unsupported option and why.
- **Checked.** After each call, `CallRecord.output` holds `requested`, the provider's `reported` (OpenAI: `size`, `quality`, `background`, `outputFormat`) and the `returned` pixel size, transparency and format. An opaque reply to a transparency request goes through background removal. Other mismatches fail the deterministic `output-settings` check on a staged or turnaround candidate. Elsewhere the call exits with `OutputSettingsError`, after it settles. A Gemini size matches within 3% of ratio and 0.75 to 1.35 times the tier's area (1264x848 at 3:2 1K). The scripted stand-in's fixture images are compared only when its script sets `outputChecked`.
- **Forecast.** [OpenAI image routes](../models.md#openai-image-models) reserve prompt bytes at $5/M, 1,600 tokens per reference at $8/M and output proportional to area at $30/M. At 1024², low and medium bounds are 250 and 500 on 2.5, 900 and 1,500 on 2.6. Both use 2,000 high, 3,500 xhigh and 8,000 max, above the measured 1,758 high and published 7,024 max. Unknown quality reserves at max. Plans allow 16 references.
- **Proof.** `test/real/image-output.real.ts` makes one live call per image route. One deliberately mismatched row asks `quality: "auto"` on the `still` route and must fail `output-settings` on quality, the mismatch kept in the record's provenance.

## A still keeps a caller's layout and landmarks

A `still` spec's `composition` names a layout image and `landmarks` (`name`, `x`, `y`, `tolerance`, in its pixels). `stage --dry-run` lists them; the spec and the image are in the request digest. The image goes after the subject references: on the labelled layout with its own label (keep this layout and these positions, take no rendering from it), on the flat route named in the prompt. Without one, requests are unchanged (`test/release/composition.test.ts`).

- **Check.** Per landmark, two Score decisions (across, down) on `landmark`, the decision model's route, shown only the delivered image, after background removal and fitting. Perplexity takes at most 10 levels: each is a tenth-wide band, its centre the position, half a band each way recorded as `resolution`. Each result is a `landmark` reason, `within` or `out`, and `parameters.composition` in provenance. The reasons are advisory: an `out` candidate is staged and marked, never filtered or approved.
- **Measured** live on the seed layout `bench/composition/layout.png` (blocks, a path, a tower, a pond), 5 candidates per route: every landmark kept on 4 of 5 `openai/gpt-image-2` (`high`, $1.16; one tower 64 px off) and 5 of 5 `google/gemini-nano-banana-3` ($0.41, within 23 px). Negative control: each route's first candidate turned 180° puts both landmarks out, 329 to 350 px away ([table](../../bench/composition/table.md), `control.json`).
- **Full frame.** A still with a composition is full-frame by default ([below](#a-still-can-be-a-whole-opaque-scene)).

## What belongs in a picture

A still's `description` goes through prompt policy and travels beside the bible subject in stage and plan, even with a pictured subject. It wins where the two conflict so one scene can differ without changing the subject everywhere. The contents judge takes the author's note as additional direction, including changes to the description. A strip description guides its frames without enabling still checks. Reject unread top-level keys before spending and suggest the nearest spelling so a typo cannot silently lose direction. Stage and plan count spec rules and active template reads alongside core and kind fields. Sheet families rebuild the spec, so only core and kind keys qualify at the top level. Put extra values in `fields`. For another round of a historical audio or 3D run, report and omit obsolete fields from the new spec so the original remains usable.

In generation and planned prompts, one shared sentence limits the perspective sample to eye height, angle and distance. Its objects, people, setting and light can otherwise leak into unrelated pictures. When a subject anchor doubles as the sample, keep its separate identity role in generation and review. Full frames ask for a scene without sprite scaling or silhouette advice.

For either description, stage asks the existing vision judge to compare whole things. Review describes the sample’s camera role neutrally because the picture may request the same place or objects. Require lists of missing things and forbidden additions. Also ask for unrequested things copied from the sample unless its hash matches a subject reference. In that case the shared objects can belong to the subject itself. Any entry or unreadable list fails `contents`. The judge also lists smaller differences such as pose or shape. A passing reason shows those differences for the person choosing, so a minor variation alone cannot filter a picture. A still with neither description has no contents check.

## Exact lettering on stills

A still with [`paintedWords`](../target-profile.md#lettering-on-a-still) uses `stage` so rejected pictures remain available for review. Core checks final pixels over white, including edits. Source staging, sprite rendering and frame repair bypass still QA, so they refuse lettering specs. `library adopt` has no provider, so a person checks the lettering of a hand edit.

The `vision` route reads the picture in a call of its own. It sees only the picture. The prompt does not give the expected words, says spellings may be deliberate and asks for each word's letters beside the word. An answer whose letters and word differ, that is cut off or that has no words is unreadable and fails. Core then compares tokens exactly, aligning unchanged runs with `diff`. A replacement reports both spellings. A reader that is also the painter is refused before any spend.

Measured on 23 December 2026 with 14 generated scenes: ten painted signs, three with a misspelt word (`FRSH`, `CRON`, `LANTREN`) and six with hyphens between letters, and four farm stands with a small sign. Each was read twice.

- `google/gemini-3-flash` read all 25 answers it returned exactly. Three more readings timed out.
- No misspelt sign was read as the correct word, by it, `openai/gpt-4.1-mini` or `google/gemini-2.5-flash-lite`.

The set is small and does not predict accuracy on other art. A human still checks the lettering before picking.

## Compose for the frame

A still uses its frame ratio, including one derived by rounding the short edge from `aspectRatio`. Choose the nearest model offer by logarithmic ratio distance so portrait and landscape have equal weight. Keep the route’s resolution tier and respect explicit settings. Forecast the selected size before painting. Without a frame size, a full-frame scene uses the requested ratio and keeps the returned dimensions. Forecast its lighting edits from the selected still request, including any developer override, until those dimensions are known. A cut-out still needs a size. Imports and edit fitting use the same frame calculation as painting. Refinements keep the frame. Lighting edits, requested changes and variations follow the picture they edit so a fixed-size route cannot turn a wide scene square. This keeps the subject in proportion and limits cropping. A scene uses one cover scale and records it with the centered trim per side in output pixels.

## A still can be a whole opaque scene

A `still` spec's `fullFrame: true` asks for a whole scene. Its request asks for every pixel opaque, edge to edge; each route option namespace that sets `background` sends `opaque` for the call. The image is made opaque (any pixel below alpha 255 composited over white), scaled to cover the spec's or profile's frame and centre-cropped, else kept at the model's size. A half-given frame size is refused. The profile's style (`apply-style`) applies, or the bible palette when it has none. Bounds are the whole frame.

- **Composition default.** A still with a `composition` is full-frame unless its spec sets `fullFrame: false`: a layout covers the whole frame, and background removal cuts its ground into holes.
- **Not run.** Background removal, `transparency`, `edge-halo`, the `cutout` decision (not planned, so not forecast) and the vision verdict’s `background`. Pixel-art regrid, fit and refinement, which fit a cut-out subject, are skipped too. The exact `full-frame` reason says why and fails on any pixel not opaque; provenance holds `parameters.fullFrame` (`reason`, `skipped`, `flattened`).
- **Run.** Palette, frame count, `output-settings`, `landmark`, vision identity, perspective and (when described) contents, and the judge's style check.
- **Stage only.** `plan` refuses one, asked or defaulted, with `invalid_input`: `plan` and `apply` cut every still out.
- **Unchanged.** A still without one is pinned byte for byte (`test/release/full-frame.test.ts`).
- **Measured** live: the seed layout on `google/gemini-nano-banana-3` ([full-frame.md](../../bench/composition/full-frame.md)).

### Light a passing scene separately

A flat reference can outweigh written lighting directions. Use only the passing scene as the image input on the input-shaped `edit` route to preserve framing, with the look in words. The scene and author’s note take precedence over the look. Set `"relight": false` to keep flat art.

Budget two edits with complete reviews per scene. Compare each with the original and require closed answers on preserving everything else, shadow direction and contact. Missing answers fail. Retry once from the original with the faults so changes cannot accumulate. After two failures keep the original and report why. If the edit cannot finish or a review is unavailable, keep the original immediately. Only a completed review can identify faults worth another edit. Record any cost stop on the run. The candidate’s `review.html` and provenance (`parameters.relight`) identify the selected picture and retain the attempts.

For a palette bible, ask for steps between named inks so falloff does not invite new tints. Check delivered pixels locally with a 16-unit RGB allowance for noise around inks and unchanged pixels. Count changed off-ink colours in bins eight levels wide per channel so paper grain can move. When the flat picture contributes grain, flag a bin only if its increase exceeds five times the square root of its combined count. This allows for sampling variation across many bins when the model repaints the same paper. Ignore blends between ink fills within two pixels on opposite sides of an edge. Requiring nearby fills keeps a broad shadow tint from passing as antialiasing.

Use this same comparison to locate new tints on the fitted frame before style mapping or review. Project each onto the closest RGB segment between inks because the nearest single ink can give a shadow an unrelated hue. Use the darker ink from a quarter share, allowing for rounding to byte colours.

On grainy paper require a local shift in average colour so a shadow cannot recruit matching grain elsewhere. Include near-ink samples surrounded by the new tint. Connect similar median-filtered shades, then average nearby patches of the same noisy fill. Measure noise five pixels apart because resizing correlates immediate neighbours. Keep local shading on gradients and wherever the filtered colour differs from the patch average so a soft edge cannot erase a small shadow.

Before palette mapping, write the chosen endpoint because a blend can map to a third ink. Otherwise sample coverage on a 3×3 grid and keep blends only where the ink check finds supporting fills. Keep the painted source in the review and check the delivered result again because the target style can change colours. That check counts shaded areas. A pixel within two of an ink is part of that ink's edge. An ink fault rules out that edit and stays in the lighting review so staging can still return the original.

## Stage keeps Nano Banana 3's own transparency

Through the gateway, Nano Banana 3's `responseFormat` image entry takes `background: "transparent"`: both probe calls returned RGBA PNGs, 65% and 73% clear ([results](../../bench/nb3-transparency/results.json)). `TRANSPARENT` gets HTTP 400. No direct Google adapter is needed.

The 20 test 1 subjects, twice per arm, went through stage's pixel matte, judged by `cutout` and `holes` ([results](../../bench/native-alpha/README.md)):

| Arm          | `cutout` fails | `holes` fails | Passes | Cost per pass |
| ------------ | -------------- | ------------- | ------ | ------------- |
| Native alpha | 0/40           | 2/40          | 38/40  | $0.044346     |
| Matting      | 1/40           | 4/40          | 36/40  | $0.049082     |

All four Sunburst and Flare models returned RGBA PNGs with `openai.background` set to `transparent`. They share Nano Banana 3’s `nativeAlpha: true` default ([settings](../settings.md#route-options)). Cut-out stills from stage and plan/apply ask for transparency, keep the returned alpha and matte only an opaque answer. Each stage candidate records `alphaPath`, `nativeAlphaAsked` and an `alpha-path` reason, and `cutout` and `holes` (at the profile's `holeCutoff`) judge it on both paths. A model that cannot draw transparency, or a route with `nativeAlpha` off, is never asked for transparency. The returned pixels still decide whether to matte. Full-frame stills stay opaque.

## An edit changes only the pixels inside its region

A live edit on the default route changed 15.6% of the figure outside its region. Nano Banana 3 takes one opaque base and one same-size binary mask, so the edit route sends the region as a mask and keeps only the masked pixels of the result.

- **The gateway forwards the mask** ([probe](../../bench/nb3-mask/README.md), 8 calls): each masked edit stayed inside its box (at most 0.13% outside). No Google adapter is needed.
- **Per model.** The gateway adapter declares `mask` for Nano Banana 3 only (`masksModel`); other routes edit the whole image.
- **Opaque base.** A cut-out is flattened on white; the mask is a binary PNG, white inside.
- **In place.** Outside the mask every pixel, alpha included, is the version's own. Inside, a pixel the version left transparent stays so where the model drew only background. A frame fix on a mask route edits the frame in place, with no matte, scale decision or registration. OpenAI's masked edit composites alike.
- **Frame proportions.** A model with fixed ratios can answer in the nearest supported shape. Map a masked frame back by nearest neighbour when its reply matches the exact size requested or stays within 3% of the frame ratio or the ratio sent. Otherwise fail with both sizes so a shape mismatch cannot replace the whole frame or trigger an unplanned scale decision. Stills and tile sheets keep their original shape check.

Measured ([bench/masked-edit](../../bench/masked-edit/README.md), masked against whole image): test 5's 20 edits pass 18 against 15, outside change 0% against 2.49%, identity 0.735 against 0.732; 5 frame fixes flicker 0.012 against 0.101 versus their neighbours. The live run on the default `edit` route changed 0 of 9,856 pixels outside. The masked edit does better on both, so it is the default for an edit and a frame fix wherever the model takes a mask. It is not a setting.
