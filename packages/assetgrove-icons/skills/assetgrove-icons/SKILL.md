---
name: assetgrove-icons
description: Makes UI icons for a game, one per asset at one size, and checks that each stays readable on the backgrounds it will sit on. Use when someone needs inventory, ability, button or menu icons ("icons for my crafting menu", "a save icon that matches the others"), says an icon is hard to see on a dark or light panel, or wants to check that an icon family looks consistent. Needs the optional @clockgrove/assetgrove-icons pack for Assetgrove. Not for app store or desktop app icons, web icon fonts, SVG icon sets or drawing an icon in code.
license: MIT
compatibility: Needs @clockgrove/assetgrove and Node 26 or later, and a provider key to generate.
---

# Assetgrove for icons

After settings approval, `extensions add icons` copies the installed pack’s `assetgrove-icons` skill into `.agents/skills` and `.claude/skills` alongside the core skills from `init`. If the person confirms in a terminal, repeat `extensions add icons` to install the skill. Repeat after updates. It replaces local edits to the packaged files.

The pack adds the kind `icons:family`: one icon per asset, at one size, checked for contrast against the backgrounds the game uses. The `assetgrove` skill has the loop every asset follows (forecast, confirm, show, pick) and what only a person decides; load it too. `extensions` shows whether the pack is loaded; `extensions add icons` installs it and asks the person to list it in settings.

## Set up the profile

Ask the person two things: the icon size, and the colours of the panels the icons sit on. Then add to the target profile:

```json
{
  "style": { "alpha": { "mode": "soft", "threshold": 128 } },
  "kinds": {
    "icons:family": {
      "size": 32,
      "backgrounds": ["#f4efe1", "#1d2b35"],
      "layout": { "media": "assets/icons/{{spec.subject}}/{{spec.assetId}}.{{output.extension}}" }
    }
  }
}
```

- `size` is the side of a square icon in whole pixels. A profile has one size.
- `backgrounds` is one or more flat `#rrggbb` colours.
- `layout` is optional.
- Set `style.alpha.threshold` (128 judges the half-covered edge) or `style.alpha.mode: "binary"`. Under soft alpha the default threshold is 1, so the faint edge pixels that scaling leaves become the boundary, and every icon fails on every background.

Without the block, plan exits 2 `invalid_input`.

## Make an icon

1. Write one spec per icon. Icons that share a `subject` are a family:

   ```json
   { "kind": "icons:family", "assetId": "save-idle", "subject": "save" }
   ```

2. Forecast, then run `assetgrove stage --spec <spec.json> --bible <BIBLE.md> --profile <profile.json>`. For a set, confirm every icon's run at once with `spend_batch`.
3. Show the candidates, then the person picks; `pick_batch` takes the whole set in one form.

One `icons:still` call (role `image`) draws each icon. The pack scales it to fit the square, centred, and applies the profile's alpha and colour rule. Any image route works: settings `routes["icons:still"]` and `routes["icons:identify"]`, else roles `image` and `decisions`.

## Read the checks

- **`icons:boundary-contrast`** is exact, free and rejects. It puts the icon on each background and fails when any boundary pixel's WCAG contrast ratio with the background beside it is below 3:1. One reason per background names it and the ratio, truncated to three decimals. An icon with nothing visible at the threshold also fails. If it fails on every background, check the threshold first. Otherwise change the icon (an outline often helps) or the backgrounds; retrying the same image can't pass.
- **`icons:identifiable`** asks a model, once per background, whether the icon is recognisable as its subject. It is advice (`shadow`) and never rejects: pass its reasons on.

The contrast check uses WCAG's formula but doesn't prove WCAG conformance, which depends on what the icon conveys and its real surroundings. Don't claim it does.

## Check a family

No check covers a whole family. `audit` scores each member's style against the bible and the others and reports the spread. It is paid, informs the person, and never rejects or approves:

```sh
assetgrove audit asset://<game>/by-subject/<family>/ --dry-run
assetgrove audit asset://<game>/by-subject/<family>/
```

To pack icons onto shared atlas pages, list core's `atlas-pack` hand-off preset in the profile.
