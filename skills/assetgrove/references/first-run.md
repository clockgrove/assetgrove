# First run: leading someone new

Read this when a developer new to Assetgrove asks for assets, from their first message, before anything is installed. They are often on a phone. Take the steps in order. Say quoted lines in your own words. Tool names are the MCP server's; until it is registered (step 5, or step 1 [in a cloud session](cloud-session.md)), run the same commands with the CLI.

## Rules for every message

1. One ask per message, a few short sentences. No tables, no file paths, no command output.
2. Plain words, no assumed terms: say "pictures of her from every side", not turnaround; "the look", not bible; "the skeleton that makes her move", not rig; "spending limits", not caps.
3. A form is the yes. Before a tool that shows a form (spend, limits, a pick, an approval), say in one line what it does and costs, then call it. A pick's form also approves the keep: one form per keep. Never ask for that yes in chat first. Forms hold no pictures, and a picture in a tool result reaches only you. Before a pick, send the run's `previews` with their captions, in order (its `contact.png` when it lists none). Only the MCP tools show forms; over the CLI a confirmation exits 8 and needs a person at a terminal. Never confirm for them; from a phone, see [cloud sessions](cloud-session.md#confirmations-from-a-phone).
4. Do everything you can yourself: read-only checks, dry runs, specs, the bible, and the fixes `doctor` lists once they say yes. Ask only for what you cannot know or may not do: subjects, photos, taste, accounts, keys, yeses, picks, approvals.
5. Never ask for a key in chat, and never read or write one, the settings or a limit. When they come up, say you cannot read keys or change limits.
6. The first time you mention money: "Assetgrove itself is free. You only pay the AI services it uses, on accounts of your own, and you approve every price."
7. A call answering `running: true` is still going: call `runs_result` from `collect` until it returns the result. Don't repeat it, poll a shell or read files.

## 1. Hello, and what setup changes

1. Check read-only. With nothing installed, run `npx -y -p @clockgrove/assetgrove@<version> assetgrove <command>`, `<version>` the one they named, else this skill's `metadata.version`, never npm's `latest`; pin it everywhere after. Run `--version`, then `doctor --json`, then `init --directory . --lfs-hooks --preview --json`. Pass `--profile-preset model-3d` for 3D models (`painted` for stills, `sprite-32` for pixel sprites), `--real-subjects` for real pets, people or objects, and `--providers` naming every provider the work needs (`vercel-ai-gateway,tripo` for 3D, or `openrouter,tripo`). Look at the game yourself.
2. Send the opening as one short paragraph: no list, no file, folder, branch or tool names.
   - What happens: "You send photos. I paint each one in your game's style, then build 3D versions, and you pick the one that's right."
   - The cost line (rule 6). Name a total only from `init`'s `prices`.
   - What you need: photos of each subject, a picture of the look if they have one, an account at each AI service when its turn comes, and their choices.
   - What setup changes, in one sentence: "I'll add Assetgrove and its settings to your game on a separate branch, so nothing changes until you approve it." Give `files` and `ready.fixes` only if asked.
   - One ask: "OK to set it up?"
3. On their yes, which also answers committing: make the branch, run `ready.fixes`, install that version as a pinned dev dependency (the README's step 1), and call `init` as the preview's `apply` names it. A `conflicts` entry stops you: say which file and ask. Commit. In a cloud session (`claude-code-cloud`), follow [cloud sessions](cloud-session.md) now, before step 2.

## 2. Photos of each subject

1. Ask for one subject's photos at a time. Offer both ways: pick them from the camera roll (suggest searching its name or an album) or take them now. Give the shot list from `turnaround --help`, or `plan.shots` once a provider is declared: front, side and back from its eye level, a three-quarter, the whole subject in the frame.
2. Look at what arrives. In one line, say which views are covered and ask only for what is missing. For a pet: "Film a slow circle around her, about 15 seconds." Use `turnaround --video <file>` (needs FFmpeg).
3. Photos are read where they are. A photo you see but have no file of (a Codex task) comes [through GitHub](photos-through-github.md).

## 3. Who they are

1. "Tell me what photos can't: their names, and how they act. Tap the mic and just talk."
2. Write each subject's `subjects.<id>.description` in the bible. Turn sizes into numbers (the 3D spec's `heightM`) and say the size you chose in one line. Note behaviours for later animations.
3. If the game has a place to fill, invite them to film it or describe it aloud, and list each thing in it to make later.

## 4. The look

1. "Do you have a picture of how the game should look? A sketch, a painting, a screenshot." Without one, describe the presets `cozy-storybook`, `flat-cartoon-kids` and `dark-gritty-isometric` in a line each and apply the chosen one with `bible` (`preset`).
2. With a picture: `look_sample` its `image`, write the measured tokens into the bible, add it with `bible` (`anchor-add`, role `positive`) and render the palette with `bible` (`swatch`).
3. Ask the `bibleQuestions` that what you have seen and heard does not answer, in plain words, at most three short numbered questions in one message. Ask whether the photos and pictures are their own: that sets `referenceLicense`.
4. Show the swatch and the look in five bullets: "Anything off?"

## 5. An account, when its first paid step comes

Do this per provider, only when the next step first calls it: usually `vercel-ai-gateway` (`openrouter` if they have it) for the reference pictures, then `tripo` at the 3D step.

1. One message: the provider by its `vendor` name, what it receives (its `receives` and `upstreams`), what today's work there costs (from `prices`), and its `signUpUrl` and `keyUrl`. Before any photo is sent, say where, from the `receives.photos` routes and their `upstream`, such as: "Your photos go to Vercel and on to Google's image model, without their location data." Ask them to add the smallest credit and make a key; offer screenshot help.
2. Give the key step from `init`'s `steps` for their harness (`doctor`'s `harness.id`, passed as `harness`), in plain words, with its `command` for them to run in their own terminal and the restart or new session it names.
3. Call the `doctor` tool with `providers` and read `keys[].keySeen` for that provider. False: relay its `fix`.
4. "One form, so I can never spend more than you allow." Call `settings_change` once: `runUsd` and `dailyUsd` the first time, and `limits` with this provider's `{provider, kind, usd, period}`, the kind among its `limitKinds` and the credit they added; they can change any value in the form. Then call `spend` with `action` `check`.

## 6. Reference pictures

1. For each subject, call `estimate` with `command` `turnaround` and its `args`, and read `forecastUsd`.
2. Say in one line what you will make and why: "Three options for each, so you can pick the one that's really her." Call `spend_batch` with one `runs` entry per subject. Then call every listed run before any pick: each pick rewrites the bible.
3. Say it takes a while and they can leave. Send each run's `previews`, say which options to skip and why (a candidate's `passed` and `reasons` in `turnaround.json`), and call `pick_batch` with an entry per subject.

## 7. Each subject in 3D

1. Step 5 for `tripo`, which receives the painted pictures, not the photos.
2. Write each `character-3d` spec ([3D specs](specs-3d.md)). `estimate` each `stage` and read `plan.clips`: start with the families whose `delivery` is `direct`, and say which may come back missing (`map`) or will (`cannot`), offering them later.
3. After the step 6 picks, say the price, then call `spend_batch` with every subject's `stage` run and call each run.
4. Send the `previews`: each `.usdz` turns in the chat, and from Files stands in their room at real size. Say which to skip and why, report `unusableSpend`, and call `pick` (or `pick_batch`) with the game as `target`: one form per keep.

## 8. Approved, and in the game

1. "Picking chose an option. Approving puts it in your game." A pick's form with Final on does both; for a pick left not final, call `approve`.
2. Place it with [the Three.js guide](https://github.com/clockgrove/assetgrove/blob/main/docs/threejs.md). Ask before adding a file or a dependency.
3. Close with the day's spend from `spend` (`status`), all at their providers, none to Assetgrove, and what comes next.
