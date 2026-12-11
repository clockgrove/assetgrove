# Nano Banana 3, best against best (#873)

Six live tests of `google/gemini-nano-banana-3`, each on the settings it is sold on, against each operation's default as shipped. The repository's checks score every candidate. A two-order head-to-head on a decision model judges every subject. No person judged a candidate during the run. The decision is recorded in [`docs/decisions.md`](../../docs/decisions.md#nano-banana-3-best-against-best-873-2026-12-10).

The first run was on 2026-12-10. An audit found tests 1 to 4 unsound. The walk prompt asked for no step order, and the judge was never told the direction. The poses check could not fail. Test 1's checkerboard hid the matte's holes. Test 4's anchors were all the default model's own output. So the same day, test 2, 3 and 4 were rerun from scratch and test 1 was re-checked and re-judged; their first results are replaced, not kept. Tests 5 (edit) and 6 (text) stand as first run.

## The bench

- `scripts/best-vs-best.ts`: the six tests, their arms and their checks. `node scripts/best-vs-best.ts <test> [generate|check|h2h|all]` makes, checks and judges only what is missing.
- `scripts/best-vs-best-lib.ts`: the bench's own settings, caps and ledger on the relay, per-call records, the judge and the head-to-head.
- `scripts/best-vs-best-report.ts`: each test's `table.md`, `summary.json`, `contact.png` and `spot-check.md`.

The judge for every decision check and head-to-head is `perplexity/pplx-decider-v1.2`. #870 re-judged #867's walk sheets on two newer decision models and no verdict moved, which supports keeping today's judge.

**Head-to-head.** The judge sees both arms' candidates for one subject and picks the better game asset for that subject's own ask (recorded with each result). It is asked twice, once in each image order. A win counts only when both orders agree; otherwise the subject is a tie. A small candidate is scaled up by a whole factor, nearest pixel, and a transparent one is laid over a backdrop, since a model reads only an image's colour channels.

- Test 1 shows each arm's 1:1 cut-out (`*.cutout.png`) over flat magenta, so holes and halos show.
- Test 2 shows each arm's staged strip (`*.strip.png`, frames in order) over magenta, and the ask names the character and the direction.
- Test 3 shows the character's approved turnaround first.
- Test 4 shows one held-out anchor first, and Nano Banana 3 has one head-to-head against each default arm.
- Tests 5 and 6 show a light checkerboard where anything is transparent.

## Each test's directory

- The candidates. `results.json` holds each call's model, settings, cost, time and request id, and each check's verdict and detail.
- `table.md` and `summary.json`: per arm, the candidates, the passes, each check's passes, the head-to-head wins, losses and ties, the cost per pass and the mean time per call.
- `contact.png`: one row per subject. Each candidate sits over a checkerboard, labelled with its model, its verdict (the failing checks are named) and its head-to-head result.
- `spot-check.md`: at most 10 subjects, chosen where the checks and the head-to-head disagree, then where the head-to-head tied, each with its reason.

| Test                        | Directory            | Subjects                                                      |
| --------------------------- | -------------------- | ------------------------------------------------------------- |
| 1 transparent sprite        | [`sprite/`](sprite/) | #867's 20 pixel-grid props and characters                     |
| 2 walk strip                | [`walk/`](walk/)     | 2 characters × 4 directions × 3 repeats                       |
| 3 same character, new poses | [`poses/`](poses/)   | 12 poses and expressions of the lamplighter's lock            |
| 4 style hold                | [`style/`](style/)   | #867's style-references subjects, anchors from both models    |
| 5 targeted edit             | [`edit/`](edit/)     | 20 edits of test 1's default stills, each changing one detail |
| 6 text in the image         | [`text/`](text/)     | 10 signs with exact wording, 2 candidates per sign per model  |

**Probe (test 1).** The gateway refuses a transparent background on `openai/gpt-image-2`: HTTP 400, "Transparent background is not supported for this model". So the default model's own transparency is not an arm. Nano Banana 3 honours `background: "transparent"`. Both calls are in `sprite/results.json` under `extraCalls`.

## State of the rerun

The rerun stopped on 2026-12-10, when the gateway refused every call for lack of credit (HTTP 402). Done so far:

- Test 1 is re-checked and re-judged (see [`sprite/table.md`](sprite/table.md)). Nano Banana 3 passes 20/20. The default passes 17/20, and its 3 failures are matte faults: the drawn decision passed and the cut-out failed. The head-to-head over magenta is 7 wins, 8 losses and 5 ties for Nano Banana 3.
- Test 2 has 23 of its 48 candidates, not yet checked or judged.
- Tests 3 and 4 have not started.

Each step resumes from the committed results once the key has credit: `node scripts/best-vs-best.ts <test> all` for `walk`, `poses` and `style`, then `node scripts/best-vs-best-report.ts`. The results table and #864's recommendation follow then.
