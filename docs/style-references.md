# Style references

## What they are

Style references are images of the game's own approved art that steer new generations toward its look. The bible lists them in `styleReferences`. Assetgrove sends a few with each new-image call and tells the model to match their style, not their subjects. They need no training. For a trained model of the developer's own, see [local-style.md](local-style.md).

The live measure (the style check's pass rate with and without them, for character and prop stills) is `scripts/style-references-bench.ts`. On a neutral synthetic sample, 3 style references raised the pass rate from 25% to 88% for characters and from 0% to 88% for props ([decisions.md](decisions.md#style-references-the-games-own-art-steers-new-images-822)).

## Adding them

`styleReferences` is an optional list in the `BIBLE.md` front matter. Each entry names exactly one of `anchor` or `asset`:

```yaml
styleReferences:
  - { anchor: ../../refs/hut.png, rights: own, kind: structure }
  - { asset: hero-idle, rights: own, kind: character }
```

| Field    | Required | Meaning                                                                                                                                                               |
| -------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `anchor` | one of   | The path of a positive anchor, as written in `anchors.positive`.                                                                                                      |
| `asset`  | one of   | A library asset id, as on its card.                                                                                                                                   |
| `rights` | yes      | `own` (the art is the developer's) or `licensed` (licensed for use as a generation reference).                                                                        |
| `kind`   | no       | An asset kind such as `still`, or a subject kind: `character`, `prop`, `structure`.                                                                                   |
| `look`   | no       | A declared look. The entry is sent only for assets of that look; one with no look only for assets with none. An anchor's own `look` applies when the entry sets none. |

`bible describe` validates the list. The `rights` mark is the developer's statement; Assetgrove does not check it.

## What may be one

Only art the developer marks with `rights`.

- An anchor must be a positive anchor.
- A library asset must be `approved` on its card and an image.
- An asset whose origin is third-party (imported) is refused unless its recorded supplier terms say `reference: yes`. Not stated counts as no, as at hand-off.

A refusal exits 2 `invalid_input` at the plan step, before any spend.

## What is sent and how many

Every new-image generation takes them: `stage` of a `still` (and of any pack kind whose operation has the `image` role), `generate-sheet`, each facing `fill-facings` generates, and `apply` of a plan. They follow the request's own references (subject references, perspective sample, palette swatch). The prompt gets one line saying the images are the game's approved art whose style, not subjects, to match.

These calls do not take them: edits of an existing image (sprite-strip frames from the approved key pose, `request-change`, `vary`, `fix-frame`, look-dev) and turnarounds.

An entry already among the request's own references (its subject references and key pose; for `plan` and `apply` also every positive anchor of the look) is left out before the choice is cut to the route's count, so the next entry takes its place and the recorded choice is what is sent. On `plan` and `apply` only library assets are therefore added.

The route field `styleReferences` (integer 0 to 16) says how many the route's model takes per call. The default `still` and `sheet` routes (`openai/gpt-image-2`) take 4. Any other route takes none until settings set it on the route or role:

```json
{ "routes": { "still": { "provider": "...", "model": "...", "styleReferences": 3 } } }
```

See [settings.md](settings.md#route-options).

## How they are chosen

The choice is made per request at the plan step.

1. Entries whose look matches the spec's look (strict: an entry with no look matches only a spec with none), less those already among the request's own references.
2. Among those, entries whose `kind` matches the spec's kind or its subject's kind come first, entries with no `kind` next, the others last.
3. When more match than the largest route takes, they are ranked by image search: the search pack's `find` with the subject's first reference image, as for near matches. Without that, they keep the listed order.

The chosen files are part of the request digest, so changing one is a new request.

## What the plan and provenance record

Every paid command's dry run (the WorkPlan JSON) has `styleReferences`:

- `matched`: how many entries matched.
- `ranking`: `nearest` or `listed`.
- `searchError`: set when the search failed.
- `references`: the ranked list, each with its source (`anchor` or `asset`), path, asset id, kind and sha256.
- `calls`: per image operation, the operation, the model and how many it sends.
- `unsupported`: operations whose route's model takes none, each with the operation and model.

Each image call's record in the candidate's provenance (`calls[]`) has `styleReferences`: the role, path and sha256 of each one it sent, in order.

## When to refresh

- After approving new art that shows the look better than the current references, such as the first approved characters or tiles of a new area.
- When the bible's look changes (new axes, a new look, a version bump). Art approved under the old look teaches the old look.
- When an asset used as a reference is replaced by a new version. Its media and hash change, so later requests are new requests.
- Drop an entry whose asset was rejected or whose licence ended.

Keep the list small and representative. The model takes only a few per call.
