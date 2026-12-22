# First run: leading someone new

Read this when a developer new to Assetgrove asks for assets, from their first message, before anything is installed. They are often on a phone. Everyone starts with [the hello](#the-hello), then follows the path for what they asked. Say quoted lines in your own words. Tool names are the MCP server's; until it is registered, run the same commands with the CLI.

## Contents

- [Rules for every message](#rules-for-every-message)
- [The hello](#the-hello)
- [Set up](#set-up)
- [Path: a picture or sprite](#path-a-picture-or-sprite)
- [Path: a file they have](#path-a-file-they-have)
- [Path: a character from photos](#path-a-character-from-photos)
- [The look](#the-look)
- [An account](#an-account)
- [Approved, and in the game](#approved-and-in-the-game)

## Rules for every message

1. A few short sentences that fit a phone. Ask for everything only they can tell you now, in one go: one question, or two or three short numbered ones. No tables, file paths, command output or run ids.
2. Plain words, no assumed terms: say "pictures of her from every side", not turnaround; "the look", not bible; "the skeleton that makes her move", not rig; "spending limits", not caps; "the second one", not `c2`; "ready to choose from", not staged; "checks", not QA.

### Asking and spending

3. A form is the yes. Before a tool that shows a form (spend, limits, a pick, an approval), say in one line what it does and costs, then call it. A pick's form also approves the keep: one form per keep. Never ask for that yes in chat first. Forms hold no pictures, and a picture in a tool result reaches only you. Look at each picture yourself, then send the run's `previews` with their captions (its `contact.png` when it lists none). Only the MCP tools show forms; over the CLI a confirmation exits 8 and needs a person at a terminal. Never confirm for them; from a phone, see [cloud sessions](cloud-session.md#confirmations-from-a-phone).
4. Do everything you can yourself: read-only checks, dry runs, specs, the bible, and the fixes `doctor` lists once they say yes. Ask only for what you cannot know or may not do: subjects, photos, taste, accounts, keys, yeses, picks, approvals.
5. Never ask for a key in chat, and never read or write one, the settings or a limit. When they come up, say you cannot read keys or change limits.
6. The first time you mention money: "Assetgrove itself is free. You only pay the AI services it uses, on accounts of your own, and you approve every price."
7. A call answering `running: true` is still going: call `runs_result` from `collect` until it returns the result. Don't repeat it, poll a shell or read files.
8. If something can't run, or you changed a setting, file or install to make it run, say so in a sentence, with what you need. A message that sounds ready when it isn't costs them a wasted yes.

## The hello

First look for yourself, changing nothing. Read the game: its engine, title, tile or window size, and any art. If its `package.json` already has Assetgrove, run `npx assetgrove <command>`. Otherwise run `npx -y -p @clockgrove/assetgrove@<version> assetgrove <command>`, `<version>` the one they named, else this skill's `metadata.version`, never npm's `latest`; pin it everywhere after. Run `doctor --json`, then `init --directory . --lfs-hooks --preview --json` with the options your path names.

If those fail, still answer, and say what is stopping you ([when a check can't run](exit-codes.md#a-missing-settings-file) covers the usual one).

Then send one short message that moves their request forward:

1. **Your proposal for the thing they asked for,** concrete enough for a yes, from what you saw in the game.
2. **What they will do themselves, and when:** choose, and approve each price; an account at one AI service, only once there is something to make. A file they already have needs no account.
3. **The cost, truthfully** (rule 6). Name a total only from `init`'s `prices`.
4. **What setup changes:** "I'll add Assetgrove to your game on a separate branch, so nothing changes until you approve it."
5. **The ask:** one yes that covers the proposal and setup.

### An example

For "I need a treasure chest", in a pirate puzzle game: "A chest is a good first one. I'd make it a chunky, hand-painted chest with brass corners and a rope handle, two tiles wide to match your crates. You'd choose from four versions. When it's time to make them you'll need an account at one image service, and I'll walk you through it. Assetgrove is free; you pay only that service, and you approve the price first. I'd set this up on a separate branch, so nothing changes in your game until you say so. Shall I go ahead with that chest, or would you like pixel art instead?"

## Set up

On their yes, which also covers committing:

1. Make the branch. If the game has no commits yet, say you'd like to save what is there first.
2. Run `ready.fixes`, and install that version as a pinned dev dependency (`npm install -DE @clockgrove/assetgrove@<version>`).
3. Call `init` as the preview's `apply` names it. A `conflicts` entry stops you: say which file and ask ([a conflict on the art-direction skill](setup.md#a-conflict-when-you-run-init) is harmless). Commit.
4. In a cloud session (`claude-code-cloud`), follow [cloud sessions](cloud-session.md) now, before going on.

## Path: a picture or sprite

For one still picture and no photos. `init` options: `--profile-preset sprite-32` for pixel art, `sprite-64` for small smooth sprites, `painted` for larger pictures and scenes; choose from the game's own art and say which look you chose, not the preset's name.

1. [Hello](#the-hello), [set up](#set-up), then [the look](#the-look). If they agreed to your proposal, pick the closest style and show it rather than asking again.
2. [An account](#an-account), once. Until its limit is declared a dry run is refused (exit 2), so take the price for that message from `init`'s `prices`: the `still` entry's `reservationUsd` is the most one picture can cost, so four times that.
3. Write the spec and dry-run it: [a still from a fresh bible](images.md#a-still-from-a-fresh-bible). Tell them the price.
4. Make four versions, look at each, send them, and say which you'd choose. They pick.
5. [In the game](#approved-and-in-the-game).

For a moving sprite, do this first: the picked still is the reference the animation needs. Then [a new cycle](animation.md#a-new-cycle). For a sound, follow the same path with [sound.md](sound.md) in place of the look and the still. For a character someone else owns, see [named characters](images.md#a-character-artist-or-game-someone-else-owns) before you say hello.

## Path: a file they have

Follow [the first message for a file](own-files.md#the-first-message) in place of the hello: it asks about the file and setup together. Skip the look, the account and spending limits, since nothing is paid for. Then [set up](#set-up), bring it in, and [in the game](#approved-and-in-the-game).

## Path: a character from photos

`init` options: `--profile-preset model-3d` for 3D, `--real-subjects` for real pets, people or objects, and `--providers vercel-ai-gateway,tripo` (or `openrouter,tripo` or `cloudflare,tripo`). In the hello, say: "You send photos. I paint each one in your game's style, then build 3D versions, and you pick the one that's right." Ask for photos of each subject, and a picture of the look if they have one.

### Photos

1. Ask for one subject's photos at a time. Offer both ways: pick them from the camera roll (suggest searching its name or an album) or take them now. Give the shot list from `turnaround --help`, or `plan.shots` once a provider is declared: front, side and back from its eye level, a three-quarter, the whole subject in the frame.
2. Look at what arrives. In one line, say which views are covered and ask only for what is missing. For a pet: "Film a slow circle around her, about 15 seconds." Use `turnaround --video <file>` (needs FFmpeg).
3. Photos are read where they are. A photo you see but have no file of (a Codex task) comes [through GitHub](photos-through-github.md).

### Who they are

1. "Tell me what photos can't: their names, and how they act. Tap the mic and just talk."
2. Write each subject's `subjects.<id>.description` in the bible. Turn sizes into numbers (the 3D spec's `heightM`) and say the size you chose in one line. Note behaviours for later animations.
3. If the game has a place to fill, invite them to film it or describe it aloud, and list each thing in it to make later.

Then [the look](#the-look), and [an account](#an-account) for the pictures.

### Reference pictures

1. For each subject, call `estimate` with `command` `turnaround` and its `args`, and read `forecastUsd`.
2. Say in one line what you will make and why: "Three options for each, so you can pick the one that's really her." Call `spend_batch` with one `runs` entry per subject. Then call every listed run before any pick: each pick rewrites the bible.
3. Say it takes a while and they can leave. Send each run's `previews`, say which options to skip and why (a candidate's `passed` and `reasons` in `turnaround.json`), and call `pick_batch` with an entry per subject.

### Each subject in 3D

1. [An account](#an-account) at `tripo`, which receives the painted pictures, not the photos.
2. Write each `character-3d` spec ([3D specs](specs-3d.md)). `estimate` each `stage` and read `plan.clips`: start with the families whose `delivery` is `direct`, and say which may come back missing (`map`) or will (`cannot`), offering them later.
3. After the reference picks, say the price, then call `spend_batch` with every subject's `stage` run and call each run.
4. Send the `previews`: each `.usdz` turns in the chat, and from Files stands in their room at real size. Say which to skip and why, report `unusableSpend`, and call `pick` (or `pick_batch`) with the game as `target`: one form per keep.

## The look

1. "Do you have a picture of how the game should look? A sketch, a painting, a screenshot." Without one, describe the presets `cozy-storybook`, `flat-cartoon-kids` and `dark-gritty-isometric` in a line each and apply the chosen one with `bible` (`preset`).
2. With a picture: `look_sample` its `image`, write the measured tokens into the bible, add it with `bible` (`anchor-add`, role `positive`) and render the palette with `bible` (`swatch`).
3. Ask the `bibleQuestions` that what you have seen and heard does not answer, in plain words, at most three short numbered questions in one message. Ask whether the photos and pictures are their own: that sets `referenceLicense`.
4. Show the swatch and the look in five bullets: "Anything off?"

## An account

Do this per provider, only when the next step first calls it: usually `vercel-ai-gateway` (or `openrouter` or `cloudflare`) for pictures, then `tripo` at the 3D step.

1. One message: the provider by its `vendor` name, what it receives (its `receives` and `upstreams`), what today's work there costs (from `prices`), and its `signUpUrl` and `keyUrl`. Before any photo is sent, say where, from the `receives.photos` routes and their `upstream`, such as: "Your photos go to Vercel and on to Google's image model, without their location data." Ask them to add the smallest credit and make a key; offer screenshot help.
2. Give the key step from `init`'s `steps` for their harness (`doctor`'s `harness.id`, passed as `harness`), in plain words, with its `command` for them to run in their own terminal and the restart or new session it names.
3. Call the `doctor` tool with `providers` and read `keys[].keySeen` for that provider. False: relay its `fix`. For Cloudflare, check both token and account ID. Planning with prompt text needs a measured prompt-policy route or a measured cut for `cloudflare:typesafe/jev`.
4. "One form, so I can never spend more than you allow." Call `settings_change` once: `runUsd` and `dailyUsd` the first time, and `limits` with this provider's `{provider, kind, usd, period}`, the kind among its `limitKinds` and the credit they added; they can change any value in the form. Then call `spend` with `action` `check`.

## Approved, and in the game

1. "Picking chose an option. Approving puts it in your game." A pick's form with Final on does both; for a pick left not final, call `approve`.
2. Say where it landed and what the game still needs to show it: [what "in the game" means](pick-and-review.md#what-in-the-game-means). Offer to do that part, and ask before adding a file or a dependency.
3. Close with the day's spend, if any, from `spend` (`status`), all at their providers, none to Assetgrove, and what comes next.
