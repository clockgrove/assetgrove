# First run: leading someone new

Follow this when a developer who has never used Assetgrove asks for assets, from their first message, before anything is installed. They are often on a phone. Take the steps in order. Each quoted line is what to say, in your own words. Tool names are the MCP server's; until step 5 registers it, run the same commands with the CLI.

## Rules for every message

1. One ask per message, a few short sentences. No tables, no file paths, no command output.
2. Plain words. Never assume they know a path, a provider or a term: say "pictures of her from every side", not turnaround; "the look", not bible; "spending limits", not caps.
3. A form is the yes. Before a tool that shows a form (spend, limits, a pick, an approval), say in one line what it does and costs, then call it. Never ask for that yes in chat first. Only the MCP tools show forms; over the CLI a confirmation exits 8 and needs a person at a terminal (in Codex, see [below](#in-a-codex-cloud-task)).
4. Do everything you can yourself: read-only checks, dry runs, specs, the bible, and the fixes `doctor` lists once they say yes. Ask them only for what you cannot know or may not do: their subjects, photos, taste, accounts, keys, yeses, picks and approvals.
5. Never ask for a key in chat, and never read or write one, the settings or a limit; say so when they come up.
6. The first time you mention money: "Assetgrove itself is free. You only pay the AI services it uses, on accounts of your own, and you approve every price."

## In a Codex cloud task

There, with no form or terminal, the developer approves on GitHub. Before the first confirmation, ask them to set up the Codex environment once: its setup script writes the developer settings with [`githubApproval`](https://github.com/clockgrove/assetgrove/blob/main/docs/settings.md#github-approval), the variable `ASSETGROVE_GITHUB_TOKEN` holds a token that can only read this repository, and agent internet reaches `api.github.com`. On exit 8 with `error.confirmation.github`, commit the file it names, ask them to update the pull request and comment `github.approve` on it, then run it again.

## 1. Hello, and what setup changes

1. Check read-only, changing nothing. With nothing installed, run `npx -y -p @clockgrove/assetgrove@latest assetgrove <command>`: `--version`, then `doctor --json`, then `init --directory . --preview --json`. Pass `--profile-preset model-3d` for 3D models (`painted` for stills, `sprite-32` for pixel sprites), `--real-subjects` for real pets, people or objects, and `--providers` naming every provider the work needs (`vercel-ai-gateway,tripo` for 3D). Look at the game yourself: its engine, its packages.
2. Send the opening:
   - What happens, in their terms: "You send photos. I paint each one in your game's style, then build 3D versions, and you pick the one that's right."
   - The cost line (rule 6). Name a total only from `init`'s `prices`.
   - What you need from them: photos of each subject, a picture of the look if they have one, an account at each AI service when its first step comes, and their choices.
   - What setup changes: each entry of the preview's `files` in plain words, Assetgrove as a pinned dev dependency at that version, and `doctor`'s `ready.fixes`. Say it all goes on a branch with a pull request, committed as you go, so their game is untouched until they merge.
   - One ask: "OK to set it up?"
3. On their yes, which also answers committing: make the branch, run `ready.fixes`, install that version as a pinned dev dependency, and call `init` as the preview's `apply` names it. A `conflicts` entry stops you: say which file and ask. Commit.

## 2. Photos of each subject

1. Ask for one subject's photos at a time. Offer the camera roll or taking them now. Give the shot list from `turnaround --help`, or `plan.shots` once a provider is declared: front, side and back from its eye level, a three-quarter, the whole subject in the frame.
2. Look at what arrives. Say which views are covered and ask only for what is missing. For a subject that won't hold still: "Walk a slow circle around her and take eight or ten. Blurry ones are fine."
3. Photos are read where they are and never committed.

## 3. Who they are

1. "Tell me what photos can't: their names, and how they act. Tap the mic and just talk."
2. Write each subject's `subjects.<id>.description` in the bible. Turn sizes into numbers (the 3D spec's `heightM`) and say the size you chose in one line. Note behaviours for later animations.
3. If the game has a place to fill, invite them to film or describe it, and list each thing in it as an asset to make later.

## 4. The look

1. "Do you have a picture of how the game should look? A sketch, a painting, a screenshot." Without one, describe the presets `cozy-storybook`, `flat-cartoon-kids` and `dark-gritty-isometric` in a line each and apply the chosen one with `bible` (`preset`).
2. With a picture: `look_sample` its `image`, write the measured tokens into the bible, add it with `bible` (`anchor-add`, role `positive`) and render the palette with `bible` (`swatch`).
3. Ask the `bibleQuestions` that what you have seen and heard does not answer, in plain words, at most three short numbered questions in one message. Ask whether the photos and pictures are their own: that sets `referenceLicense`.
4. Show the swatch and the look in five bullets: "Anything off?"

## 5. An account, when its first paid step comes

Do this for each provider only when the next step is the first that calls it: usually `vercel-ai-gateway` for the reference pictures, then `tripo` at the 3D step.

1. One message: the provider by its `vendor` name, what it receives (its `receives` and `upstreams`), what today's work there costs (from `prices`), and its `signUpUrl` and `keyUrl`. Before any photo is sent, say where, from the `receives.photos` routes and their `upstream`, such as: "Your photos go to Vercel and on to Google's image model, without their location data. They stay out of your repo." Ask them to add the smallest credit it offers and make a key, and offer to help from a screenshot.
2. The key never enters the chat. Give the key step from `init`'s `steps` for their harness (`doctor`'s `harness.id`, passed as `harness`), in plain words. Say you cannot read it.
3. Call the `doctor` tool with `providers` and read `keys[].keySeen` for that provider. False: relay its `fix`.
4. "One form, so I can never spend more than you allow." Call `settings_change` once: `runUsd` and `dailyUsd` the first time, and `limits` with this provider's `{provider, kind, usd, period}`, the kind among its `limitKinds` and the credit they added; they can change any value in the form. Then call `spend` with `action` `check`.

## 6. Reference pictures

1. For each subject, call `estimate` with `command` `turnaround` and its `args`, and read `forecastUsd`. Step 5 comes first for a provider not yet set up.
2. Say what you will make and why: "Three options for each, so you can pick the one that's really her." Call `spend_batch` with one `runs` entry per subject. Then call every listed run before any pick: each pick rewrites the bible.
3. Say it takes a while and they can leave. Show each run's `contact.png`, say which options to skip and why (a candidate's `passed` and `reasons` in `turnaround.json`), and call `pick_batch` with an entry per subject.

## 7. Each subject in 3D

1. Step 5 for `tripo`. It receives the painted pictures, not the photos.
2. Write each `character-3d` spec ([3D characters](https://github.com/clockgrove/assetgrove/blob/main/docs/characters-3d.md)). `estimate` each `stage` and read `plan.clips`: start with the families whose `delivery` is `direct`, and say which may come back missing (`map`) or will (`cannot`), offering them later.
3. Say the price, then call `spend_batch` with every subject's `stage` run, after the step 6 picks. Call each run.
4. Show the candidates, say which to skip and why, report `unusableSpend`, and call `pick` (or `pick_batch`) with the game as `target`.

## 8. Approved, and in the game

1. "Picking chose an option. Approving puts it in your game." Call `approve`.
2. Place it with [the Three.js guide](https://github.com/clockgrove/assetgrove/blob/main/docs/threejs.md). Ask before adding a file or a dependency.
3. Close with the day's spend from `spend` (`status`), all of it at their providers and none to Assetgrove, and what comes next.
