# Turnarounds from photos

`turnaround` redraws a subject from its photos or a [walk-around video](#from-a-walk-around-video), in the bible's look, as turnaround candidates: front, three-quarter, side and back views of the subject alone. A person picks one; its views become the subject's references and identity lock for character and 3D runs.

The subject may be a character, a prop or a structure. Scene photos work: a check rejects any view showing more than the subject. Tight crops help. Name the box with the path, `--photo scene.jpg#xywh=120,40,300,360` (pixels) or `#xywh=percent:20,10,50,60`, and only that region is sent.

A photo is a PNG, JPEG, HEIC or HEIF, used as displayed (a HEIC's rotation and mirror, a JPEG's EXIF orientation). A HEIC or HEIF is sent whole as a JPEG, or its region as a PNG ([design decision](decisions/staging.md#heic-and-heif-images-are-decoded-by-libheif-through-libheif-js)).

```sh
assetgrove turnaround --subject fern --photo fern-1.jpg --photo fern-2.jpg \
  --bible art/BIBLE.md --profile art/target-profile.json --dry-run
assetgrove turnaround ... # VERCEL_AI_GATEWAY_API_KEY
assetgrove pick --run .assetgrove/runs/<run> --candidate c1
assetgrove stage ... # reads the picked views
```

Options: `--subject <id>`, `--bible`, `--profile` and a `--photo <file>` or `--video <file>` (repeat either) are required. `--candidates` defaults to 3, `--max-halo <fraction>` to 0.005, `--runs` to `.assetgrove/runs` and `--cap` to the settings' `caps.runUsd`. It also takes `--check-photos`, `--round`, `--work-item`, `--provider-script`, `--dry-run` and `--json`. The MCP tool `turnaround` takes the same inputs.

`--dry-run` shows the shot list (`plan.shots`), the photos as recorded (`plan.photos`), video candidates (`plan.frames`) and the forecast. A person confirms the spend (several runs at once: `spend batch`); every call is reserved against the cap and ledger. The run is in `<runs>/r-<16 hex>/`.

## Which photos

One photo per view the sheet holds; a flat subject needs no `side`:

- `front`: the whole subject facing the camera, at its eye level
- `three-quarter`: the whole subject turned halfway between front and side
- `side`: the whole subject in profile, its own left side if its sides differ
- `back`: the whole subject from directly behind

`--check-photos` makes no sheet: one `reference-view` decision per photo, forecast in `plan.photoCheck`, says which view it shows. It returns `coverage` (each view, `covered` or not, and its `photos`), `missing` and `spentUsd`, and never refuses: a missing view is drawn from the others.

## From a walk-around video

Film a slow circle round an animal and pass it with `--video` (needs FFmpeg: `audio.ffmpeg`, else `ffmpeg` on PATH). Each view takes the sharpest frame judged whole ([design decision](decisions/turnaround.md#turnaround-frames-from-a-walk-around-video)).

## What is sent

One image call per candidate on the `turnaround` route, a model that redraws from references ([models.md](models.md)). `routes.turnaround` in the settings overrides it, and `roles.edit` applies when that is unset ([settings.md](settings.md)). The photos are sent as references, in order.

Each call asks for one sheet of the views in reading order: front, three-quarter, side (the subject's own left) and back, of the subject alone on a flat background chosen clear of the palette. The views take the bible's palette, mood, style notes and the subject's description, not the photos' look. A subject whose `subjects.<subject>.kind` (or `identities.<subject>.kind`) is `prop` or `structure` gets the style notes without the `proportions` axis; `character` is the default ([target-profile.md](target-profile.md#style-bible)).

## Proportions and the sheet's layout

On models with size tiers, the sheet uses **2K** at every ratio, including a square sheet with no bounds. On `routes.turnaround`, `size` selects the tier, or `providerOptions` can set it when `size` is absent. Bounds choose the ratio. Without bounds the route's ratio applies. The model chooses the pixel dimensions at that tier. The table gives pixel sizes for models that accept exact dimensions.

The cells take the subject's declared shape from `subjects.<subject>.bounds` (or `identities.<subject>.bounds`): `widthM`, `heightM` and `depthM`. The ratio is the wider of width and depth over height:

| Width (or depth) over height | Exact-pixel sheet          | Cells                 |
| ---------------------------- | -------------------------- | --------------------- |
| no `bounds`                  | 2 x 2, at the route's size | the route's shape     |
| 0.8 or less (tall)           | 2 x 2, 1024x1536           | 2:3, taller than wide |
| above 0.8, under 1.25        | 2 x 2, 1024x1024           | square                |
| 1.25 or more (wide)          | 2 x 2, 1536x1024           | 3:2, wider than tall  |

The prompt states the grid, the cell's shape and a clear margin of 10% of the cell on every side, and the borders as shares of the sheet on tiered models. With exact dimensions it gives pixel sizes and borders.

**Flat subjects.** A subject is flat when its depth is under a tenth of its width, so its side view would be an edge-on line. A flat subject's sheet holds three views (front, three-quarter, back):

- one column of 3 at 2:3 (2:1 cells) when it is at least as wide as tall;
- else one row of 3 at 3:2 (1:2 cells).

Its run, checks and pick use those three. `turnaround.json`'s `layout` lists the `views` it holds; a layout without `views` holds all four.

## The cut and its checks

Each sheet is cut on its layout's exact grid and each view is matted. A candidate is rejected, with its reasons kept, when:

- a cell is empty: its largest figure covers under 0.5% of the cell. Each cell is judged alone, so a narrow side view still counts;
- a figure touches its cell's edge;
- a view's painted background differs from the requested colour (`ground-colour`) or the matte recovers figure markings close enough to be mistaken for background (`ground-overlap`);
- a view's matte leaves a background edge (the halo and leftover-background checks, limit `--max-halo`);
- a view shows something besides the subject (`turnaround:not-subject`).

**`turnaround:not-subject`.** One `turnaround-subject` decision per view is shown the view before the matte, its name and the subject's description. Parts the description names count as the subject, and so do back views and edge-on profiles. It answers `alone`, or what else the view shows: an animal, a person, scenery or another object. Any other answer, or a failed decision, fails.

The check is model-backed: it rejects only on a model it was measured on ([design decision](decisions/model-checks.md#model-backed-checks-advisory-at-01)). The default `turnaround-subject` model meets the bars ([design decision](decisions/turnaround.md#turnarounds-subject-check-asks-per-view-wide-cells-keep-a-margin-flat-subjects-get-three-views)). On another model the reason is marked `shadow`, and `turnaround.json`'s `filtering` says `advisory`.

**`turnaround:views`.** One `vision` call per generated sheet checks the direction each view faces and compares held and worn items. A missing item counts only where it should be visible. These findings are advisory until measured. The JSON answer lists them in the candidate's `reasons` with a `finding` giving the view and either its actual `facing` or the `missing` item, and `contact.png` shows them under its views. Passing sheets with no warnings come first. Pick by the original candidate number.

It exits 0 when a candidate passes, else 5 `qa_found_nothing`.

## Files

Per candidate `c<n>/` in the run directory: `sheet.png` and one PNG per view (`<view>.png`). Beside them, `turnaround.json` (the layout and each check's `filtering`), `contact.png`, one row per candidate beside the photos, and `compare-c<n>.png` per passing candidate, for a phone: its views above the photos, in the pick's [`previews`](library.md#facets-and-staged-candidate-links).

## Photos stay with the developer

Photos and videos are never copied or committed. They are read in place and go only to the turnaround route's provider, or the `reference-view` route's for `--check-photos`, without their metadata (EXIF, XMP, IPTC: where and when a photo was taken, and its device) ([design decision](decisions/metadata.md#a-reference-image-leaves-as-displayed-without-its-metadata)). Records name each photo by a label (`photo 1`), the file's sha256 and media type, never its path. `contact.png` and `compare-c<n>.png` show the photos, so they stay in the run directory, which `init` git-ignores.

The [prompt policy](prompt-policy.md) checks text, not images: what a photo shows is the developer's responsibility.

## Picking

`pick --run <turnaround run> [--candidate <id>]` needs no `--target`. It approves the subject's identity lock, so only a person confirms it, never headless settings: it exits 8 `confirmation_required` until a record, an MCP form, the TTY or `assetgrove confirm <id>` does. A rejected candidate cannot be picked.

It writes each view to `turnarounds/<subject>/<view>.png` beside the bible, with `<view>.provenance.json`: the view, sheet, run, candidate, photo labels and hashes, call records, checks and confirmation. It then edits only the anchor and lock lines it sets in the bible; comments, quoting and other entries keep their bytes:

- One positive anchor per view, with `role: turnaround <view>`, `subject`, `view` (`front`, `three-quarter`, `left` or `back`) and `license` from the route's output grant. They replace earlier anchors under `turnarounds/<subject>/`.
- `identities.<subject>`: `turnaround` is the three-quarter view, `references` the others, `approved: true`, and `version` is `<runId>/<candidate>` (a repeat pick of the same candidate keeps the version unless the fingerprint changes). A pick keeps `kind`, `bounds`, `sidedFeatures`, independently written `proportions` and `palette` from an existing lock. Otherwise it takes the bible’s palette and quotes build details from the subject description when present. The approved views supply visual evidence. The world’s proportions stay out of the lock. `signatureFeatures` hold the subject's current description: in place of the subject's name, else first; the other features are kept. `referenceLicense` is set to `NOASSERTION` only when the bible has none.

## Afterwards

`stage`, `generate-sheet`, and `plan` and `apply` of a character send the views as its references. Identity is scored against the lock by `import` and `generate-sheet` of a sheet, `apply` of a character plan, `character-3d` `stage`, `look-dev`, `audit` and `identity-eval`. A 2D `stage` makes no identity call. A `character-3d` `stage` reads them, `front` required, as its approved turnaround ([characters-3d.md](characters-3d.md)).
