# BIBLE.md, the style bible

`BIBLE.md` is a world's style bible: YAML front matter (the constitution) and Markdown prose after it. `init` writes it to `.assetgrove/art-direction/BIBLE.md` from a preset; the target repository owns it. Every `--bible` command reads it. The full reference is [target-profile.md](https://github.com/clockgrove/assetgrove/blob/main/docs/target-profile.md#style-bible) and [generation-knobs.md](https://github.com/clockgrove/assetgrove/blob/main/docs/generation-knobs.md#four-layers).

## Fields

| Field                    | Required             | What it is                                                                                                                                                                                                                                                                                                 |
| ------------------------ | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format`                 | yes                  | `assetgrove-style-bible/1`, first. `assetgrove migrate BIBLE.md --kind style-bible` adds it.                                                                                                                                                                                                               |
| `version`                | yes                  | Cards record it; `library drift` lists assets made under any other version (equality, not order), so change it when the look changes.                                                                                                                                    |
| `world`, `preset`        | yes                  | The world's name, and the preset the bible started from.                                                                                                                                                                                                                                                   |
| `axes`                   | yes                  | The look: `rendering` (`painterly`, `naturalistic`, `flat-cartoon`, `pixel`, `stylised-3d`), `realism`, `proportions`, `detailDensity`, `texture`, `lightingKey`. `outline` has `weight` (`none`, `thin`, `bold`) and `colour`, a token reference such as `"{outline}"`. `shading` is `soft`, `cel-2-3-tone` or `flat`. |
| `looks`                  | no                   | Axis overrides keyed by look name (`character`, `environment`). A spec whose `look` names one gets those axes and that look's anchors.                                                                                                                                                                   |
| `tone`                   | yes                  | `audience` (`young-kids`, `all-ages`, `teen`, `mature`), `moodRange`, `contentLimits`.                                                                                                                                                                                                                    |
| `adjustable`             | yes                  | What a brief may adjust: `mood` (a subset of `tone.moodRange`), enumerations, and numeric bounds inside the tokens' ranges. Audience, tone, palette, colour rule, identity, content limits, rendering and proportions can never be listed.                                                                 |
| `anchors`                | yes                  | `positive` and `negative` image lists. Each has `path` (relative to the bible) and `role`, and optionally `subject`, `look`, `view`, `license` and `use`.                                                                                                                                                         |
| `styleReferences`        | no                   | Approved art sent as style references with new-image calls. Each entry names an `anchor` (a positive anchor's path) or `asset` (an approved image's id). It sets `rights` (`own` or `licensed`), and optionally `kind`, `look` and `use`. An imported asset needs supplier terms with `reference: yes`. See [style-references.md](https://github.com/clockgrove/assetgrove/blob/main/docs/style-references.md). |
| `colorRule`              | yes                  | `full`, or `palette` to snap colours to the palette.                                                                                                                                                                                                                                                       |
| `tokens`                 | yes                  | DTCG typed tokens: `palette` (at least one sRGB `color` token), `light`, `rim`, `fog.colour` and the outline colour token. The `number` tokens `fog.density`, `valueRange.min`/`max` and `saturation.min`/`max` each lie within 0..1.                                                                          |
| `identities`             | yes (may be `{}`)    | Identity locks keyed by subject: `version`, `approved: true` and `turnaround` (an approved image). Optional: `references`, `signatureFeatures`, `proportions`, `palette` (hex), `kind`, `bounds` (as in `subjects`, which wins). `sidedFeatures` lists `{feature, side}`, `side` being the character's own `left` or `right`. `use` covers its images. |
| `referenceLicense`       | when it lists images | The terms the anchors, lock images and perspective sample were provided under: an SPDX ID, `LicenseRef-*` or `NOASSERTION`. An anchor's `license` overrides it. Provenance records them unchecked.                                                                                                                                         |
| `perspective`            | for 2D stages        | The image whose camera angle stills, strips and sheets match.                                                                                                                                                                                                                                              |
| `perspectiveDescription` | no                   | The view in words for vision QA, such as `isometric, three-quarter view from above`.                                                                                                                                                                                                                       |
| `subjects`               | no                   | `{ <subject>: { description, kind?, bounds? } }`: plain words for the prompt and QA. `kind` is `character` (default), `prop` or `structure`. `bounds` is `{ widthM, heightM, depthM }` in metres and shapes the turnaround's cells.                                                                        |

An anchor's `view` is `front`, `left`, `right`, `back`, `three-quarter`, `sheet` (several views) or `detail`. `left` and `right` are the character's own sides. A 3D character request needs a reference that shows `front`; without `view`, a model judges it.

Every image path must resolve inside the project root. The prose's `Do's and Don'ts` section says how to read the anchors; planning reads it.

`use: local` keeps an image from every model: a command that would send it exits 2 `invalid_input`, and `plan` and `apply` leave it out ([local images](https://github.com/clockgrove/assetgrove/blob/main/docs/local-images.md)).

## Who reads what

- **`plan` and `apply`** compile the whole constitution into the prompt, attach the locked subject's turnaround, and use the negative anchors.
- **`stage`, `generate-sheet`, `import`, `look-dev`, `request-change` and `fix-frame`** read the bible's style view:
  - a subject's references: the positive anchors naming it, then its lock's turnaround and references. Negative anchors are never sent.
  - the palette, the perspective sample and its description;
  - style notes from every axis, the audience and each content limit.
- **Style references** go with `stage` of a still, `generate-sheet`, `plan` and `apply`, up to the route's `styleReferences` count. Never with edits or turnarounds.
- **A brief** adjusts only what `adjustable` lists. Any other departure from the bible is refused, naming the field.

## Passing a look

A tool that knows the look passes it as a JSON file to `init --look <file.json>` (the MCP `init` tool's `look`):

```json
{
  "tokens": {
    "palette": { "ink": { "$type": "color", "$value": { "colorSpace": "srgb", "components": [0.1, 0.1, 0.2] } } },
    "valueRange": { "min": { "$type": "number", "$value": 0.1 }, "max": { "$type": "number", "$value": 0.95 } }
  }
}
```

It may also set `axes`, `tone`, `colorRule`, `perspectiveDescription`, `subjects`, `adjustable` and the tokens `light`, `rim`, `outline`, `fog` (`colour`, `density`) and `saturation` (`min`, `max`). Any other key is refused. Each key set replaces the preset's; the rest come from `--style-preset`, and `adjustable.mood` defaults to `tone.moodRange`. Colours are literal sRGB `color` tokens whose `hex`, if given, matches the components rounded to 8 bits. Numbers are `number` tokens within 0..1, `min` at most `max`. A refused value exits 2 `invalid_input`, naming its `field`, and writes nothing. Anchors, locks and images come later.

## Changing the bible

1. Edit the front matter, or run `assetgrove bible preset --bible BIBLE.md --preset <preset>`.
2. Run `assetgrove bible describe --bible BIBLE.md` to validate it (no model call).
3. Change `version` when the look changes. `apply` refuses plans made from an earlier bible.
4. After changing an identity lock, run `assetgrove identity-check --bible BIBLE.md --subject <name>` (paid; `--dry-run` forecasts it).
5. Refresh `styleReferences` when the look changes or a referenced asset is replaced.
6. Give each new image a licence: `referenceLicense`, or the anchor's own `license`.
