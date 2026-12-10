# Nano Banana 3, best against best (#873)

Six live tests of `google/gemini-nano-banana-3`, each on the settings it is sold on, against each operation's default as shipped. The repository's checks score every candidate. A two-order head-to-head on a decision model judges every subject. No person judged a candidate during the run. The decision is recorded in [`docs/decisions.md`](../../docs/decisions.md#nano-banana-3-best-against-best-873-2026-12-10).

The run began on 2026-12-10. It stopped part-way through test 2 when the gateway key ran out of credit (HTTP 402). It resumed the same day once the key had credit again, and every step picked up from the committed results.

## The bench

- `scripts/best-vs-best.ts`: the six tests, their arms and their checks. `node scripts/best-vs-best.ts <test> [generate|check|h2h|all]` makes, checks and judges only what is missing.
- `scripts/best-vs-best-lib.ts`: the bench's own settings, caps and ledger on the relay, per-call records, the judge and the head-to-head.
- `scripts/best-vs-best-report.ts`: each test's `table.md`, `summary.json`, `contact.png` and `spot-check.md`.

The judge for every decision check and head-to-head is `perplexity/pplx-decider-v1.2`. #870 re-judged #867's walk sheets on two newer decision models and no verdict moved, which supports keeping today's judge.

**Head-to-head.** The judge sees both arms' candidates for one subject and picks the better game asset for the test's ask. It is asked twice, once in each image order. A win counts only when both orders agree; otherwise the subject is a tie. A small candidate is scaled up by a whole factor, nearest pixel, and a transparent one is laid over a checkerboard. A model may read only an image's colour channels, so without the checkerboard it would see whatever a transparent pixel hides. Test 1 shows each arm's 1:1 cut-out (`*.cutout.png`), and test 2 shows each arm's staged strip (`*.strip.png`). Where an arm meets two others (test 4), it has one head-to-head against each.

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
| 4 style hold                | [`style/`](style/)   | #867's style-references subjects and seed art                 |
| 5 targeted edit             | [`edit/`](edit/)     | 20 edits of test 1's default stills, each changing one detail |
| 6 text in the image         | [`text/`](text/)     | 10 signs with exact wording, 2 candidates per sign per model  |

**Probe (test 1).** The gateway refuses a transparent background on `openai/gpt-image-2`: HTTP 400, "Transparent background is not supported for this model". So the default model's own transparency is not an arm. Nano Banana 3 honours `background: "transparent"`.

The results and #864's recommendation per operation are in the decision entry.
