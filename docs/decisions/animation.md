# Animation and picking

## Animation from an approved key pose

A strip starts from a key pose, and each frame is a reference-guided edit of it. A sprite-strip spec must name an author-approved `keyPose` and an `animationFamily`, or it is refused before any spend. So frames inherit an identity a person has accepted.

## Motion in generation prompts

Sheet and video prompts assume a cycle unless the chosen template sets `loop: false`. A one-shot action plays once and ends in its final pose. Both sheet layouts follow that rule throughout, including beat and held-pose guidance, so the model never gets conflicting instructions about returning to the first frame.

## Grouping references

Import, generated sheets (including video cycles) and generated facings declare the subject references sent to vision during grouping. Planning checks these pictures before reserving spend because grouping runs after the sheet or clip has been paid for.

## Picking

The person picks, because approval is human. `stage` stages only QA-passing candidates with their reasons. `pick` writes the chosen one with the review field at the profile's pending value. Assetgrove never writes any other review value.

## Animation cycles from an image-to-video route

Image-to-video models hold identity across motion better. `generate-sheet --technique video` makes the cycle from a clip ([sheet-import.md](../sheet-import.md#the-video-route)).

- **Decode: the developer's FFmpeg, as the core tool `video:ffmpeg`.** `mp4box` decodes nothing, `@ffmpeg/core` is GPL, and Node has no WebCodecs. So the clip goes through the core tool runner with a fixed argv (`src/animation/video-decode.ts`), frames 512 px tall, on the executable `audio.ffmpeg` names (unset: `ffmpeg` on PATH), approved before the clip is paid for.
- **Default model `klingai/kling-v2.6-i2v`**, a 5 s clip without audio in the pinned `pro` mode, so the $0.35 estimate bounds the request sent.
- **Served as a job** (`jobs.video`): a resumed run collects it after a kill or the poll deadline.
- **The loop is chosen, not drawn** (`src/animation/video-cycle.ts`): the earliest shortest frame pair at least `frames.count` apart where the clip moves alike, with real motion between. Frames are taken evenly over it; nothing is interpolated.
- **The same path as a sheet:** the frames are imported as a generated grid sheet (`importGenerated`, `src/sheet/generate.ts`).
- **Frames go inline.** The gateway refuses async video jobs over 300 KB, so a frame over 120 KB of base64 PNG (`VIDEO_INLINE_LIMIT`) goes as JPEG, shrunk to fit (`sent.encoding`).
- **The sheet route stays the default.** Measured, 3 of 4 strips were accepted on each route; video cost about eight times more. Choose it when sheets drift or a walk keeps failing `footprint-drift`.

## Filling a direction set: measured live

`fill-facings` fills the facings a character lacks: it mirrors by default and generates the rest. A locked character's one-sided features are judged for handedness, and `animation-qa --action` compares the directions ([animation.md](../animation.md#filling-a-direction-set)).

**Measured** ([results](../../bench/fill-facings/results.json)): two made-up characters with two one-sided features each, on four and eight directions.

- **The cross-direction checks catch real differences:** `direction-frame-size` named a direction losing figures in 7 of 8 fills, `direction-footprint` off-centre ones.
- **Ask for six frames:** four make the sheet model draw a fifth figure on most sheets; six fill the 3 × 2 grid.

Library directions use the provenance source named by the card, including a record embedded in a manifest. When the record lies outside the library, the card cannot link it. A linked manifest can also lack the record. In either case, render the profile's handoff layout within the target using the card origin and current version. Hand edits have empty run and candidate IDs. Identical media keep one version, but its run and candidate follow the latest provenance because either can determine the path. A saved run or sheet import can supply missing spec fields. Check the adjacent sidecar if the layout cannot render or yields no record, so hand-added strips still work. If the layout still cannot render and no sidecar exists, refuse a picked strip because a local-only mark could be hidden. For a pick without a linked or adjacent record, description needs the project profile or `--profile` to check for local-only sources. Mirrors reflect the recorded anchor. QA still measures from bottom centre unless given an explicit anchor. A strip can have narrower frames than the profile, so mirroring, direction references, QA, frame edits, thumbnails and review read the recorded frame settings, including those under `postprocess`. Animation requests include the containing file in their digest and check its sources for local-only use before sending frames. A missing record leaves animation on its fallback frame and still requires a mirror to have a declared source type.

## Handedness: mirrors fail by construction, the decision is measured

- **A mirror fails with no model asked.** Flipping swaps left and right, so `fill-facings` fails a mirror of a character whose lock names `sidedFeatures`, with a deterministic `handedness` reason per feature pointing to `generateFacings`.
- **The decision does not say the expected side:** it asks which side of the body the feature is on, or that it is not shown.
- **It does not qualify.** On `bench/handedness/` (72 cases, 3 repeats on `perplexity/pplx-decider-v1.2`) it passed 9 of 36 wrong-sided cases and failed 9 of 36 right-sided ones, against bars of 5% and 10%. So `handedness` stays advisory; fill a character with one-sided features with `generateFacings` and look at each direction.
- **Re-measure** when the route's model or question changes: `node scripts/handedness-set.ts measure` reuses the committed images and labels.
