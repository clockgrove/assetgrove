---
name: assetgrove-icons
description: Load when an Assetgrove project makes icons, one icon per asset at one size, that must stay readable on set backgrounds. Needs the optional @clockgrove/assetgrove-icons package listed in the developer settings; covers the icons:family kind, its profile block, the icons:boundary-contrast and icons:identifiable checks, auditing a family and its limits.
---

# Assetgrove for icons

`@clockgrove/assetgrove-icons` loads only once a person lists it under `extensions` in the developer settings. It adds the kind `icons:family`: one icon per asset, at one size.

## Set it up

Add `kinds["icons:family"]` to the target profile. `size` is the side of a square icon in whole pixels. `backgrounds` is a non-empty list of flat `#rrggbb` colours the icon will sit on. `layout` is optional. Without the block, plan exits 2 `invalid_input`.

```json
{
  "kinds": {
    "icons:family": {
      "size": 32,
      "backgrounds": ["#f4efe1", "#1d2b35"],
      "layout": { "media": "assets/icons/{{spec.subject}}/{{spec.assetId}}.{{output.extension}}" }
    }
  }
}
```

Before making icons, set `style.alpha.threshold` (128 judges the half-covered edge) or `style.alpha.mode: "binary"` in the profile. Under soft alpha the default threshold is 1, so the faint edge pixels that scaling leaves become the boundary and fail the contrast check on every background.

## Make an icon

An icon family is the assets that share a `subject`. Name it in each spec:

```json
{ "kind": "icons:family", "assetId": "save-idle", "subject": "save" }
```

Then `assetgrove stage --spec <spec.json> --bible <BIBLE.md> --profile <profile.json>`; add `--dry-run` for the forecast. One `icons:still` call (role `image`) draws it; the pack scales it to fit `size` square, centred, and applies the profile's alpha and colour rule. Any image route works. Routes: settings `routes["icons:still"]` and `routes["icons:identify"]`, else roles `image` and `decisions`.

## Read the checks

- `icons:boundary-contrast` is exact, free and filters. It composites the icon over each background and takes the boundary at `style.alpha.threshold`. It fails when the lowest WCAG contrast ratio between boundary pixels and their adjacent background is below 3:1. One reason per background names it and the ratio, truncated to three decimals. An icon with nothing visible at the threshold fails. Do not retry the same image. When it fails on every background, check the threshold first; otherwise fix the icon or the backgrounds.
- `icons:identifiable` asks a model, once per background, whether the icon is recognisable as its subject. It is advisory (`shadow`) and never filters. Treat its reasons as a prompt for a person.

The contrast check uses WCAG's formula. It does not prove WCAG conformance, which depends on what the icon conveys and its real surroundings.

## Audit a family

There is no family check. Audit the subject's folder:

```sh
assetgrove audit asset://<game>/by-subject/<family>/ --dry-run
assetgrove audit asset://<game>/by-subject/<family>/
```

It scores each member's style against the bible and the other members, and reports the spread. The audit informs a person; it never rejects or approves.

## Limits

One size per profile. To pack icons onto shared atlas pages, list core's `atlas-pack` hand-off preset in the target profile.
