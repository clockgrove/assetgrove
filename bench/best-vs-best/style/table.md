# Style hold

Ask: a game asset of the asked subject drawn in the game's look (a chunky linocut print look: thick dark carved outlines, flat fills in rust orange, deep teal and cream, visible carving marks, no gradients), matching the game's approved art

Judge: perplexity/pplx-decider-v1.2

| arm       | model and settings                                                                   | candidates | passes    | output-settings | style | reported quality | forced-pick h2h w/l/t | margin h2h w/l/t | ties within margin / orders disagree | total cost | cost per pass | mean s per call |
| --------- | ------------------------------------------------------------------------------------ | ---------- | --------- | --------------- | ----- | ---------------- | --------------------- | ---------------- | ------------------------------------ | ---------- | ------------- | --------------- |
| nb3       | google/gemini-nano-banana-3 1:1, 1K, 8 style anchors, labelled layout                | 20         | 20 (100%) | 20              | 20    | none ×20         | 8/26/6                | 0/0/40           | 40 / 0                               | $1.231     | $0.062        | 49.2            |
| default   | openai/gpt-image-2 the `still` route as shipped: 1024x1024, its 4 style anchors      | 20         | 20 (100%) | 20              | 20    | high ×20         | 13/4/3                | 0/0/20           | 20 / 0                               | $5.384     | $0.269        | 96.8            |
| default-8 | openai/gpt-image-2 the `still` route with 8 style anchors (its route takes up to 16) | 20         | 20 (100%) | 20              | 20    | high ×20         | 13/4/3                | 0/0/20           | 20 / 0                               | $6.039     | $0.302        | 96.5            |

Margin (#987):

The judge places each pair on a 7-level scale in each order, from much closer (3 steps) through clearly (2) and slightly (1) to about the same (0). Pairs of two candidates of the same arm and settings measure the noise: the margin is the smallest step they reach in at most 5% of comparisons (one per order).

48 same-arm pairs of two candidates, 96 comparisons:

| step | same-arm comparisons reaching it | same-arm pairs with both orders reaching it |
| ---- | -------------------------------- | ------------------------------------------- |
| 1    | 1.0%                             | 0.0%                                        |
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

| subject    | arm       | reported quality | asked                                                             | returned                                            | result |
| ---------- | --------- | ---------------- | ----------------------------------------------------------------- | --------------------------------------------------- | ------ |
| gardener#1 | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| gardener#2 | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| gardener#3 | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| gardener#4 | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| gardener#5 | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| owl#1      | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| owl#2      | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| owl#3      | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| owl#4      | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| owl#5      | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| lantern#1  | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| lantern#2  | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| lantern#3  | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| lantern#4  | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| lantern#5  | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| bucket#1   | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| bucket#2   | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| bucket#3   | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| bucket#4   | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| bucket#5   | nb3       | none             | aspectRatio 1:1, imageSize 1K, outputFormat png                   | size 1024x1024, transparent false, outputFormat png | pass   |
| gardener#1 | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| gardener#1 | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| gardener#2 | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| gardener#2 | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| gardener#3 | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| gardener#3 | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| gardener#4 | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| gardener#4 | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| gardener#5 | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| gardener#5 | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| owl#1      | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| owl#1      | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| owl#2      | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| owl#2      | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| owl#3      | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| owl#3      | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| owl#4      | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| owl#4      | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| owl#5      | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| owl#5      | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| lantern#1  | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| lantern#1  | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| lantern#2  | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| lantern#2  | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| lantern#3  | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| lantern#3  | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| lantern#4  | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| lantern#4  | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| lantern#5  | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| lantern#5  | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| bucket#1   | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| bucket#1   | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| bucket#2   | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| bucket#2   | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| bucket#3   | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| bucket#3   | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| bucket#4   | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| bucket#4   | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| bucket#5   | default   | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |
| bucket#5   | default-8 | high             | size 1024x1024, quality high, background opaque, outputFormat png | size 1024x1024, transparent false, outputFormat png | pass   |

Other calls:

- style anchor `anchors/nb3-1.png`: a small sailing boat: google/gemini-nano-banana-3, $0.045, 56.9 s
- style anchor `anchors/nb3-2.png`: a cottage with a chimney: google/gemini-nano-banana-3, $0.043, 114.4 s
- style anchor `anchors/nb3-3.png`: a fox sitting: google/gemini-nano-banana-3, $0.042, 40.4 s
- style anchor `anchors/nb3-4.png`: a pair of boots: google/gemini-nano-banana-3, $0.042, 100.5 s
- style anchor `anchors/nb3-5.png`: a cooking pot on a fire: google/gemini-nano-banana-3, $0.041, 41.2 s
- style anchor `anchors/nb3-6.png`: a wheelbarrow: google/gemini-nano-banana-3, $0.038, 71.3 s
- style anchor `anchors/default-1.png`: a small sailing boat: openai/gpt-image-2, $0.006, 61.3 s
- style anchor `anchors/default-2.png`: a cottage with a chimney: openai/gpt-image-2, $0.006, 70.7 s
- style anchor `anchors/default-3.png`: a fox sitting: openai/gpt-image-2, $0.006, 40.1 s
- style anchor `anchors/default-4.png`: a pair of boots: openai/gpt-image-2, $0.006, 67.0 s
- style anchor `anchors/default-5.png`: a cooking pot on a fire: openai/gpt-image-2, $0.006, 40.1 s
- style anchor `anchors/default-6.png`: a wheelbarrow: openai/gpt-image-2, $0.006, 65.5 s

Notes:

- Rerun of 2026-12-10's first run, whose anchors were all the default model's own output. Anchors (`anchors/`): each model drew the same six objects in the look once, alone on white; objects 1-4 are style anchors, sent alternating between the two models (so 4 anchors are 2 + 2 and 8 are 4 + 4), and objects 5-6 of each model are the four held-out anchors the style score reads. Every arm gets the same anchors.
- Each candidate's own subject reference is #867's grey clay render, and the request is the product's still prompt (`buildStillPrompt`, the labelled `stillLayout` on Nano Banana 3). The style score reads the candidate as made.
- Head-to-head: Nano Banana 3 against each default arm, candidates paired by index. The judge is shown one held-out anchor (image 1) before the candidates, cycling through the four by candidate number offset by the subject's place, so across the 20 pairs of each pairing each held-out anchor is shown 5 times and each model's anchors 10 times.
- #914's rerun (2026-12-11): both default arms regenerated on the `still` route as #915 ships it (`quality: "high"`), with the same anchors; Nano Banana 3's candidates and the anchors kept, their inputs unchanged. Every candidate checked and judged again with #915's output comparison and each candidate's metadata beside it.
