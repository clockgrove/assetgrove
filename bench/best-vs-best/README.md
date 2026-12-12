# Nano Banana 3, best against best (#873)

Six live tests of `google/gemini-nano-banana-3`, each on the settings it is sold on, against each operation's default as shipped. The repository's checks score every candidate. A two-order head-to-head on a decision model judges every subject. No person judged a candidate during the run. The decision is recorded in [`docs/decisions.md`](../../docs/decisions.md#nano-banana-3-best-against-best-873-2026-12-10).

The first run was on 2026-12-10. An audit found tests 1 to 4 unsound. The walk prompt asked for no step order, and the judge was never told the direction. The poses check could not fail. Test 1's checkerboard hid the matte's holes. Test 4's anchors were all the default model's own output. So the same day, tests 2, 3 and 4 were rerun from scratch and test 1 was re-checked and re-judged; their first results are replaced, not kept. Tests 5 (edit) and 6 (text) stand as first run, apart from their head-to-heads, re-judged with each subject's own ask.

## The bench

- `scripts/best-vs-best.ts`: the six tests, their arms and their checks. `node scripts/best-vs-best.ts <test> [generate|check|h2h|all]` makes, checks and judges only what is missing. #987's `margin` and `graded` steps re-judge committed candidates and make no image.
- `scripts/best-vs-best-lib.ts`: the bench's own settings, caps and ledger on the relay, per-call records, the judge and the head-to-head, forced pick and graded.
- `scripts/best-vs-best-margin.ts`: #987's graded scale, the margin and the win/tie rule.
- `scripts/best-vs-best-report.ts`: each test's `table.md`, `summary.json`, `contact.png` and `spot-check.md`.

The judge for every decision check and head-to-head is `perplexity/pplx-decider-v1.2`. #870 re-judged #867's walk sheets on two newer decision models and no verdict moved, which supports keeping today's judge.

**Head-to-head.** The judge sees both arms' candidates for one subject and picks the better game asset for that subject's own ask (recorded with each result). It is asked twice, once in each image order. A win counts only when both orders agree; otherwise the subject is a tie. This forced pick is the committed `headToHead` of each test. #987 adds the graded head-to-head and its margin, below. A small candidate is scaled up by a whole factor, nearest pixel, and a transparent one is laid over a backdrop, since a model reads only an image's colour channels.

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

**#914's rerun (2026-12-11).** #914 reruns tests 1, 2, 3, 4 and 6 with `gpt-image-2` at `quality: "high"` (#915). Every candidate also gets #915's `output-settings` check, which fails a candidate whose output does not match what was asked. Every decision check and head-to-head reads each candidate's metadata as text: the asked and returned settings, and for pixel art the asked and measured art size. Tests 1, 2, 3, 4 and 6 are rerun; their rows below are #914's. Test 1 is regenerated on both arms. In tests 2, 3, 4 and 6, Nano Banana 3's candidates (and test 4's anchors) are kept, because their inputs are unchanged, and checked and judged again. Test 5 stands, and its sources moved to [`edit/sources/`](edit/sources/).

Per test and arm: passes (every check passed), head-to-head wins/losses/ties, cost per passing candidate, mean seconds per call. Each test's `table.md` names its checks and bars and counts each check's passes.

| Test (operation)   | Nano Banana 3                            | Default                                                                                                       | Checks                                                                                                                      |
| ------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 1 sprite (`still`) | 18/20, 15/3/2, $0.096, 70.1 s            | `openai/gpt-image-2` high 18/20, 3/15/2, $0.303, 155.3 s                                                      | output settings, art size, pixel grid, edge halo, drawn, cut-out ([table](sprite/table.md))                                 |
| 2 walk (`sheet`)   | 5/24, 24/0/0, $0.429, 64.3 s             | `openai/gpt-image-2` high 4/24, 0/24/0, $1.100, 71.0 s                                                        | output settings, frames, animation QA, edge halo, cut-out, facing, leg motion ≥ 0.25, passing pose ([table](walk/table.md)) |
| 3 poses (`still`)  | 11/12, 8/3/1, $0.070, 63.3 s             | `openai/gpt-image-2` high 11/12, 3/8/1, $0.260, 98.3 s                                                        | output settings, identity, pose ([table](poses/table.md))                                                                   |
| 4 style (`still`)  | 8 anchors: 20/20, 8/26/6, $0.062, 49.2 s | `openai/gpt-image-2` high, 4 anchors: 20/20, 13/4/3, $0.269, 96.8 s; 8 anchors: 20/20, 13/4/3, $0.302, 96.5 s | output settings, style score ≥ 0.7 ([table](style/table.md))                                                                |
| 5 edit (`edit`)    | 15/20, 20/0/0, $0.055, 25.4 s            | `bfl/flux-kontext-pro` 0/20, 0/20/0, no pass, 6.1 s                                                           | change made, identity, pixels changed outside ≤ 5% ([table](edit/table.md))                                                 |
| 6 text (`still`)   | 20/20, 7/5/8, $0.059, 20.4 s             | `openai/gpt-image-2` high 20/20, 5/7/8, $0.211, 99.1 s                                                        | output settings, reads the exact words ([table](text/table.md))                                                             |

What the counts say:

- **1.** Both arms go through the shipped `still` generator with #913's pixel-art sizing (48 px art in a 96 px frame). Both get the same four pixel-art style anchors, two drawn by each model (`sprite/anchors/`). The art size is a check in the pass. Every candidate's output matched what was asked. The default reported `high` every time. Each arm passes 18/20. Nano Banana 3 fails 2, both drawing faults: the small green shrub (96×96 px) and the brass key (91×96 px) came back with no square art-pixel grid, which fails the art size, the pixel grid and the drawn check. The default fails 2: the campfire came back as 736×884 px art with no art-pixel grid, which fails the art size, the pixel grid and the drawn check; and the blue potion bottle is a matte fault. The judge, shown both at the same art resolution, prefers Nano Banana 3 in 15 of 20 subjects. A frame Nano Banana 3 made transparent has no matte background, so its edge halo is measured by its soft edge; all 20 pass. In review, 13 test 1 candidates (12 of Nano Banana 3, the default's round clay pot) were found to be files of a different generation than their records, and were regenerated; each candidate now records its files' sha256 and the check step refuses a file that does not match.
- **2.** With the default at `high`, Nano Banana 3 passes 5 of 24 strips and the default 4. Every output matched what was asked. Both fail mostly as not a walk: the passing-pose decision fails 14 of Nano Banana 3's strips and 17 of the default's, and leg motion 2 and 3. Nano Banana 3 also fails animation QA (5) and facing (5); the default fails to slice into 6 frames twice, animation QA once and facing once. Nano Banana 3's strips are #873's, but its passes fell from 12 to 5: given each strip's metadata as text, the judge's passing-pose probability fell on all 24 of its unchanged strips, and 12 crossed below 0.5 (none rose above it). No metadata marked any strip off spec. The judge prefers Nano Banana 3's strip in all 24 subjects, where #873 had 22 wins, 1 loss and 1 tie. At `high` the default costs $0.18 a sheet, against $0.04 at `low`, so $1.100 per pass. Animation QA uses #912's footprint-drift check, which measures both feet.
- **3.** With the default at `high`, each model missed one pose: Nano Banana 3 pose 7 and the default pose 4. Every output matched what was asked. The judge prefers Nano Banana 3 more clearly than in #873 at `low`: 8 wins, 3 losses and 1 tie, against 6, 4 and 2.
- **4.** Every candidate passes the style score at 0.7 (means 0.987 for Nano Banana 3, 0.995 and 0.996 for the default), and every output matched what was asked, so the checks do not separate the arms. The head-to-head still prefers the default, with either anchor count, but less clearly than at `low`: 13 wins, 4 losses and 3 ties for each, where #873 had 18/1/1 and 18/0/2. With anchors half from each model, neither model is favoured by its own anchors.
- **5.** The candidates and checks stand as first run. The head-to-head was re-judged with each subject's own ask, the edit's asked change, with the source sprite shown first. Before that it got only the test's general ask, which left 14 of 20 edits tied. Re-judged, Nano Banana 3 wins all 20 edits.
- **6.** At `high`, the default reads the exact words in all 20 signs, as Nano Banana 3 does. The head-to-head, given each sign's exact words and each candidate's metadata, is close: Nano Banana 3 wins 7, loses 5 and ties 8, where #873 at `low` had it 5, 7 and 8.

## A win needs a clear margin (#987, 2026-12-11)

A forced pick turns a slight, consistent preference into a win. So #987 re-judges every committed head-to-head on a graded scale, judge calls only. No image was regenerated, and no candidate, context image or absolute check changed.

- **Graded.** With the same prompt, images, order, backdrop and metadata as the forced pick, the judge places each pair on 7 levels: the first shown is much, clearly or slightly closer to the ask; about the same; or the second is slightly, clearly or much closer. Its answer is the expected level (fractional). An order's preference is how many steps it lies from "about the same", toward one arm. Each order's level, its probabilities and its preference are kept with the pair (`graded` in `results.json`).
- **Margin, measured.** For each test, the same judge compares pairs of two candidates of the same arm and settings (`sameArm` in `results.json`): each candidate with the next of its subject, given that subject's ask and context. Any preference there is noise. The margin is the smallest whole step that same-arm comparisons (one per order) reach in at most 5%. Tests 1, 3 and 5 have one candidate per subject and arm and no image may be made, so they have no such pair: their margin is **unmeasured**. Each candidate there was judged against itself (recorded in `sameArm`), but identical images show only the judge's repeat noise, so those pairs are not measured. Their counts under the margin use a **borrowed** margin: the same judge's pairs of two candidates pooled over the six tests that have them (228 pairs, 456 comparisons: 0.4% reach one step, none two), which gives one step. The maintainer may decide otherwise for these three tests.
- **Win or tie.** A pair is a win only when both orders favour the same arm by at least the margin. Otherwise it is a tie, with its reason. "Orders disagree" means one order favours each arm and one reaches the margin. "Within the margin" covers every other tie.
- **Paid like any call.** Every judge call reserves against the bench cap and the ledger through the bench's `Caller`. The whole re-judge cost $0.065 on the bench ledger: 1,144 graded calls and `walk-918`'s 48 forced-pick calls, all on `perplexity/pplx-decider-v1.2`.

Same-arm rates per step (share of comparisons reaching it; the share of pairs with both orders reaching it was 0% at every step in every test), the margin, and per test the Nano Banana 3 arm's wins/losses/ties, forced pick against under the margin:

| Test              | same-arm pairs | step 1 | step 2 | step 3 | margin | forced pick | under the margin | ties: within / disagree |
| ----------------- | -------------- | ------ | ------ | ------ | ------ | ----------- | ---------------- | ----------------------- |
| 1 `sprite`        | unmeasured ‡   | -      | -      | -      | 1 ‡    | 15/3/2      | 4/2/14           | 14 / 0                  |
| 2 `walk`          | 32             | 0.0%   | 0.0%   | 0.0%   | 1      | 24/0/0      | 1/0/23           | 23 / 0                  |
| 3 `poses`         | unmeasured ‡   | -      | -      | -      | 1 ‡    | 8/3/1       | 1/0/11           | 11 / 0                  |
| 4 `style`         | 48             | 1.0%   | 0.0%   | 0.0%   | 1      | 8/26/6      | 0/0/40           | 40 / 0                  |
| 5 `edit`          | unmeasured ‡   | -      | -      | -      | 1 ‡    | 20/0/0      | 10/0/10          | 10 / 0                  |
| 6 `text`          | 20             | 0.0%   | 0.0%   | 0.0%   | 1      | 7/5/8       | 0/0/20           | 20 / 0                  |
| `style-918`       | 48             | 0.0%   | 0.0%   | 0.0%   | 1      | 1/38/1 \*   | 0/29/11          | 11 / 0                  |
| `style-918-first` | 48             | 0.0%   | 0.0%   | 0.0%   | 1      | 1/36/3 \*   | 0/31/9           | 9 / 0                   |
| `walk-918`        | 32             | 1.6%   | 0.0%   | 0.0%   | 1      | 4/18/2 †    | 0/0/24           | 24 / 0                  |

\* #918's forced pick, as committed, was against #873's low-quality default candidates. #914 replaced them in `style/` and their files are not kept, so the graded head-to-head and margin of `style-918` and `style-918-first` are against #914's defaults (`quality: "high"`).
† `walk-918` had no head-to-head. #987 ran both the forced pick and the graded one, against `walk/`'s committed default strips.
‡ No pair of two candidates (one candidate per subject and arm): the margin is borrowed, pooled from the other six tests.

What it says:

- **The judge's slight preferences are not wins.** In every test with same-arm pairs of two candidates, they reach one step in at most 1.6% of comparisons, so the measured margin is one step ("slightly closer"); tests 1, 3 and 5 borrow it. Yet most forced-pick wins do not reach it in both orders. Walk goes from 24/0/0 to 1/0/23, style from 8/26/6 to 40 ties, and text from 7/5/8 to 20 ties.
- **Clear differences stay.** Under the borrowed margin, edit keeps 10 clear wins for Nano Banana 3 and no loss, and sprite 4 wins to 2 losses. Under the margin, `style-918`'s Nano Banana 3 candidates still lose 29 of 40 to #914's high-quality defaults. Test 4's own Nano Banana 3 candidates, made with #873's request, tie all 40.
- **No pair tied with the orders disagreeing.** Every tie is within the margin.

Each test's `table.md` and `summary.json` hold the same-arm rates, the margin (or, for tests 1, 3 and 5, "unmeasured" and the borrowed margin with its sources) and both counts per arm. The contact sheets and spot-check lists keep the forced pick.

## #864's recommendation

#864's rule: switch only where Nano Banana 3 passes at least as often; cost breaks a tie. From the automated scores alone, as a recommendation:

- **`still`, transparent sprites (1):** a tie at 18/20, so cost decides: switch, at $0.096 against $0.303 per pass.
- **`sheet`, walk (2):** switch. 5/24 against 4/24, cheaper per pass ($0.429 against $1.100), and the head-to-head prefers it in all 24 subjects. Both pass rarely; the margin is one strip.
- **`still`, new poses (3):** a tie at 11/12, so cost decides: switch, at $0.070 against $0.260 per pass.
- **`still`, style hold (4):** a tie at 20/20, so cost decides: switch, at $0.062 against $0.269 (4 anchors) and $0.302 (8 anchors) per pass. The forced pick disagrees (8 wins, 26 losses, 6 ties over both default arms). Under #987's margin all 40 pairs tie.
- **`edit` (5):** switch. 15/20 against 0/20.
- **`still`, text (6):** a tie at 20/20, so cost decides: switch, at $0.059 against $0.211 per pass.

Per operation, `sheet` and `edit` favour Nano Banana 3, and `still` favours Nano Banana 3 in tests 1, 3, 4 and 6, each a tie on passes that cost breaks. In `still`, the head-to-head prefers Nano Banana 3 in tests 1, 3 and 6 and the default in test 4. Moving a default stays the maintainer's call.

## Spot-check lists

At most 10 subjects per test, where the checks and the head-to-head disagree or the head-to-head tied: [sprite](sprite/spot-check.md), [walk](walk/spot-check.md), [poses](poses/spot-check.md), [style](style/spot-check.md), [edit](edit/spot-check.md), [text](text/spot-check.md).
