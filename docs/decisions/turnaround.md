# Turnaround

## Turnaround draws the subject alone, and checks it

Turnarounds from scene photos on the `edit` route keep the photo's look and scenery, and matte-only checks pass the wrong subject. So:

- `turnaround` has its own operation (role `edit`), whose default route is `google/gemini-nano-banana-3` at low thinking ([image model choice](image-models.md#nano-banana-3-at-low-thinking-is-the-default-for-lookdev-and-turnaround)).
- The prompt asks for the named subject alone without scenery.
- A subject's `kind` (`subjects.<subject>.kind` or `identities.<subject>.kind`: `character` by default, `prop` or `structure`) decides whether the bible's character notes are sent. It is on `subjects` too, because a new subject has no approved lock.
- A subject's `bounds` (`widthM`, `heightM`, `depthM`) choose the sheet's layout ([turnaround.md](../turnaround.md#proportions-and-the-sheets-layout)).

## Keep the painter’s edges

Ask for a transparent background on [capable routes](../models.md#transparent-backgrounds). A painted ground can tint hair, fur and glass. As for pieces, image sheets and cut-out stills, decide with `isCutOut` on the entire reply before slicing. Keep even faint paint far from solid pixels. When slicing a sheet, follow visible pixels in all eight directions before crossing gaps to reach detached paint. Otherwise a nearby pose or discarded label can take the tip of a strand. Alpha 5 and below clears and 250 and above becomes solid before profile styling. Skip `halo`, `background`, `ground-colour` and `ground-overlap` because transparent pixels have no meaningful ground colour.

For every opaque reply, extract strands using the measured background, even when the prompt asked for transparency. Only check a requested colour when the prompt named one.

## Keep the painted ground clear of coat colours

On routes without native alpha, muted grounds can make a solid outline indistinguishable from a half-covered hair. Choose the pure lift key with the least channel excess in the palette. Break ties by counting visible photo pixels with positive excess, then by lift order. For full colour, consider every key clear of declared paint and prefer the fewest matching photo pixels, since the subject can wear other colours.

Check each opaque cell's border median against the request (`ground-colour`). On a pure key, cut every pixel within the slice tolerance, including enclosed gaps between tufts. On muted grounds, compare the interior median of an opening with the measured border noise. When the border’s 99th percentile deviation is zero, allow three levels per channel so small shifts in the ground leave the opening clear, including its rim. Muted imports still recover markings and fail `ground-overlap` when they do.

Turnarounds and lifted parts share strand extraction and spill removal. Lifts use the approved picture’s limit. Each turnaround takes the greater of the palette reach and the 98th percentile of interior reach to protect thin declared colours without learning isolated ground pixels. In full colour, extend the limit to flat 3×3 markings even on the rim, reserving the last tenth of the span for near-ground spill. Before unmixing, refuse a masked 8×8 square of spill as `ground-overlap` only if every channel spans at most 24 levels. Blends between tufts vary more than solid paint.

Within four pixels of the outside, keep declared colours and flat 3×3 patches of non-spilling paint solid. A repeated outline can lie on the same colour line as an antialiased edge. For other pixels, unmix a colour within 12 RGB levels of a blend of ground and nearby deeper paint at 10–90% coverage. On muted grounds, keep exact matches to nearby interior paint solid and sample the nearest different deeper paint. Otherwise a distant feature such as a nose can recolour a whole whisker. On both pure and muted grounds, carry the deeper sample along connected blends so long hairs need no opaque core. Keep unmatched paint solid so a contrasting whisker keeps its own colour. Keep other solid paint less than a tenth of the remaining span past the limit opaque, removing its tint only in that rim.

## Turnaround's subject check asks per view; wide cells keep a margin; flat subjects get three views

A matte-only check cannot tell a subject from scenery, and one question per sheet rejected about half of real candidates on `turnaround:not-subject` although the flagged views showed the subject alone. So:

- **Per view.** One `turnaround-subject` choice decision runs per view, shown that view with its name and the subject's description. Named parts count as the subject, and a back view or edge-on profile is still the subject. The answer is `alone`, or an animal, a person, scenery or another object.
- **Margin.** The prompt asks for a clear margin of 10% of the cell's width each side and 10% of its height above and below (`CELL_MARGIN`). A figure the cell's edge cuts off still fails. Only pixels at alpha 128 or more count as touching the edge, because a model's transparent ground can hold nearly clear specks in a corner, far from a whole figure.
- **Flat subjects** get a three-view sheet (front, three-quarter, back), and their lock takes those three. [Flat](#a-turnaround-cell-is-empty-only-when-it-holds-no-figure-flat-is-a-depth-under-a-tenth-of-the-width) is defined below.

**Measured** on `test/fixtures/turnaround-subject/` (`set.json` lists each source, prompt, sha256 and label), which holds back views, edge-on profiles, flat sheets and named parts: on `perplexity/pplx-decider-v1.2`, 3 repeats, 50 cases, no errors, agreement 1.0. The entry is in `src/qa/stability.json`.

## Check directions and accessories together

A single view cannot show whether an accessory seen elsewhere has disappeared. One `vision` read sees the generated grid in reading order without the expected directions, so repeated angles can be reported. Compare each facing with the layout and count a missing item only if visible elsewhere and clearly absent where it should show. Occlusion and uncertainty give no evidence of loss. Validate accessories independently so one malformed item cannot erase a direction or another item’s findings. Limit captions to 24 discrepant items per sheet to bound image height. Until measured, `turnaround:views` affects presentation order only. Keep candidate IDs stable so a reordered row still picks the same files.

## Very wide subjects use the 2 x 2 sheet of 3:2 cells

Tiered models use 2K for every sheet so splitting the image leaves enough pixels for fine details such as hair. The size on `routes.turnaround` (or its provider options when size is absent) selects the tier. Only an unbounded subject takes the route's ratio. A 2048x2048 square and both rectangular requests select 2K by area. Exact-pixel models keep their [layout sizes](../turnaround.md#proportions-and-the-sheets-layout).

A subject whose larger horizontal bound (width or depth) is at least 1.25 times its height gets 3:2 cells. A tall one (at most 0.8) gets 2:3 cells. Other bounded subjects get square cells and unbounded ones use the route's shape. The prompt says the cell's shape, then "fit the whole subject to that shape".

Measured with a 2.0 × 0.8 × 0.8 m bench in 3 runs of 3 candidates: that sentence passed every check on 7 of 9. Wordings that stated the subject's width:height or its size in pixels passed 4 of 9 or fewer. A one-column layout of four 8:3 cells passed 0 of 3.

## A turnaround cell is empty only when it holds no figure; flat is a depth under a tenth of the width

Two bounds answer two different questions, so they are separate:

- **The cut's speck bound.** Turnaround's exact-grid cut judges each cell alone (`cellAlone` in the slice options). A cell is empty when its largest matte figure covers less than 0.5% of the cell's area (`SPECK_FRACTION`, `src/sheet/slice.ts`). On a 512x1024 cell that is about 2,600 px: above matte noise and below any real figure. Every other sheet kind keeps the slicer's size drop between neighbouring figures.
- **The flat rule.** A subject is flat when its depth is under 10% of its width (`FLAT_DEPTH_RATIO`, `src/turnaround.ts`). Its side view is then an edge-on line that shows no shape the other views don't. A panel 2.4 m wide and 0.1 m deep is flat; a counter 2.4 m wide and 0.65 m deep gets four views.
- **A flat subject's sheet** is one column of three cells (2:3 sheet) when it is at least as wide as tall, else three columns (3:2 sheet).

## A turnaround's photo check reports and never refuses

`turnaround --check-photos` says which of the sheet's views a subject's photos cover ([turnaround.md](../turnaround.md#which-photos)), so an agent can ask for a missing one before any sheet is paid for.

- **One decision per photo, on the `reference-view` route.** It asks the question that route already answers for a 3D reference, which view an image shows, with the same options, so it adds no route, price or setting. A profile of either side covers `side`; `sheet` and `detail` cover no view.
- **Its own run.** The photo check includes its own prompt-policy calls and view decisions. Both dry runs quote that full cost so the author can set a cap for the check alone. A sheet run does not repeat it: that would add calls to every turnaround's forecast and pay again for photos already checked.
- **It never refuses.** The judgement is not measured against labels ([bars](model-checks.md#model-backed-checks-advisory-at-01)), and a turnaround draws a view no photo shows from the others. The result names each view as covered or missing and leaves the choice to the person.
- **No cache.** A repeated request returns its finished run; a changed set of photos is judged again, at the route's estimate per photo.

## Turnaround frames from a walk-around video

`turnaround --video` takes frames from a walk-around video, for animals that will not hold four poses.

- **Decode: the developer's FFmpeg, as the core tool `video:ffmpeg`.** Nothing in JavaScript decodes HEVC or H.264 without a native binary or WebCodecs, and `@ffmpeg/core` is GPL. A fixed argv (`VIDEO_SAMPLE_ARGS`, `src/turnaround-video.ts`) samples 6 frames a second as displayed (the recorded rotation applied), at most 1536 px long, as JPEGs. It is approved before any spend; `--dry-run` runs it too. Unset: PATH's `ffmpeg`, else `invalid_input`.
- **Views are judged, not assumed from time.** A walk-around need not start at the front, and an animal turns while filmed. So the sharpest frame of each of 16 equal stretches is a candidate, and one `reference-view` decision per candidate says its view: 16 forecast calls per video. Each view takes its sharpest candidate showing it, both profiles when filmed.
- **A whole subject.** A sharp side frame can cut off the head. The judge's `detail` option covers a subject cut off by the frame, so such a frame is never chosen.
- **Sharpness** is the variance of the Laplacian of luma, compared within one video.
- **A frame is a photo**: cropped, sent and recorded as one, labelled `video 1 at 4.67 s`, with the video's sha256 and media type and `timeS`. `turnaround.json`'s `frames` keeps each candidate's view. `--dry-run` lists candidate times but asks no model; `--check-photos` reports the views.
