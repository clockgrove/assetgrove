# Pictures and reference views

Read this to make a still, icon or scene, to turn photos into a character's reference views, or to change or vary a picture. Options as `--help` prints them; the "MCP tool" line gives the tool and its arguments.

## Contents

- [Which command](#which-command)
- [A still from a fresh bible](#a-still-from-a-fresh-bible)
- [Choose a model for a set](#choose-a-model-for-a-set)
- [How many versions](#how-many-versions)
- [A character, artist or game someone else owns](#a-character-artist-or-game-someone-else-owns)
- [Reference views from photos](#reference-views-from-photos)
- [Steering toward the game's look](#steering-toward-the-games-look)
- [Commands](#commands): [`plan`](#plan), [`apply`](#apply), [`stage`](#stage), [`generate-pieces`](#generate-pieces), [`layer-scene`](#layer-scene), [`vary`](#vary), [`request-change`](#request-change), [`lineup`](#lineup), [`compare`](#compare), [`turnaround`](#turnaround), [`materials`](#materials)

## Which command

For a still, write a concrete `description`, for example “A cold hearth with grey ashes. No flames or people.” Both `stage` and `plan` apply prompt policy to it. It wins over conflicting bible subject details. Keep one-off directions in `--note`. If a spec key is unread, check the suggested spelling or the profile template that should read it.

The perspective sample gives only eye height, angle and distance. A shared subject anchor still supplies identity. The contents judge follows `--note` when it changes the description. Use `stage` with `fullFrame: true` for an opaque scene. When the spec or bible describes the still, check the `contents` reason. Missing things, forbidden additions and unrequested things copied from the sample fail. The judge skips copying when the sample matches a subject reference. Requested things can match the sample. Show the chooser any smaller differences such as pose or shade even when the check passes.

A passing full-frame still gets a lighting and shadow edit. The description and `--note` win over the look. Budget one extra `edit` call and review, plus one repeat if needed. Trials cost about $0.06 per edit before review. Check `estimate` for your routes. Show the original and attempts in the candidate’s `review.html`. Two failed edits leave the original as the candidate. Set `"relight": false` in the spec for flat art.

Carry the requested shape into the still spec or the `plan` brief. Use `"aspectRatio": "16:9"` for a wide view or `"aspectRatio": "2:3"` for a tall lamp. The painter composes in the nearest available shape. The longer side comes from the profile unless you give matching `frames.width` and `frames.height` together. Without a frame size, a full-frame scene uses the requested ratio and keeps the returned dimensions. A cut-out still needs a size.

For `stage` or `plan`, leave `likeness` at `exact` to match an existing design. To redraw an icon freely, name the features to keep in the bible subject description (for example, a brass lantern with a star cutout) and use `{"kind":"still","assetId":"lantern-icon","subject":"brass-lantern","likeness":"concept"}`. This frees the pose and composition. Locked subjects and animation frames require `exact`.

| Need | Use |
| --- | --- |
| A still, and the bible has no reference pictures of its subject (as just after `init`) | `plan`, then `apply` |
| A still in the look of approved references | `stage` |
| Make a set of pieces | `generate-pieces` with a pieces file. |
| Redraw a set in a new look | `generate-pieces --restyle`. The old pieces guide only what each one is. |
| Reference views of a subject, from photos or a video | `turnaround` |
| An approved scene split into a background and things to walk behind | `layer-scene` |
| More like one candidate | `vary` |
| The same scene at another hour or in other weather | `vary --versions` |
| A marked part of a picked asset changed | `request-change` |

`stage`, `generate-sheet`, `import` with `--bible` and `look-dev` send reference images: at least one positive anchor or identity lock naming the subject and, for 2D, the bible's `perspective` sample. A bible fresh from `init` has neither. A 3D spec needs only the subject's `front` view. A dry run refuses when one is missing, and names it and the command that adds it.

Add an approved picture as a reference with `bible anchor add --role positive --subject <id>` ([style-bible.md](style-bible.md)).

## A still from a fresh bible

1. Write the spec, with what to draw in `description`:
   - Sprite presets: `{"kind": "still", "assetId": "fern", "animationFamily": "idle", "description": "a fern in a mossy clay pot"}`. `animationFamily` names the file.
   - The `painted` preset has no frame size, so give one: `{"kind": "still", "assetId": "fern", "description": "…", "frames": {"width": 512, "height": 512}}`. For a whole opaque scene, add `"fullFrame": true`.
2. Check the bible with `bible describe`, and write a brief if the person has a mood or setting in mind.
3. Under the palette rule, the palette is a hard limit and wins over the description. Full colour allows other colours. Check the colours in `plan … --dry-run`, tell them the forecast, then `plan`. Their confirmation covers the later `apply` too.
4. Show them the plan's prompts and anything it clamped, then `apply <plan.json>`.
5. Look at each picture, show the run's `contact.png` and any `previews`, then `pick`.

## Choose a model for a set

Try a fern, a lantern and a key before paying for all fifteen icons. Prepare three still specs and their references. For each subject, start with this forecast, changing the spec path each time.

```sh
assetgrove stage --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md --profile .assetgrove/profile.json --candidates 1 --model google/gemini-nano-banana-3 --model openai/gpt-image-2.6-sunburst --cap 2 --dry-run --json
```

Show the total forecast. With permission, repeat without `--dry-run`. Each subject has one cap and one confirmation covering both models. Take the two `runDir` paths from each result's `runs` and substitute them below, keeping each pair together.

```sh
assetgrove lineup --input FERN_A --input FERN_B --input LANTERN_A --input LANTERN_B --input KEY_A --input KEY_B --json
```

Send the PNG and ask which model reads best at 32 px across all three subjects on both backgrounds. For each remaining spec, forecast and stage with just the chosen `--model`. Reuse the three trial winners. Show the set, then use each chosen cell's `runDir` and `candidate` for the person's pick. Choosing a model alone approves no image.

## How many versions

A picture run makes 4 candidates. `stage` takes `--candidates <n>`; `plan` takes `{"candidates": <n>}` in a `--run-options` file. Each one is paid for, so forecast the number you mean. `generate-sheet` makes one sheet a run; `--round 2` makes another.

When someone asks for many, such as eight poses of a new hero, settle the design first: make two or three, let them pick, then make the rest from the picked one. Eight versions of a design they don't like all miss, and all cost.

## A character, artist or game someone else owns

Say no before any setup, in one sentence, and without a lecture. The model check refuses such names in the paid run (exit 9); a dry run can still pass, so its silence is not permission.

Don't offer a lookalike either. The same costume, colours, job or silhouette under another name is still that character. For a caped hero with a letter on his chest, that means no cape, no letter and no red and blue.

Check your own example before you send it. Does it borrow the original's job, clothes, colours, props or world, even one of them on another animal or person? Then change it until someone who knows the original wouldn't think of it.

Find out what they like about it, because that is what they can have: the energy, the jump, the friendliness. Then propose one original character from that and from their own game, for a yes: "I can't make him; that character belongs to his publisher. If it's the feeling of soaring in to help that you love, how about a lighthouse keeper's gull who rides the wind with a lantern? It would fit your harbour. I'd draw three first so you can settle the design, then the other poses, and you'd see the price before each." Keep the price line in that message. For an artist or studio, describe the look in plain visual words instead.

## Reference views from photos

1. Ask for the whole subject from the front, a three-quarter turn, the side and the back, at its eye level. Scene photos work; name a box with `photo.jpg#xywh=…` when others are in frame. For a pet, a slow 15-second circle filmed around it works too (`--video`, needs FFmpeg).
2. Forecast, then run `turnaround --check-photos`: it reports each view as covered or `missing`. A missing view is drawn from the others, so more photos are optional.
3. Forecast, then run `turnaround`. Show the `previews`.
4. They pick with `pick --run <run>` and no `--target`. That writes the views and the subject's identity lock into the bible.

For several subjects, confirm every check, then every sheet, once with `spend_batch`, and start each listed run before any pick, because a pick rewrites the bible. After the picks, batch the runs that use the views.

Photos go only to the `turnaround` and `reference-view` providers, without their metadata. No policy judges images: what they show is the person's responsibility. See [turnaround](https://github.com/clockgrove/assetgrove/blob/main/docs/turnaround.md).

## Steering toward the game's look

New-image calls also send the bible's `styleReferences`, approved art to match, up to the route's count. Never edit that list without the person; suggest a refresh when newer approved art shows the look better. See [style references](https://github.com/clockgrove/assetgrove/blob/main/docs/style-references.md).

## Commands

### `plan`

```text
plan --spec <spec.json> --bible <BIBLE.md> --profile <profile.json> --out <plan.json> [--brief <brief.json>] [--run-options <run-options.json>] [--template <template.md>] [--identity-mode <off|shadow|enforce>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Compiles a reviewable generation plan (`assetgrove-plan/1`) into `--out`. Never generates images.

- The compiler model writes the prompt and negatives in one call, recorded in the run's `compiler.json`. Without a provider, a marked template fallback is recorded.
- `--run-options` holds only `candidates`, `seed`, `strictness`, `exploration` and `capUsd` (exit 2 otherwise).
- The forecast covers the later `apply`'s calls too.

Show the person the plan's prompts, clamps and forecast.

MCP tool: `plan`, arguments `spec`, `bible`, `profile`, `out`, `brief`, `runOptions`, `template`, `identityMode`, `workItem`, `runs`, `round`.

### `apply`

```text
apply <plan.json> [--out <runs directory>] [--note <text>] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Generates exactly a saved plan, staged under `--out` (default `.assetgrove/runs`).

- A changed input exits 2; changed routes, estimates, output grants or cap exit 2 `plan_changed`.
- The prompt policy checks the plan's prompts before any spend (exit 9).
- The plan's spend confirmation covers one default-round `apply` with matching inputs and no higher forecast; any other asks again.
- Needs its routes' provider key (`VERCEL_AI_GATEWAY_API_KEY` by default) or `--provider-script`, else exit 4.

MCP tool: `apply`, arguments `plan`, `out`, `note`, `workItem`, `round`.

### `stage`

```text
stage --spec <spec.json> --bible <BIBLE.md> --profile <profile.json> [--model <id>]... [--candidates 4] [--note <text>] [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Generates candidates within the cap and stages those passing QA, with reasons and provenance. Repeat `--model` to try image models on their configured or default providers for this request only. 3D previews are `compare-views.png`, then each candidate's `compare-c<n>.png`, and each loop's `<loop>-frames.png`.

- Filtered candidates stay in the run (`run.json`'s `rejections`), listed under `filtered`, tinted in `contact.png`. None passing exits 5.
- A `sprite-strip` spec needs an approved `keyPose`.
- `fullFrame` (`still`, default with `composition`): opaque, uncut.
- `character-3d` makes rigged, animated `.glb` candidates through Tripo (`TRIPO_API_KEY`); `prop-3d`, static props sized by `heightM` or `bounds`. With no possible `front` reference, both exit 2 before spend, `--dry-run` included: run `turnaround`.
- Every `.glb` candidate, here and from `rig`, `lod` and `look-dev`, gets core's model checks. See [characters-3d](https://github.com/clockgrove/assetgrove/blob/main/docs/characters-3d.md#cores-model-checks).

MCP tool: `stage`, arguments `model`, `spec`, `bible`, `profile`, `candidates`, `note`, `cap`, `runs`, `workItem`, `round`.

### `generate-pieces`

```text
generate-pieces --spec <pieces.json> [--restyle [--palette <image>]] --bible <BIBLE.md> --profile <profile.json> --target <dir> [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

To make a set of pieces, give each entry in `subjects` a `name` and a list of `states`. Use lowercase slugs with single hyphens. A state can also be `{"name":"lit","shows":"A flame, no smoke."}`. Its `shows` adds to the subject's. Give the set or a subject `references` such as `[{"role":"piece","path":"lamp.png"}]` beside the pieces file. Use `piece` for the approved object, `style` for how to paint and `layout` for what goes where. Add `"scale":"set"` to keep relative sizes and a foot point per piece, or omit it for profile-sized frames. A model then says how tall each subject stands beside the others. Give a subject a `height` to fix its own. Each manifest carries the result as `drawHeight`. Check each prompt and picture list with `--dry-run` before paying. Allow for one repair pass. In the report, `pairs` are pieces that look alike and `faint` ones that vanish on a background: look at those yourself. If the reading stopped early, `unchecked` lists the `sheet` and `cell` of each piece drawn but not checked. Run the same command again to reread the saved sheet without repainting it. `repairFailed` means the repair call itself failed (`repairError` says why) and the set still has its first faults: run the same command again to pay for just the repair. Show the person the cutouts and reports before batch pick. Only a complete set gets a batch file.

To redraw a set in a new look, use `--restyle` with the same inventory, profile and target and a new style bible. The old pieces guide identity only. Optionally give `--palette` a finished picture for colours. The library keeps the old set until the person picks the replacement batch.

MCP tool: `generate_pieces`, arguments `spec`, `restyle`, `palette`, `bible`, `profile`, `target`, `cap`, `workItem`, `runs`, `round`.

### `layer-scene`

```text
layer-scene --source <approved picture> [--things <things.json>] --profile <profile.json> --target <dir> [--cap <usd>] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Forecast one vision call for whole things a moving figure could pass behind or in front of. Read the printed `note` (one or two sentences or null). Edit `things.json` in pixels. Check required `view` (`perspective`, `side`, `top`, `other`) and `light` (`one`, `several`, `none`). Leave absent values null. Give 1–32 back-to-front `things` unique names, boxes (`x`, `y`, `width`, `height`) including hidden parts, `grounded` and optional absolute `groundY` (defaults to cutout bottom).

Forecast a background edit, one lift per disjoint group and a mirror mask from the cleared background. Allow up to 3% aspect ratio rounding. Review aligned layers, filled-in parts and masks. White marks reflections in `mirror` (all black is valid) and foot-connected darkening in `shade`. For a flat platform scene choose `side`. Scale numbers are ignored, depth is skipped and list order determines placement.

Only `perspective` requires `vanish` (zero-height line, possibly negative), `person` (adult height) and `foot` (foot line below vanish). Only then budget a depth edit and review three figures. Check that ground comes nearer. The JSON adds these scale values, `depth` (black far to white near), exposed `ground` and median visible `depth` per piece (0–1). Use height `h = person * (y - vanish) / (foot - vanish)` at row `y`.

Scene filenames are relative. Draw each `shadow.file` at `shadow.x`, `shadow.y` over `background` before all `pieces` at their pixel positions from top left. For a street lit by several coloured lamps set `light` to `several`. Pieces have their own RGB multipliers `shadowColour` unless the shadow covers less than 1/10,000 of the frame, when the scene colour applies. Only one light with visible shadow tips all within 30° of the fit gives `sun`. Multiply its x and y by figure height for the tip offset. Without casts expect black shade and neutral factors. See [scene layers](https://github.com/clockgrove/assetgrove/blob/main/docs/layers.md).

A placed set returns `batch` even with faults. Show the person `review.png` and the fault names. Compare cutout edges and rebuilt colours with the approved picture, look for residual paint or clipped shadows and check the ground, depth and mirror masks. Only the person may [pick that file as a batch](pick-and-review.md#pick---batch) and accept each flagged kind by name. A higher `--round` pays for fresh edits. The batch includes the background, maps, layers, scene JSON, browser player and walk page.

Give the player each moving figure's foot point, drawing function and height relative to an adult (pixels for a flat view). It scales and orders figures among the pieces, casts shadows on the ground, shades figures as they cross shadows and reflects them in puddles.

MCP tool: `layer_scene`, arguments `source`, `things`, `profile`, `target`, `cap`, `workItem`, `runs`, `round`.

### `vary`

```text
vary --run <run> --candidate <id> [--count 4] [--versions <json>] [--only <name>] [--palette <image>] [--bible <BIBLE.md>] [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Makes variations of one still candidate: one reference-guided edit each, with fresh seeds. Writes `v<n>.<ext>`, `contact.png` and `compare.png` into its own run, reporting each `outsideChange`. Variations are not QA-filtered.

To paint the same picked scene at another hour or in other weather with nothing moved, give `--versions` a JSON file with `source` (its card), `words` (a rectangle in source pixels for every painted word, `[]` when it has none) and `versions` (`name` and `description` each). It replaces `--count` and budgets one edit and one vision comparison per version. Matching aspect ratios scale to the source size. Other shapes are named and dropped. Show the person `versions.json` and each side-by-side `compare.png`. Pick versions marked `review: "layout"` or `review: "not compared"` individually after review. The words are copied back from the source with its lighting, so look at them in dark versions. Pick the passing ones as a batch, with the printed pick file. `--only <name>` redoes one, and `--palette <image>` gives that one a finished picture for its colours.

When the OpenAI edit route sets `styleReferences` above zero, `vary` looks for the project bible from the source spec. Use `--bible` to choose another file.

MCP tool: `vary`, arguments `run`, `candidate`, `count`, `versions`, `only`, `palette`, `bible`, `cap`, `workItem`, `runs`, `round`.

### `request-change`

```text
request-change <address> --region "<x,y,w,h|mask=PATH|t=START,END> [frame N|view N] [ref PATH]... : <note>" [--region ...] [--keep-rest] [--candidates 2] [--bible <path>] [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Makes a new version's candidates from regions marked on the current one. A box is pixels, or percent when every value ends in `%`.

- Image, box or `mask=PATH`: a masked edit when the `edit` route's adapter declares `mask` (core's `openai` and `scripted` do); else a whole-image edit.
- Strip, every region names `frame N`: `fix-frame`'s path, one edit per frame.
- 3D (`.glb`), every region names `view N`: another round of the 3D kind with the note. Needs `--bible`.
- Audio, `t=START,END` in seconds: another round of the kind from its brief, with the notes.

Mixed region types or an overflowing region exit 2. Notes pass the prompt policy (exit 9). Each region becomes an `editing` annotation, so the version turns changes-requested. The working file must equal the current version: adopt a hand edit first.

MCP tool: `request_change`, arguments `address`, `region`, `keepRest`, `candidates`, `bible`, `cap`, `workItem`, `runs`, `round`.

### `lineup`

```text
lineup --input <path>... [--size <px>]... [--on light|dark|both]... [--out .assetgrove/lineup] [--json]
```

Repeat `--input` in display order for run directories, individual candidate files, picked cards or media, and local images. Free. Open `lineup.png` at 100% for actual pixels. Defaults to 256 and 32 px on both backgrounds. Up to 64 px, each thumbnail also appears magnified with hard edges. Match the row number to `cells` for the file. MCP takes lists of strings for inputs, sizes and backgrounds and returns the image too.

MCP tool: `lineup`, arguments `input`, `size`, `on`, `out`.

### `compare`

```text
compare <before> <candidate> [--region "<region>"]... [--frame <n>] [--view <n>] [--frame-width <px>] [--out .assetgrove/compare] [--json]
```

Writes `<out>/compare.png`: the version before, the candidate and a difference map. Reports `identical`, `changed` and `outsideChange` (the figure's share changed outside all regions); with regions, above 0.05 it adds the advisory reason `changed_outside_region`. `--frame` names a strip's frame, `--view` a 3D asset's turntable view. Regions take `request-change`'s form; a malformed one exits 2. Free.

MCP tool: `compare`, arguments `before`, `candidate`, `region`, `frame`, `view`, `frameWidth`, `out`.

### `turnaround`

```text
turnaround --subject <id> [--photo <file>...] [--video <file>...] --bible <BIBLE.md> --profile <profile.json> [--candidates 3] [--cap <usd>] [--max-halo <fraction>] [--check-photos] [--work-item <label>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Turns a subject's photos or walk-around video into turnaround candidates, one image call each: a four-view sheet (front, three-quarter, side, back; flat: no side) in the bible's look.

- `--video` (FFmpeg: `audio.ffmpeg`, else `ffmpeg` on PATH): each view's sharpest frame judged whole goes as a photo.
- `--check-photos`: no sheet; one `reference-view` decision per photo; returns `coverage`, `missing`, `spentUsd`. `--dry-run`: `plan.shots`, `plan.photoCheck`.
- Rejected: an empty cell, a figure on its cell's edge, a background edge (`--max-halo`), more than the subject (`turnaround:not-subject`).
- Writes each candidate's sheet, views, `turnaround.json` and `contact.png`. Exits 5 when none passes.
- Photos reach only the turnaround or check provider, as displayed, without metadata; records name label, sha256, never path.

See [turnaround](https://github.com/clockgrove/assetgrove/blob/main/docs/turnaround.md).

MCP tool: `turnaround`, arguments `subject`, `photo`, `video` (path arrays), `bible`, `profile`, `candidates`, `cap`, `maxHalo`, `checkPhotos`, `workItem`, `runs`, `round`.

### `materials`

```text
materials --albedo <painted.png> --spec <spec.json> --profile <profile.json> --derivation <derivation.json> --out <directory> [--cap <usd>] [--work-item <label>] [--digital-source-type <IPTC code or URI>] [--provider-script <module>] [--runs .assetgrove/runs] [--round 1] [--dry-run] [--json]
```

Derives and checks the material channels `style.materials` requests from a painted albedo: writes renditions to `--out`, runs the target's compression and lit-preview commands (each hash-approved, exit 8) and judges them with vision QA. Rejected materials exit 5. See [materials](https://github.com/clockgrove/assetgrove/blob/main/docs/materials.md).

MCP tool: `materials`, arguments `albedo`, `spec`, `profile`, `derivation`, `out`, `cap`, `workItem`, `digitalSourceType`, `runs`, `round`.
