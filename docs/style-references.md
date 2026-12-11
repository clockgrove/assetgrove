# Style references

Style references are images of the game's own approved art that steer new generations toward its look. The bible lists them in `styleReferences`. Assetgrove sends a few with each new-image call and tells the model to match their style, not their subjects. They need no training; for a model trained on the developer's own art, see [local-style.md](local-style.md).

`scripts/style-references-bench.ts` measures the style check's pass rate with and without them ([decisions.md](decisions.md#style-references-the-games-own-art-steers-new-images-822)).

## Adding them

`styleReferences` is an optional list in the `BIBLE.md` front matter. Each entry names exactly one of `anchor` or `asset`:

```yaml
styleReferences:
  - { anchor: ../../refs/hut.png, rights: own, kind: structure }
  - { asset: hero-idle, rights: own, kind: character }
```

| Field    | Required | Meaning                                                                                                                                                          |
| -------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `anchor` | one of   | The path of a positive anchor, as written in `anchors.positive`.                                                                                                 |
| `asset`  | one of   | A library asset id.                                                                                                                                              |
| `rights` | yes      | `own` (the developer's art) or `licensed` (licensed as a generation reference). The developer's statement; Assetgrove does not check it.                         |
| `kind`   | no       | An asset kind such as `still`, or a subject kind: `character`, `prop`, `structure`.                                                                              |
| `look`   | no       | A declared look. The entry goes only to assets of that look; one with no look only to assets with none. An anchor's own `look` applies when the entry sets none. |

`bible describe` validates the list. These are refused, exit 2 `invalid_input` at the plan step:

- an anchor that is not a positive anchor;
- a library asset that is not `approved` or not an image;
- a third-party asset whose supplier terms do not say `reference: yes` ([supplier terms](sheet-import.md#supplier-terms)).

## What is sent and how many

New-image generations take them: `stage` of a `still`, `generate-sheet`, each facing `fill-facings` generates, and `apply`. So does `stage` of a pack kind whose operation has the `image` role. They follow the request's own references. The prompt gets one line saying to match their style, not their subjects.

On a Gemini image route (such as `google/gemini-nano-banana-3`), a still, sheet or sprite-strip frame goes in the labelled layout (#886). The look and style text comes first. Each subject reference is labelled to give shape, proportions and identity only, never its rendering. The perspective sample and palette swatch have their own labels. Each style reference follows them, nearest the subject text (#918), labelled as the game's approved art whose rendering, line, shading, palette and texture to copy. The subject and pose text comes last, closed by a line that the rendering comes from the style references. A sheet with a facing states it, names the view to take from a many-sided subject reference, gives each frame's place among the motion's beats, and restates the facing last (#918). The layout never asks for pixel art or a sprite; the image "will be scaled down". Its other image calls send each image labelled by role, then the labelled style references, then their prompt. Other routes stay flat. Provenance records `promptLayout`.

Edits of an existing image do not take them: sprite-strip frames from the key pose, `request-change`, `vary`, `fix-frame`, look-dev and turnarounds.

An entry already among the request's own references is left out before the count is cut, so the next entry takes its place. On `plan` and `apply`, every positive anchor of the look is already a reference, so only library assets are added.

The route field `styleReferences` (integer 0 to 16) sets how many the route's model takes per call. The default `still` and `sheet` routes take 4; any other route takes none until settings set it on the route or role ([settings.md](settings.md#route-options)):

```json
{ "routes": { "still": { "provider": "...", "model": "...", "styleReferences": 3 } } }
```

## How they are chosen

The plan step chooses per request:

1. Entries whose look matches the spec's look exactly (no look matches only no look), less those already among the request's references.
2. Entries whose `kind` matches the spec's or its subject's kind come first, entries with no `kind` next, the others last.
3. When more match than the largest route takes, the search pack's `find` ranks them by the subject's first reference image. Without it, they keep the listed order.

The chosen files are part of the request digest, so changing one is a new request.

## What the plan and provenance record

Every paid command's dry run has `styleReferences`:

- `matched`: how many entries matched.
- `ranking`: `nearest` or `listed`.
- `searchError`: set when the search failed.
- `references`: the ranked list, each with its source (`anchor` or `asset`), path, asset id, kind and sha256.
- `calls`: per image operation, the model and how many it sends.
- `unsupported`: operations whose route's model takes none.

Each image call in the candidate's provenance (`calls[]`) records `styleReferences`: the role, path and sha256 of each one sent, in order.

## When to refresh

Keep the list small and representative. Refresh it:

- after approving art that shows the look better, such as the first characters or tiles of a new area;
- when the bible's look changes: art approved under the old look teaches the old look;
- when a referenced asset gets a new version (its hash changes, so later requests are new);
- when an asset is rejected or its licence ends: drop the entry.
