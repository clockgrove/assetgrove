# Style hold, #918 first attempt (reference order and closing line only)

Ask: a game asset of the asked subject drawn in the game's look (a chunky linocut print look: thick dark carved outlines, flat fills in rust orange, deep teal and cream, visible carving marks, no gradients), matching the game's approved art

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                                    | candidates | passes    | output-settings | style | reported quality | forced-pick h2h w/l/t | margin h2h w/l/t | ties within margin / orders disagree | total cost | cost per pass | mean s per call |
| ------- | --------------------------------------------------------------------- | ---------- | --------- | --------------- | ----- | ---------------- | --------------------- | ---------------- | ------------------------------------ | ---------- | ------------- | --------------- |
| nb3-918 | google/gemini-nano-banana-3 1:1, 1K, 8 style anchors, labelled layout | 20         | 20 (100%) | 0               | 20    | not recorded ×20 | 1/36/3                | 0/31/9           | 9 / 0                                | $1.208     | $0.060        | 28.7            |

Margin (#987):

The judge places each pair on a 7-level scale in each order, from much closer (3 steps) through clearly (2) and slightly (1) to about the same (0). Pairs of two candidates of the same arm and settings measure the noise: the margin is the smallest step they reach in at most 5% of comparisons (one per order).

48 same-arm pairs of two candidates, 96 comparisons:

| step | same-arm comparisons reaching it | same-arm pairs with both orders reaching it |
| ---- | -------------------------------- | ------------------------------------------- |
| 1    | 0.0%                             | 0.0%                                        |
| 2    | 0.0%                             | 0.0%                                        |
| 3    | 0.0%                             | 0.0%                                        |

Margin: 1 step.

A pair is a win only when both orders favour the same arm by at least the margin; otherwise a tie, within the margin or with the orders disagreeing (one order favours each arm and one reaches the margin).

Checks:

- output-settings: #915's comparison of the asked output settings with what the provider reported and what came back (size or ratio and tier, quality, background, format); a candidate whose output does not match what was asked fails
- style: the set audit's style score (`stylePrompt`, image 1 against the four held-out anchors, two drawn by each model) on the `vision` route as shipped (google/gemini-3-flash), passing at 0.7 or more (#867's bar)
- reported quality: the quality the provider reported it made each candidate at (#915); `none`: the provider reports no quality (Gemini models); `not recorded`: no output record
- forced-pick h2h: each order a forced pick, a win when both orders agree (the committed head-to-head); margin h2h: the graded head-to-head under the margin (#987)

Candidates:

| subject    | arm     | reported quality | asked | returned | result |
| ---------- | ------- | ---------------- | ----- | -------- | ------ |
| gardener#1 | nb3-918 | not recorded     | -     | -        | pass   |
| gardener#2 | nb3-918 | not recorded     | -     | -        | pass   |
| gardener#3 | nb3-918 | not recorded     | -     | -        | pass   |
| gardener#4 | nb3-918 | not recorded     | -     | -        | pass   |
| gardener#5 | nb3-918 | not recorded     | -     | -        | pass   |
| owl#1      | nb3-918 | not recorded     | -     | -        | pass   |
| owl#2      | nb3-918 | not recorded     | -     | -        | pass   |
| owl#3      | nb3-918 | not recorded     | -     | -        | pass   |
| owl#4      | nb3-918 | not recorded     | -     | -        | pass   |
| owl#5      | nb3-918 | not recorded     | -     | -        | pass   |
| lantern#1  | nb3-918 | not recorded     | -     | -        | pass   |
| lantern#2  | nb3-918 | not recorded     | -     | -        | pass   |
| lantern#3  | nb3-918 | not recorded     | -     | -        | pass   |
| lantern#4  | nb3-918 | not recorded     | -     | -        | pass   |
| lantern#5  | nb3-918 | not recorded     | -     | -        | pass   |
| bucket#1   | nb3-918 | not recorded     | -     | -        | pass   |
| bucket#2   | nb3-918 | not recorded     | -     | -        | pass   |
| bucket#3   | nb3-918 | not recorded     | -     | -        | pass   |
| bucket#4   | nb3-918 | not recorded     | -     | -        | pass   |
| bucket#5   | nb3-918 | not recorded     | -     | -        | pass   |

Notes:

- #918's first after-run, kept as evidence: the call's own references first, style references nearest the subject, a closing style line. Superseded by `style-918/`, which also restates the palette beside the subject.
- #918's after-run of test 4 (`style/`): the same subjects, the same 8 style anchors and held-out anchors (`style/anchors/`), route (1:1, 1K) and style score. The request is the labelled `stillLayout` as #918 ships it: the call's own references first, the style references nearest the subject text, and a closing line that the rendering comes from the style references.
- Head-to-head: each Nano Banana 3 candidate against #873's committed candidate of the same subject and index from each default arm (`style/default-*`, `style/default-8-*`), with the same held-out anchor shown first.
- #987 re-judged the head-to-head on the graded scale. #873's low-quality default candidates it was first judged against were replaced in `style/` by #914's (`quality: "high"`), and their files are not kept, so the graded head-to-head and its margin are against #914's defaults; the forced-pick counts are #918's, as committed.
