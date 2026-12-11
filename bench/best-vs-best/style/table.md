# Style hold

Ask: a game asset of the asked subject drawn in the game's look (a chunky linocut print look: thick dark carved outlines, flat fills in rust orange, deep teal and cream, visible carving marks, no gradients), matching the game's approved art

Judge: perplexity/pplx-decider-v1.2

| arm       | model and settings                                                                   | candidates | passes    | style | h2h w/l/t | total cost | cost per pass | mean s per call |
| --------- | ------------------------------------------------------------------------------------ | ---------- | --------- | ----- | --------- | ---------- | ------------- | --------------- |
| nb3       | google/gemini-nano-banana-3 1:1, 1K, 8 style anchors, labelled layout                | 20         | 20 (100%) | 20    | 1/36/3    | $1.231     | $0.062        | 49.2            |
| default   | openai/gpt-image-2 the `still` route as shipped: 1024x1024, its 4 style anchors      | 20         | 20 (100%) | 20    | 18/1/1    | $1.353     | $0.068        | 42.8            |
| default-8 | openai/gpt-image-2 the `still` route with 8 style anchors (its route takes up to 16) | 20         | 20 (100%) | 20    | 18/0/2    | $1.972     | $0.099        | 40.9            |

Checks:

- style: the set audit's style score (`stylePrompt`, image 1 against the four held-out anchors, two drawn by each model) on the `vision` route as shipped (google/gemini-3-flash), passing at 0.7 or more (#867's bar)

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
