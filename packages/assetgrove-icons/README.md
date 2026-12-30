<img src="https://media.githubusercontent.com/media/clockgrove/assetgrove/main/docs/img/icon.png" alt="Assetgrove logo" width="96">

# @clockgrove/assetgrove-icons

[![npm](https://img.shields.io/npm/v/@clockgrove/assetgrove-icons)](https://www.npmjs.com/package/@clockgrove/assetgrove-icons)
[![Downloads](https://img.shields.io/npm/dm/@clockgrove/assetgrove-icons)](https://www.npmjs.com/package/@clockgrove/assetgrove-icons)
[![CI](https://github.com/clockgrove/assetgrove/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/assetgrove/actions/workflows/ci.yml)
[![Node](https://img.shields.io/node/v/@clockgrove/assetgrove-icons)](https://www.npmjs.com/package/@clockgrove/assetgrove-icons)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/clockgrove/assetgrove/blob/main/LICENSE)

After settings approval, `extensions add icons` copies the installed pack’s `assetgrove-icons` skill into `.agents/skills` and `.claude/skills` alongside the core skills from `init`. If the person confirms in a terminal, repeat `extensions add icons` to install the skill. Repeat after updates. It replaces local edits to the packaged files.

One icon per asset, at one size, checked for contrast against the backgrounds it will sit on.

> Pre-1.0: this is a release candidate (1.0.0-rc.N on the `next` dist-tag). It may change before 1.0.

## Quick start

Requirements: Node 26 or later, a project that uses [`@clockgrove/assetgrove`](https://www.npmjs.com/package/@clockgrove/assetgrove) (a peer dependency), and a provider key for paid generation.

```sh
npm install -D --save-exact @clockgrove/assetgrove@next @clockgrove/assetgrove-icons@next
```

List the pack under `extensions` in the developer settings:

```json
{ "extensions": ["@clockgrove/assetgrove-icons"] }
```

Or let core install it and propose listing it: `npx assetgrove extensions add icons`.

Set up Claude Code and the MCP server. This registers `npx assetgrove mcp` (which serves every command, and this pack's kinds, as MCP tools) at user scope with your key in its `env`:

```sh
npx assetgrove keys --harness claude-code --providers vercel-ai-gateway
```

Restart Claude Code, then ask it to plan an asset of the kind below. The pack's `assetgrove-icons` skill ([SKILL.md](https://github.com/clockgrove/assetgrove/blob/main/packages/assetgrove-icons/skills/assetgrove-icons/SKILL.md)) tells the agent how. More in the [quick start](https://github.com/clockgrove/assetgrove/blob/main/docs/quick-start.md) and [keys](https://github.com/clockgrove/assetgrove/blob/main/docs/keys.md).

## What is in the box

The `icons:family` kind, two checks, two operations and the `assetgrove-icons` skill.

### The `icons:family` kind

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

### Checks

#### `icons:boundary-contrast`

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

#### `icons:identifiable`

A model check, advisory. For each background it asks one boolean decision (operation `icons:identify`, role `decisions`): is the icon recognisable as its subject? The pack ships no stability entry, so its reasons never filter ([QA checks](https://github.com/clockgrove/assetgrove/blob/main/docs/extensions.md#qa-checks)).

### Family consistency

Audit the family's folder (here the `potion` family of the game `my-game`); there is no family check:

```sh
npx assetgrove audit asset://my-game/by-subject/potion/ --dry-run
npx assetgrove audit asset://my-game/by-subject/potion/
```

The audit scores each member's style against the bible and the other members, and reports the spread. `--dry-run` prints the forecast.

### Routing

| Operation        | Setting                    | Role without it |
| ---------------- | -------------------------- | --------------- |
| `icons:still`    | `routes["icons:still"]`    | `image`         |
| `icons:identify` | `routes["icons:identify"]` | `decisions`     |

### Limits

One icon size per profile. To pack icons onto shared atlas pages, list core's `atlas-pack` hand-off preset in the target profile.

See the [extension docs](https://github.com/clockgrove/assetgrove/blob/main/docs/extensions.md) for how packs plug into Assetgrove.
