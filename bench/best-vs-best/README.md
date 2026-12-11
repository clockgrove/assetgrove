# Nano Banana 3, best against best (#873)

Six live tests of `google/gemini-nano-banana-3`, each on the settings it is sold on, against each operation's default as shipped. The repository's checks score every candidate. A two-order head-to-head on a decision model judges every subject. No person judged a candidate during the run. The decision is recorded in [`docs/decisions.md`](../../docs/decisions.md#nano-banana-3-best-against-best-873-2026-12-10).

The first run was on 2026-12-10. An audit found tests 1 to 4 unsound. The walk prompt asked for no step order, and the judge was never told the direction. The poses check could not fail. Test 1's checkerboard hid the matte's holes. Test 4's anchors were all the default model's own output. So the same day, tests 2, 3 and 4 were rerun from scratch and test 1 was re-checked and re-judged; their first results are replaced, not kept. Tests 5 (edit) and 6 (text) stand as first run, apart from their head-to-heads, re-judged with each subject's own ask.

## The bench

- `scripts/best-vs-best.ts`: the six tests, their arms and their checks. `node scripts/best-vs-best.ts <test> [generate|check|h2h|all]` makes, checks and judges only what is missing.
- `scripts/best-vs-best-lib.ts`: the bench's own settings, caps and ledger on the relay, per-call records, the judge and the head-to-head.
- `scripts/best-vs-best-report.ts`: each test's `table.md`, `summary.json`, `contact.png` and `spot-check.md`.

The judge for every decision check and head-to-head is `perplexity/pplx-decider-v1.2`. #870 re-judged #867's walk sheets on two newer decision models and no verdict moved, which supports keeping today's judge.

**Head-to-head.** The judge sees both arms' candidates for one subject and picks the better game asset for that subject's own ask (recorded with each result). It is asked twice, once in each image order. A win counts only when both orders agree; otherwise the subject is a tie. A small candidate is scaled up by a whole factor, nearest pixel, and a transparent one is laid over a backdrop, since a model reads only an image's colour channels.

- Test 1 shows each arm's delivered 96 px frame (`<arm>-<subject>.png`, one art pixel per frame pixel), both scaled up by the same whole factor and laid over flat magenta, so holes and halos show. The model's own last image before stage is beside it (`*.made.png`), and the shared pixel-art style references are in `sprite/anchors/`.
- Test 2 shows each arm's staged strip (`*.strip.png`, frames in order) over magenta, and the ask names the character and the direction.
- Test 3 shows the character's approved turnaround first.
- Test 4 shows one held-out anchor first, balanced so each model's anchors are shown in half the pairs, and Nano Banana 3 has one head-to-head against each default arm.
- Test 5 shows the source sprite first.
- Tests 5 and 6 show a light checkerboard where anything is transparent.

## Each test's directory

- The candidates. `results.json` holds each call's model, settings, cost, time and request id, and each check's verdict and detail.
- `table.md` and `summary.json`: per arm, the candidates, the passes, each check's passes, the head-to-head wins, losses and ties, the cost per pass and the mean time per call.
- `contact.png`: one row per subject. Each candidate sits over a checkerboard, labelled with its model, its verdict (the failing checks are named) and its head-to-head result.
- `spot-check.md`: at most 10 subjects, chosen where the checks and the head-to-head disagree, then where the head-to-head tied, each with its reason.

| Test                        | Directory            | Subjects                                                                                 |
| --------------------------- | -------------------- | ---------------------------------------------------------------------------------------- |
| 1 transparent sprite        | [`sprite/`](sprite/) | #867's 20 pixel-grid props and characters; delivered frames, `*.made.png` and `anchors/` |
| 2 walk strip                | [`walk/`](walk/)     | 2 characters × 4 directions × 3 repeats                                                  |
| 3 same character, new poses | [`poses/`](poses/)   | 12 poses and expressions of the lamplighter's lock                                       |
| 4 style hold                | [`style/`](style/)   | #867's style-references subjects, anchors from both models                               |
| 5 targeted edit             | [`edit/`](edit/)     | 20 edits of test 1's default stills, each changing one detail                            |
| 6 text in the image         | [`text/`](text/)     | 10 signs with exact wording, 2 candidates per sign per model                             |

**Probe (test 1).** The gateway refuses a transparent background on `openai/gpt-image-2`: HTTP 400, "Transparent background is not supported for this model". So the default model's own transparency is not an arm. Nano Banana 3 honours `background: "transparent"`. Both calls are in `sprite/results.json` under `extraCalls`, beside #914's four style anchors' calls (`anchors/`, each with its `*.made.png`).

## Results

**#914's rerun, part 1 (2026-12-11).** #914 reruns tests 1, 2, 3, 4 and 6 with `gpt-image-2` at `quality: "high"` (#915). Every candidate also gets #915's `output-settings` check, which fails a candidate whose output does not match what was asked. Every decision check and head-to-head reads each candidate's metadata as text: the asked and returned settings, and for pixel art the asked and measured art size. Tests 1, 3 and 6 are rerun; their rows below are #914's. Test 1 is regenerated on both arms. In tests 3 and 6, Nano Banana 3's candidates are kept, because their inputs are unchanged, and checked and judged again. Tests 2 and 4 are still #873's until #914's second part. Test 5 stands, and its sources moved to [`edit/sources/`](edit/sources/).

Per test and arm: passes (every check passed), head-to-head wins/losses/ties, cost per passing candidate, mean seconds per call. Each test's `table.md` names its checks and bars and counts each check's passes.

| Test (operation)   | Nano Banana 3                            | Default                                                                            | Checks                                                                                                     |
| ------------------ | ---------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1 sprite (`still`) | 18/20, 15/3/2, $0.096, 70.1 s            | `openai/gpt-image-2` high 18/20, 3/15/2, $0.303, 155.3 s                           | output settings, art size, pixel grid, edge halo, drawn, cut-out ([table](sprite/table.md))                |
| 2 walk (`sheet`)   | 12/24, 22/1/1, $0.179, 64.3 s            | `openai/gpt-image-2` 4/24, 1/22/1, $0.228, 37.8 s                                  | frames, animation QA, edge halo, cut-out, facing, leg motion ≥ 0.25, passing pose ([table](walk/table.md)) |
| 3 poses (`still`)  | 11/12, 8/3/1, $0.070, 63.3 s             | `openai/gpt-image-2` high 11/12, 3/8/1, $0.260, 98.3 s                             | output settings, identity, pose ([table](poses/table.md))                                                  |
| 4 style (`still`)  | 8 anchors: 20/20, 1/36/3, $0.062, 49.2 s | 4 anchors: 20/20, 18/1/1, $0.068, 42.8 s; 8 anchors: 20/20, 18/0/2, $0.099, 40.9 s | style score ≥ 0.7 ([table](style/table.md))                                                                |
| 5 edit (`edit`)    | 15/20, 20/0/0, $0.055, 25.4 s            | `bfl/flux-kontext-pro` 0/20, 0/20/0, no pass, 6.1 s                                | change made, identity, pixels changed outside ≤ 5% ([table](edit/table.md))                                |
| 6 text (`still`)   | 20/20, 7/5/8, $0.059, 20.4 s             | `openai/gpt-image-2` high 20/20, 5/7/8, $0.211, 99.1 s                             | output settings, reads the exact words ([table](text/table.md))                                            |

What the counts say:

- **1.** Both arms go through the shipped `still` generator with #913's pixel-art sizing (48 px art in a 96 px frame). Both get the same four pixel-art style anchors, two drawn by each model (`sprite/anchors/`). The art size is a check in the pass. Every candidate's output matched what was asked. The default reported `high` every time. Each arm passes 18/20. Nano Banana 3 fails 2, both drawing faults: the small green shrub (96×96 px) and the brass key (91×96 px) came back with no square art-pixel grid, which fails the art size, the pixel grid and the drawn check. The default fails 2: the campfire came back as 736×884 px art with no art-pixel grid, which fails the art size, the pixel grid and the drawn check; and the blue potion bottle is a matte fault. The judge, shown both at the same art resolution, prefers Nano Banana 3 in 15 of 20 subjects. A frame Nano Banana 3 made transparent has no matte background, so its edge halo is measured by its soft edge; all 20 pass. In review, 13 test 1 candidates (12 of Nano Banana 3, the default's round clay pot) were found to be files of a different generation than their records, and were regenerated; each candidate now records its files' sha256 and the check step refuses a file that does not match.
- **2.** Nano Banana 3 draws a walk in half its strips; the default rarely does. The default fails mostly as not a walk: of its 23 sheets that sliced into 6 frames, 16 never reach a passing pose and 6 barely move their legs. Nano Banana 3's 12 failures are animation QA's silhouette check (5), facing the wrong way (4), and not a walk (2 never reach a passing pose, 2 barely move their legs; some strips fail more than one). The judge prefers Nano Banana 3's strips in 22 of 24 subjects. Animation QA was re-checked on 2026-12-11 with #912's footprint-drift check, which measures both feet (the bottom 15% of the figure) instead of the lowest foot: no strip fails footprint drift now, and animation QA passes went from 11/24 to 19/24 for Nano Banana 3 and from 20/23 to 22/23 for the default. Before it, overall passes were 4/24 and 3/24. The strips and the paid decisions are unchanged.
- **3.** With the default at `high`, each model missed one pose: Nano Banana 3 pose 7 and the default pose 4. Every output matched what was asked. The judge prefers Nano Banana 3 more clearly than in #873 at `low`: 8 wins, 3 losses and 1 tie, against 6, 4 and 2.
- **4.** Every candidate passes the style score at 0.7, so the check does not separate the arms. The head-to-head prefers the default with either anchor count. With anchors half from each model, neither model is favoured by its own anchors.
- **5.** The candidates and checks stand as first run. The head-to-head was re-judged with each subject's own ask, the edit's asked change, with the source sprite shown first. Before that it got only the test's general ask, which left 14 of 20 edits tied. Re-judged, Nano Banana 3 wins all 20 edits.
- **6.** At `high`, the default reads the exact words in all 20 signs, as Nano Banana 3 does. The head-to-head, given each sign's exact words and each candidate's metadata, is close: Nano Banana 3 wins 7, loses 5 and ties 8, where #873 at `low` had it 5, 7 and 8.

## #864's recommendation

#864's rule: switch only where Nano Banana 3 passes at least as often; cost breaks a tie. From the automated scores alone, as a recommendation:

- **`still`, transparent sprites (1):** a tie at 18/20, so cost decides: switch, at $0.096 against $0.303 per pass.
- **`sheet`, walk (2):** switch. 12/24 against 4/24, and cheaper per pass ($0.179 against $0.228).
- **`still`, new poses (3):** a tie at 11/12, so cost decides: switch, at $0.070 against $0.260 per pass.
- **`still`, style hold (4):** a tie at 20/20, so cost decides, and Nano Banana 3 is cheaper per pass ($0.062 against $0.068). The head-to-head disagrees (1 win, 36 losses).
- **`edit` (5):** switch. 15/20 against 0/20.
- **`still`, text (6):** a tie at 20/20, so cost decides: switch, at $0.059 against $0.211 per pass.

Per operation, `sheet` and `edit` favour Nano Banana 3, and `still` favours Nano Banana 3 in tests 1, 3, 4 and 6. Tests 2 and 4 are #873's until #914's second part reruns them. Moving a default stays the maintainer's call.

## Spot-check lists

At most 10 subjects per test, where the checks and the head-to-head disagree or the head-to-head tied: [sprite](sprite/spot-check.md), [walk](walk/spot-check.md), [poses](poses/spot-check.md), [style](style/spot-check.md), [edit](edit/spot-check.md), [text](text/spot-check.md).
