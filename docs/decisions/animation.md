# Animation and picking

## Animation from an approved key pose

A strip starts from a key pose, and each frame is a reference-guided edit of it. A sprite-strip spec must name an author-approved `keyPose` and an `animationFamily`, or it is refused before any spend. So frames inherit an identity a person has accepted.

## Picked strip layout

`apply`, `stage` and sheet import record `frame`, `frameCount` and `anchor` on provenance parameters. Readers use `stripParameters` (via `frameLayoutOf` for a complete grid) so edits and animation checks follow the picked pixels even when the profile differs. Older applied strips keep their layout under `postprocess`, which remains part of the plan digest.

When a frame is empty, the deterministic `frame-count` check reports its one-based index and the total in `emptyFrame` so callers can identify the first empty frame without parsing the diagnostic.

## Frame colour

Both `request-change` and `fix-frame` resolve the profile style before any call because every repair styles the replacement pixels. A palette rule uses the profile palette first. For a missing palette, `request-change` reads `--bible` or the project's bible. Animation checks measure only alpha, so they can run without loading a palette.

## Motion in generation prompts

Sheet and video prompts assume a cycle unless the chosen template sets `loop: false`. A one-shot action plays once and ends in its final pose. Both sheet layouts follow that rule throughout, including beat and held-pose guidance, so the model never gets conflicting instructions about returning to the first frame. Sheet guidance and QA share `beatFrameIndex` so they agree on landing frames. A loop has one interval per frame including the return to the start. A one-shot has one fewer interval because its last frame ends the action.

## Motion after grouping

Writing, import QA and generated mirrors use the grouping declaration first, then the choice recorded for the family. If the requested name is missing, only the sole family with its own frames inherits the spec’s choice. A decision stays judged even under a built-in name so renaming cannot change registration or trigger a second call. Each renamed write keeps the association so QA can match an explicit spec by either name.

When proposing a mirror, fill-facings already selects its source for that facing. The mirror keeps that source’s choice even if another family has frames and the person must confirm the source name before writing.

## Grouping references

Import, generated sheets (including video cycles) and generated facings declare the subject references sent to vision during grouping. Planning checks these pictures before reserving spend because grouping runs after the sheet or clip has been paid for.

## Picking

The person picks, because approval is human. `stage` stages only QA-passing candidates with their reasons. `pick` writes the chosen one with the review field at the profile's pending value. Assetgrove never writes any other review value.

Generated animation sheets ask for 10% clear on every side of each figure. Reject and keep a paid sheet when a figure touches the outer edge. Internal lines only number figures, so a pose can cross them intact.

## Animation cycles from an image-to-video route

Image-to-video models hold identity across motion better. `generate-sheet --technique video` makes the cycle from a clip ([sheet-import.md](../sheet-import.md#the-video-route)).

- **Decode: the developer's FFmpeg, as the core tool `video:ffmpeg`.** `mp4box` decodes nothing, `@ffmpeg/core` is GPL, and Node has no WebCodecs. So the clip goes through the core tool runner with a fixed argv (`src/animation/video-decode.ts`), frames 512 px tall, on the executable `audio.ffmpeg` names (unset: `ffmpeg` on PATH), approved before the clip is paid for.
- **Default model `klingai/kling-v2.6-i2v`**, a 5 s clip without audio in the pinned `pro` mode, so the $0.35 estimate bounds the request sent.
- **Muse Video 2** ignores a last frame, so planning refuses one before any paid call. Its $0.40 five-second clip includes sound. Before journaling, remux just the video track with `mp4box`. For containers it cannot read, copy the first video stream into Matroska with a fixed FFmpeg command approved before spend. If the tool cannot run to completion, propagate the error and leave the paid job open for resume. If FFmpeg exits unsuccessfully or produces no video, journal the charge and source digest and retire the job. Keep `clip.json` alone because the original bytes may include sound.
- **Served as a job** (`jobs.video`): a resumed run collects it after a kill or the poll deadline.
- **The loop is chosen, not drawn** (`src/animation/video-cycle.ts`): the earliest shortest frame pair at least `frames.count` apart where the clip moves alike, with real motion between. Frames are taken evenly over it; nothing is interpolated.
- **The same path as a sheet:** the frames are imported as a generated grid sheet (`importGenerated`, `src/sheet/generate.ts`).
- **Room for motion.** The canvas and request use 16:9 by default. For Muse Video 2 both use the supported ratio nearest the first picture’s width divided by height. Keep 20% clear on every side and 40% above for templates without continuous ground contact, since raised arms can reach the top during a jump. Measure opaque poses with the slicer’s background tolerance. When either endpoint needs padding, clear border-connected background from both poses so enclosed markings survive. Even for a pose touching all four sides, clear a majority backdrop and give the entire picture room. Translate and shrink endpoints together to avoid introducing motion. Reject and retain clips with foreground on any decoded frame edge before sampling. Registration uses the silhouette, so the extra canvas does not reduce strip size.
- **Frames go inline.** The gateway refuses async video jobs over 300 KB, so a frame over 120 KB of base64 PNG (`VIDEO_INLINE_LIMIT`) goes as JPEG, shrunk to fit (`sent.encoding`).
- **The sheet route stays the default.** Measured, 3 of 4 strips were accepted on each route; video cost about eight times more. Choose it when sheets drift or a walk keeps failing `footprint-drift`.

## Filling a direction set: measured live

`fill-facings` fills the facings a character lacks: it mirrors by default and generates the rest. A locked character's one-sided features are judged for handedness, and `animation-qa --action` compares the directions ([animation.md](../animation.md#filling-a-direction-set)).

`render-sprite` and `fill-facings` prefer an explicit model declaration to the embedded source type. Only the declaration identifies a declarer, so rendered families carry it through import into provenance for credit. A mirror retains the strip’s type but has no model declaration, even when it shares the render’s import.

**Measured** ([results](../../bench/fill-facings/results.json)): two made-up characters with two one-sided features each, on four and eight directions.

- **The cross-direction checks catch real differences:** `direction-frame-size` named a direction losing figures in 7 of 8 fills, `direction-footprint` off-centre ones.
- **Ask for six frames:** four make the sheet model draw a fifth figure on most sheets; six fill the 3 × 2 grid.

Action QA reads timing from the card. Direct strip QA and fix-frame use the matching card, a staged candidate’s output layout or the import preview’s last written family layout. Match a candidate by filename and digest so a replacement file cannot inherit its timing. Use the recorded frame size with its times before consulting the profile so a spec override cannot change the frame count between staging and pick. Use the anchor from provenance or the written family layout. Per-frame times take precedence over a uniform time so a held pose counts for its full duration in the cycle and preview. Map beats and matching stride phases to the nearest frame start in elapsed time, rounding ties forward. A loop wraps and a one-shot ends at its last start. Weight a single moving stride’s mean footprint by planted time. Direct paths match a neighbouring card by resource. Frame edits in request-change share the same registration point so repaired feet stay level with adjacent frames. The QA or fix-frame anchor flag and mirror spec time take precedence. Missing values fall back to bottom centre and the profile time. Mirror imports can store only one time and no playback direction, so planning refuses cards with per-frame times or a direction before spending.

## Handedness: mirrors fail by construction, the decision is measured

- **A mirror fails with no model asked.** Only generated or rendered directions plan a handedness call per feature, using the turnaround and candidate. With no model jobs, fill and animation QA omit prompt text because nothing leaves the machine. Flipping swaps left and right, so `fill-facings` fails a mirror of a character whose lock names `sidedFeatures`, with a deterministic `handedness` reason per feature pointing to `generateFacings`.
- **The decision does not say the expected side:** it asks which side of the body the feature is on, or that it is not shown.
- **It does not qualify.** On `bench/handedness/` (72 cases, 3 repeats on `perplexity/pplx-decider-v1.2`) it passed 9 of 36 wrong-sided cases and failed 9 of 36 right-sided ones, against bars of 5% and 10%. So `handedness` stays advisory; fill a character with one-sided features with `generateFacings` and look at each direction.
- **Re-measure** when the route's model or question changes: `node scripts/handedness-set.ts measure` reuses the committed images and labels.

## Strip playback time

Use the layout time, then the profile time, then 100 ms so previews and exports agree. Godot reads frame times through `ExtensionContext.raster.frameDurationMs` so its default speed and individual holds follow the same rule as QA. Preserve fractional milliseconds for cycle checks, HTML and Godot speed. Round only for whole-millisecond outputs and reject results below 1 ms so a positive interval never becomes zero. Check every preview’s rounded WebP duration before writing any family so an invalid time cannot leave a partial import.
