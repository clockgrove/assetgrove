# @clockgrove/assetgrove-icons

The icons pack for Assetgrove: one icon per asset, at one size, checked for contrast against the backgrounds it will sit on.

## Install

```sh
npm install -D @clockgrove/assetgrove-icons@<v>
```

`<v>` is the version of `@clockgrove/assetgrove` you use. List the pack under `extensions` in the developer settings:

```json
{ "extensions": ["@clockgrove/assetgrove-icons"] }
```

## The `icons:family` kind

An icon family is the assets that share a `subject`. Each asset is one icon:

```json
{ "kind": "icons:family", "assetId": "save-idle", "subject": "save" }
```

The target profile needs a `kinds["icons:family"]` block, or plan exits 2 `invalid_input`:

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

| Field         | What                                                         |
| ------------- | ------------------------------------------------------------ |
| `size`        | The side of a square icon, in whole pixels.                  |
| `backgrounds` | A non-empty list of flat `#rrggbb` colours the icon sits on. |
| `layout`      | Optional, as for any kind.                                   |

Generate it as any asset, with `stage`. One `icons:still` call (role `image`) draws the icon. The pack scales it to fit `size` square, centred, and applies the profile's alpha and colour rule. It sets no typed call parameters, so any image route works.

## Checks

### `icons:boundary-contrast`

Exact, free, and it filters. For each background, the icon is composited over it and its boundary is found at the profile's `style.alpha.threshold`:

- an icon pixel is inside when its alpha is at least the threshold;
- a boundary pixel is an inside pixel with a left, right, up or down neighbour outside;
- that neighbour, composited too, is its background pixel; beyond the image edge it is the bare background.

The check fails when the lowest WCAG 2.2 contrast ratio between those pairs is below 3:1. It gives one reason per background, with the ratio truncated to three decimals (2.9996 reads `2.999:1`). An icon with nothing visible at the threshold fails.

**Set the threshold.** Under soft alpha the default threshold is 1, so the faint edge pixels that scaling leaves become the boundary. They fail on every background, even for a dark icon on white. Set `style.alpha.threshold` (128 judges the half-covered edge) or `style.alpha.mode` `"binary"`:

```json
{ "style": { "alpha": { "mode": "soft", "threshold": 128 } } }
```

The check uses WCAG's formula but does not prove WCAG conformance, which depends on what the icon conveys and its real surroundings.

### `icons:identifiable`

A model check, advisory. For each background it asks one boolean decision (operation `icons:identify`, role `decisions`): is the icon recognisable as its subject? The pack ships no stability entry, so its reasons never filter ([QA checks](../../docs/extensions.md#qa-checks)).

## Family consistency

Audit the family's folder; there is no family check:

```sh
npx assetgrove audit asset://<game>/by-subject/<family>/ --dry-run
npx assetgrove audit asset://<game>/by-subject/<family>/
```

The audit scores each member's style against the bible and the other members, and reports the spread. `--dry-run` prints the forecast.

## Routing

| Operation        | Setting                    | Role without it |
| ---------------- | -------------------------- | --------------- |
| `icons:still`    | `routes["icons:still"]`    | `image`         |
| `icons:identify` | `routes["icons:identify"]` | `decisions`     |

## Limits

One icon size per profile. To pack icons onto shared atlas pages, list core's `atlas-pack` hand-off preset in the target profile.

## Extension API

The package declares `"assetgrove": { "api": 3 }` and a peer range on `@clockgrove/assetgrove`. It declares extension `icons` with the kind `icons:family`, its operations `icons:still` and `icons:identify`, and its two checks.

## Development

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
pnpm test
```

The tests use the scripted provider and never call a model.
