# Turnarounds from photos

`turnaround` turns a subject's photos into turnaround candidates: the front, three-quarter, side and back views of the subject in the bible's look. A person picks one, and its views become that subject's references and identity lock, ready for character and 3D runs. A turnaround from a description alone is not offered.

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

One image edit per candidate on the `edit` route. Each asks for one sheet of four views in a 2 x 2 grid: row 1 is the front and the three-quarter view, row 2 is the side (the subject's own left side) and the back. The views are redrawn in the bible's look: its palette, mood, style notes and the subject's description. The photos are sent as the edit's references, in the order given.

## The cut and its checks

Each sheet is cut on its exact 2 x 2 grid into four views, and each view is matted (background removed). A candidate is rejected, and its reasons kept, when:

- a cell is empty;
- a figure touches its cell's edge;
- a view's matte leaves a background edge (the halo and leftover-background checks, limit `--max-halo`).

The command exits 0 with candidates when at least one passes, and exits 5 `qa_found_nothing` when none does.

## Files

In the run directory, per candidate `c<n>/`: `sheet.png`, `front.png`, `three-quarter.png`, `side.png` and `back.png`. Beside them, the record `turnaround.json` and `contact.png`: one row per candidate's four views, beside the photos. Look at `contact.png` to choose.

## Photos stay with the developer

Photos are never copied or committed. They are read where the developer keeps them and go only to the edit route's provider. The run record, the call records and the provenance name each photo by a label (`photo 1`), its sha256 and its media type, never its path. `contact.png` shows the photos, so it stays in the run directory, which `init` git-ignores.

## The prompt policy

The [prompt policy](prompt-policy.md) runs on the request's text, as on every paid command. The photos are references, and the policy cannot judge an image, so what a photo shows is the developer's responsibility.

## Picking

`pick --run <turnaround run> [--candidate <id>]` needs no `--target` for a turnaround run; every other run still exits 2 without it. Its pick approves the subject's identity lock, so only a person confirms it: headless settings do not answer it, and it exits 8 `confirmation_required` until a record, an MCP client's form, the TTY or `assetgrove confirm <id>` does. A rejected candidate cannot be picked. It writes the chosen candidate's views to `turnarounds/<subject>/<view>.png` beside the bible, each with `<view>.provenance.json`: the subject, the view, its sha256, the sheet's sha256, the run and candidate, each photo's label, sha256 and media type, the edit call's record, the checks and the confirmation.

It then rewrites the bible's front matter (YAML comments there are not kept):

- one positive anchor per view, with `role: turnaround <view>`, `subject`, `view` (`front`, `three-quarter`, `left` or `back`) and `license` from the route's output grant. They replace earlier anchors under `turnarounds/<subject>/`.
- `identities.<subject>`: `turnaround` is the three-quarter view, `references` are the other three, `approved: true` and `version` is `<runId>/<candidate>`. `signatureFeatures`, `proportions` and `palette` are kept from an existing lock, or else taken from `subjects.<subject>.description`, `axes.proportions` and the bible's palette. `referenceLicense` is `NOASSERTION` only when the bible has none.

## Afterwards

`stage`, `generate-sheet`, and `plan` and `apply` of a character with that subject send the views as its references. The runs that score identity score against the lock: `import` and `generate-sheet` of a sheet, `apply` of a character plan, a `character-3d` `stage`, `look-dev`, `audit` and `identity-eval`; a 2D `stage` makes no identity call. A `character-3d` `stage` reads the declared views, with `front` required, as its approved turnaround (see [characters-3d.md](characters-3d.md)). The bible needs no hand edit.
