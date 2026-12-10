# Style hold

Ask: a game asset of the asked subject drawn in the game's look (a chunky linocut print look: thick dark carved outlines, flat fills in rust orange, deep teal and cream, visible carving marks, no gradients), matching the game's approved art

Judge: perplexity/pplx-decider-v1.2

| arm       | model and settings                                                                   | candidates | passes    | style | h2h w/l/t | total cost | cost per pass | mean s per call |
| --------- | ------------------------------------------------------------------------------------ | ---------- | --------- | ----- | --------- | ---------- | ------------- | --------------- |
| nb3       | google/gemini-nano-banana-3 1:1, 1K, 8 style anchors, labelled layout                | 20         | 18 (90%)  | 18    | 3/27/10   | $1.236     | $0.069        | 25.4            |
| default   | openai/gpt-image-2 the `still` route as shipped: 1024x1024, its 4 style anchors      | 20         | 19 (95%)  | 19    | 11/1/8    | $1.353     | $0.071        | 19.6            |
| default-8 | openai/gpt-image-2 the `still` route with 8 style anchors (its route takes up to 16) | 20         | 20 (100%) | 20    | 16/2/2    | $2.030     | $0.102        | 21.8            |

Checks:

- style: the set audit's style score (`stylePrompt`, image 1 against #867's three held-out anchors) on the `vision` route as shipped (google/gemini-3-flash), passing at 0.7 or more (#867's bar)

Notes:

- Anchors: #867's committed seed cells art-1, art-2 and art-4, then five cells drawn once for this test on the default `still` route (`anchors/`), shared by every arm. Each candidate's own subject reference is #867's grey clay render, and the request is the product's still prompt (`buildStillPrompt`, the labelled `stillLayout` on Nano Banana 3). The style score reads the candidate as made.
- Head-to-head: Nano Banana 3 against each default arm, candidates paired by index.
