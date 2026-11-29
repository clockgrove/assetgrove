# Turnarounds from photos

`turnaround` turns a subject's photos into turnaround candidates: the front, three-quarter, side and back views of the subject alone, redrawn in the bible's look. A person picks one, and its views become that subject's references and identity lock, ready for character and 3D runs. A turnaround from a description alone is not offered.

The subject may be a character, a prop or a structure, and its photos may be ordinary scene photos: the dog on its lawn, the bowl on the kitchen floor with a raccoon at it, the fence with the garden behind. The request asks for the named subject alone, and a check rejects a view that shows anything else (below). Tight crops of the subject still help: the less of the scene a photo shows, the less there is for the model to draw by mistake.

```sh
assetgrove turnaround --subject fern --photo fern-1.jpg --photo fern-2.jpg \
  --bible art/BIBLE.md --profile art/target-profile.json --dry-run
assetgrove turnaround ... # AI_GATEWAY_API_KEY
assetgrove pick --run .assetgrove/runs/<run> --candidate c1
assetgrove stage ... # now reads the picked views
```

Options: `--subject <id>`, `--photo <file>` (repeat for each photo), `--bible`, `--profile`, `--candidates` (default 3), `--cap <usd>`, `--max-halo <fraction>` (default 0.005), `--work-item`, `--provider-script`, `--runs` (default `.assetgrove/runs`), `--round` (default 1), `--dry-run` and `--json`. The MCP tool `turnaround` takes `subject`, `photo` (an array of paths), `bible`, `profile`, `candidates`, `cap`, `maxHalo`, `workItem`, `runs` and `round`.

It is a paid run like every other. The free plan step (`--dry-run`, or `estimate`) shows the forecast; a person confirms the spend; every call is reserved against the cap and the spend ledger. The run is in `<runs>/r-<16 hex>/`. Each candidate's cost is recorded from its call record: route, model, request ID and cost.

## What is sent

One image call per candidate on the `turnaround` route, whose default is `openai/gpt-image-2`: a model that redraws from reference images, not one that keeps the photo (`edit`'s default, `bfl/flux-kontext-pro`, preserves the photo's look and scene, so it is not used). `routes.turnaround` in the settings overrides it like any operation, and `roles.edit` applies when that is unset ([settings.md](settings.md)). The photos are sent as references, in the order given.

Each call asks for one sheet of four views: the front, the three-quarter view, the side (the subject's own left side) and the back, in reading order. It asks for the named subject alone, isolated from the photos' scene: no other animals, people or objects, no ground, floor, sky or surroundings, on a plain background. The views are redrawn in the bible's look, not the photos': its palette, mood, style notes and the subject's description. A subject whose `subjects.<subject>.kind` (or `identities.<subject>.kind`) is `prop` or `structure` gets the bible's style notes without the ones it scopes to characters (the `proportions` axis, which describes figures); `character` is the default ([target-profile.md](target-profile.md#style-bible)).

## Proportions and the sheet's layout

The sheet's cells take the subject's declared shape, from `subjects.<subject>.bounds` (or `identities.<subject>.bounds`): `widthM`, `heightM` and `depthM`. The cell's width over its height follows the wider of the subject's width and depth over its height:

| Subject's width (or depth) over height | Sheet                      | Cells                 |
| -------------------------------------- | -------------------------- | --------------------- |
| no `bounds`                            | 2 x 2, at the route's size | the route's shape     |
| 0.8 or less (tall)                     | 2 x 2, 1024x1536           | 2:3, taller than wide |
| above 0.8, under 1.25                  | 2 x 2, 1024x1024           | square                |
| 1.25 to under 2 (wide)                 | 2 x 2, 1536x1024           | 3:2, wider than tall  |
| 2 or more (very wide)                  | 2 x 2, 1536x1024           | 3:2, wider than tall  |

The prompt says the grid and the cell's shape, and the call asks for the layout's size in place of the route's. It also asks for a clear margin around each figure, stated as a share of the cell: at least 10% of the cell's width on the left and right and 10% of its height above and below. When the size is known it also gives the cells in pixels: each cell's size, where the invisible borders between them fall, and the central box a figure keeps to. Every layout gets the same cell sentence: the cell's shape, then "fit the whole subject to that shape". A very wide subject, twice as wide (or deep) as it is tall or more, gets the same 3:2 cells and the same sentence. The one-column sheet of four 8:3 cells it had until #641 is gone, since the model ignored its rows (in #638's live sample a bench 2.0 m wide and 0.8 m tall passed on none of 3 candidates in it). In the 3:2 cells the figures mostly keep clear of the cell's edges: in #641's live sample that bench passed every check on 7 of 9 candidates (twice) with "fit the whole subject to that shape", against 4 of 9 with a sentence giving its widest view's declared width:height (2.5:1) in its place; most failures were its three-quarter view touching its cell's edge. With either sentence the model drew the bench's front about 1.75:1, not 2.5:1: it follows the photo's bench more than the declared bounds, so stating the ratio bought nothing (#643). The edge check below is not loosened: a figure the cell's edge cuts off still fails.

**Flat subjects.** A subject is flat when its declared bounds make its side view too small to count as a figure: at the sheet's scale (the four-view layout above, its cells less the margin, the subject's width or depth and height fitted to them), the side view's box (`depthM` wide, `heightM` tall) is under the empty-cell check's speck bound, 4% of that layout's cell area (the slicer's label fraction; 15,729 px for a 768 x 512 cell). The limit itself is not flat. A subject 2.4 m wide and 1.2 m tall is flat at 0.1 m deep and not at 0.2 m (the limit). A counter 2.4 m wide, 0.9 m tall and 0.65 m deep gets four views, and so does a mailbox 0.5 m wide, 1.2 m tall and 0.25 m deep. How wide the side view is next to the front plays no part. Until #645 a subject was flat when its side view was a third of its front view's width or narrower, the ratio the slicer uses to tell labels from figures, which gave that counter three views. A flat subject's sheet holds three views, front, three-quarter and back, in three cells: one column of 3 at 1024x1536 (2:1 cells) when it is at least as wide as tall, else one row of 3 at 1536x1024 (1:2 cells). Its run writes those three views, the not-subject check judges those three, and its pick writes those three anchors: the identity lock's `turnaround` is the three-quarter view and its `references` are the front and the back. `turnaround.json`'s `layout` lists the `views` it holds; a layout without `views` holds all four.

## The cut and its checks

Each sheet is cut on its layout's exact grid into its views (four, or a flat subject's three), and each view is matted (background removed). A candidate is rejected, and its reasons kept, when:

- a cell is empty: nothing in it is a figure as large as the speck bound, 4% of the cell's area (the slicer's label fraction). The cell is judged alone: a side view a third of the front's area or smaller still counts. Other sheet kinds keep the slicer's size drop between figures and labels;
- a figure touches its cell's edge;
- a view's matte leaves a background edge (the halo and leftover-background checks, limit `--max-halo`);
- a view shows something besides the subject (`turnaround:not-subject`, below).

**`turnaround:not-subject`.** One `turnaround-subject` decision per view of each candidate ([models.md](models.md)) is shown that view as drawn, before the matte, with the view's name and the subject's description from the bible; the parts the description names (a counter's grill, a stair's railings) count as the subject, and a back view or an edge-on side profile is still the subject. It judges only whether something besides the subject is drawn, and chooses between `alone` and what else the view shows: another animal, a person, scenery (ground, floor, sky, surroundings) or another object. Any answer but `alone` is a failing reason that names each such view and what else it shows; a decision that fails is a failing reason too. The check is model-backed, so it filters only on a model it has been measured right on ([decisions.md](decisions.md#model-backed-checks-advisory-at-01)). Version 2, asked per view, met the bars on the default `turnaround-subject` model, `perplexity/pplx-decider-v1.2`, on a labelled set with back views, edge-on profiles, flat subjects and subjects with named parts ([decisions.md](decisions.md#turnarounds-subject-check-asks-per-view-wide-cells-keep-a-margin-flat-subjects-get-three-views-638)), so there it rejects; on another model its reason is marked `shadow`, recorded but not used to filter, and `turnaround.json`'s `filtering` says `advisory`. The labelled set and its measurement are `test/fixtures/turnaround-subject/` and `scripts/turnaround-subject-set.ts`.

The command exits 0 with candidates when at least one passes, and exits 5 `qa_found_nothing` when none does.

## Files

In the run directory, per candidate `c<n>/`: `sheet.png`, `front.png`, `three-quarter.png`, `side.png` and `back.png`. Beside them, the record `turnaround.json` (with the sheet's `layout` and each model-backed check's `filtering` state) and `contact.png`: one row per candidate's four views, beside the photos. Look at `contact.png` to choose.

## Photos stay with the developer

Photos are never copied or committed. They are read where the developer keeps them and go only to the turnaround route's provider. The run record, the call records and the provenance name each photo by a label (`photo 1`), its sha256 and its media type, never its path. `contact.png` shows the photos, so it stays in the run directory, which `init` git-ignores.

## The prompt policy

The [prompt policy](prompt-policy.md) runs on the request's text, as on every paid command. The photos are references, and the policy cannot judge an image, so what a photo shows is the developer's responsibility.

## Picking

`pick --run <turnaround run> [--candidate <id>]` needs no `--target` for a turnaround run; every other run still exits 2 without it. Its pick approves the subject's identity lock, so only a person confirms it: headless settings do not answer it, and it exits 8 `confirmation_required` until a record, an MCP client's form, the TTY or `assetgrove confirm <id>` does. A rejected candidate cannot be picked. It writes the chosen candidate's views to `turnarounds/<subject>/<view>.png` beside the bible, each with `<view>.provenance.json`: the subject, the view, its sha256, the sheet's sha256, the run and candidate, each photo's label, sha256 and media type, the sheet's and the decision's call records, the checks and the confirmation.

It then rewrites the bible's front matter (YAML comments there are not kept):

- one positive anchor per view, with `role: turnaround <view>`, `subject`, `view` (`front`, `three-quarter`, `left` or `back`) and `license` from the route's output grant. They replace earlier anchors under `turnarounds/<subject>/`.
- `identities.<subject>`: `turnaround` is the three-quarter view, `references` are the other three, `approved: true` and `version` is `<runId>/<candidate>`. `signatureFeatures`, `proportions`, `palette`, `kind` and `bounds` are kept from an existing lock, or else taken from `subjects.<subject>.description`, `axes.proportions` and the bible's palette. `referenceLicense` is `NOASSERTION` only when the bible has none.

## Afterwards

`stage`, `generate-sheet`, and `plan` and `apply` of a character with that subject send the views as its references. The runs that score identity score against the lock: `import` and `generate-sheet` of a sheet, `apply` of a character plan, a `character-3d` `stage`, `look-dev`, `audit` and `identity-eval`; a 2D `stage` makes no identity call. A `character-3d` `stage` reads the declared views, with `front` required, as its approved turnaround (see [characters-3d.md](characters-3d.md)). The bible needs no hand edit.
