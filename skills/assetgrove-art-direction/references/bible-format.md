# BIBLE.md, the style bible

Read this to write or change a bible, or to learn what a field does and which commands read it.

`BIBLE.md` is a world's style bible: YAML front matter (the constitution), then Markdown prose. `init` writes it to `.assetgrove/art-direction/BIBLE.md`; the target owns it. Every `--bible` command reads it (never JSON). The full reference is [target-profile.md](https://github.com/clockgrove/assetgrove/blob/main/docs/target-profile.md#style-bible) and [generation-knobs.md](https://github.com/clockgrove/assetgrove/blob/main/docs/generation-knobs.md#four-layers).

- [Fields](#fields)
- [Anchors and the swatch](#anchors-and-the-swatch)
- [Who reads what](#who-reads-what)
- [Passing a look](#passing-a-look)
- [Changing the bible](#changing-the-bible)

## Fields

| Field                    | Required             | What it is                                                                                                                                                                                                                                                                                                 |
| ------------------------ | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format`                 | yes                  | `assetgrove-style-bible/1`, first.                                                                                                                                                                                                               |
| `version`                | yes                  | Cards record it; `library drift` lists assets made under any other version.                                                                                                                                    |
| `world`, `preset`        | yes                  | World name and starting preset.                                                                                                                                                                                                                                                   |
| `axes`                   | yes                  | The look: `rendering` (`painterly`, `naturalistic`, `flat-cartoon`, `pixel`, `stylised-3d`), `realism`, `proportions`, `detailDensity`, `texture`, `lightingKey`. `outline` has `weight` (`none`, `thin`, `bold`) and `colour`, a token reference such as `"{outline}"`. `shading` is `soft`, `cel-2-3-tone` or `flat`. |
| `looks`                  | no                   | Axis overrides keyed by look name (`character`, `environment`); a spec naming one gets its axes and anchors.                                                                                                                                                                   |
| `tone`                   | yes                  | `audience` (`young-kids`, `all-ages`, `teen`, `mature`), `moodRange`, `contentLimits`.                                                                                                                                                                                                                    |
| `adjustable`             | yes                  | What a brief may adjust: `mood` (a subset of `tone.moodRange`), enumerations, numeric bounds inside the tokens' ranges. Never audience, tone, palette, colour rule, identity, content limits, rendering or proportions.                                                                 |
| `anchors`                | yes                  | `positive` and `negative` image lists. Each has `path` (relative to the bible), `role`, and optional `subject`, `look`, `view`, `license`, `use`.                                                                                                                                                         |
| `styleReferences`        | no                   | Approved art sent with new-image calls. Each names an `anchor` (a positive anchor's path) or `asset` (an approved image's id). It sets `rights` (`own` or `licensed`), optionally `kind`, `look` and `use`. An imported asset needs supplier terms with `reference: yes`. See [style-references.md](https://github.com/clockgrove/assetgrove/blob/main/docs/style-references.md). |
| `colorRule`              | yes                  | `full`, or `palette` to snap colours to the palette.                                                                                                                                                                                                                                                       |
| `tokens`                 | yes                  | DTCG typed tokens: `palette` (at least one sRGB `color` token), `light`, `rim`, `fog.colour` and the outline colour token. The `number` tokens `fog.density`, `valueRange.min`/`max`, `saturation.min`/`max` lie within 0..1. A palette colour may set `"$extensions": {"assetgrove": {"role": ...}}`: `ground`, `ink`, `mid` or `accent` (outside the ranges on purpose: a highlight, glow or seal).                                                                          |
| `identities`             | yes (may be `{}`)    | Identity locks keyed by subject: `version`, `approved: true`, `turnaround` (an approved image). Optional: `references`, `signatureFeatures`, `proportions`, `palette` (hex), `kind`, `bounds` (as in `subjects`, which wins). `sidedFeatures` lists `{feature, side}` (the character's own `left`/`right`). `use` covers its images. |
| `referenceLicense`       | when it lists images | The terms of the anchors, lock images and perspective sample: an SPDX ID, `LicenseRef-*` or `NOASSERTION`. An anchor's `license` overrides it.                                                                                                                                         |
| `perspective`            | for 2D stages        | The image whose camera angle stills, strips and sheets match.                                                                                                                                                                                                                                              |
| `perspectiveDescription` | no                   | The view in words for vision QA, such as `isometric, three-quarter view from above`.                                                                                                                                                                                                                       |
| `subjects`               | no                   | `{ <subject>: { description, kind?, bounds? } }`: plain words for prompt and QA. `kind` is `character` (default), `prop` or `structure`. `bounds` (`{ widthM, heightM, depthM }`, metres) shapes the turnaround's cells.                                                                        |

An anchor's `view`: `front`, `left`, `right` (the character's own), `back`, `three-quarter`, `sheet` or `detail`; a 3D character needs `front`, else a model judges.

Image paths resolve inside the project root; the prose's `Do's and Don'ts` reads anchors.

## Anchors and the swatch

For a first walk cycle, run `assetgrove bible add-subject --bible BIBLE.md --subject fern --description "a green fox"`, then `assetgrove bible anchor add --bible BIBLE.md --subject fern --role positive --image fern.png`. To match its camera angle, use the returned `anchor.path` in `assetgrove bible perspective --bible BIBLE.md --path <anchor.path>`. Each edit shows its change and waits for a person to confirm. Use `--preview` to see it without writing.

`assetgrove bible anchor add --bible BIBLE.md --image <file>[#xywh=…] --role positive|negative` copies the image (or region) under `anchors/` and lists it, with optional `--subject`, `--look`, `--view` and `--license`; repeating it changes nothing. `bible anchor remove --path <path>` unlists one, keeping the file. Each returns the change and writes it only after a person confirms (exit 8 until `assetgrove confirm <id>`); `--preview` writes nothing. Neither changes `version`. Bad input exits 2 `invalid_input` naming `field`. `bible swatch --out <file.png>` writes the palette swatch models receive.

`use: local` images never reach a model: sending one exits 2 `invalid_input`; `plan` and `apply` skip it ([local images](https://github.com/clockgrove/assetgrove/blob/main/docs/local-images.md)).

## Who reads what

- **`plan` and `apply`** compile the constitution, attach the locked subject's turnaround and use negative anchors.
- **`stage`, `generate-sheet`, `import`, `look-dev`, `request-change` and `fix-frame`** read the bible's style view:
  - a subject's references: positive anchors naming it (with a `look`, only for that look's specs), then its lock's turnaround and references; never negative anchors.
  - the palette, the perspective sample and its description;
  - style notes from every axis, the audience and each content limit.
- **Style references** go with `stage` of a still, `generate-sheet`, `plan` and `apply`, after the request's own, up to the route's `styleReferences` count; never with edits or turnarounds.
- **A brief** adjusts only what `adjustable` lists; anything else is refused, naming the field.

## Passing a look

Use `bible preview --look <file.json>` to inspect proposed values before changing the project bible. A look file can contain just the measured palette.

```json
{
  "tokens": {
    "palette": { "ink": { "$type": "color", "$value": { "colorSpace": "srgb", "components": [0.1, 0.1, 0.2] } } }
  }
}
```

It may also set `axes`, `tone`, `colorRule`, `perspectiveDescription`, `subjects`, `adjustable`, a palette colour's `role` and the tokens `light`, `rim`, `outline`, `fog` (`colour`, `density`), `valueRange` (`min`, `max`) and `saturation` (`min`, `max`). Any other key is refused. Each key set replaces the preset's; the rest come from `--style-preset`; `adjustable.mood` defaults to `tone.moodRange`. Colours are literal sRGB `color` tokens; a `hex` matches the 8-bit-rounded components. Numbers are `number` tokens within 0..1, `min` ≤ `max`. A refused value exits 2 `invalid_input` naming `field` and writes nothing. Anchors come later (`bible anchor add`). `bible preview --look <file.json> --style-preset <id> [--world <name>] [--real-subjects]` prints that BIBLE.md, writing nothing; `--json` adds `fromLook`, `fromPreset` and `realism`.

## Changing the bible

1. Use the action for the field: `bible preset`, `bible anchor add` or `remove`, `bible subject` (an existing subject's description), `bible moods` or `bible content-limits`. Each writes only after the person confirms. For any other field, show them the exact change, wait for their yes, then edit only those lines.
2. Validate it: `assetgrove bible describe --bible BIBLE.md`. `warnings` names each non-`accent` palette colour whose HSV value or saturation leaves `valueRange` or `saturation`; it never fails.
3. Change `version` when the look changes; `apply` refuses older plans.
4. A turnaround pick writes an identity lock. After one changes, run `assetgrove identity-check --bible BIBLE.md --subject <name>` (paid).
5. Refresh `styleReferences` when the look or a referenced asset changes; drop entries whose asset was rejected or licence ended.
