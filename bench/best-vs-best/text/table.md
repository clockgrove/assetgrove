# Text in the image

Ask: a game prop sign or label that reads exactly the asked words, legible, with no other text

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                          | candidates | passes    | exact-words | h2h w/l/t | total cost | cost per pass | mean s per call |
| ------- | ----------------------------------------------------------- | ---------- | --------- | ----------- | --------- | ---------- | ------------- | --------------- |
| nb3     | google/gemini-nano-banana-3 1:1, 2K (2048x2048)             | 20         | 20 (100%) | 20          | 5/7/8     | $1.179     | $0.059        | 20.4            |
| default | openai/gpt-image-2 the `still` route as shipped (1024x1024) | 20         | 19 (95%)  | 19          | 7/5/8     | $0.182     | $0.010        | 11.5            |

Checks:

- exact-words: a Boolean decision on perplexity/pplx-decider-v1.2: the image reads exactly the asked words, no other words, nothing misspelt

Notes:

- Head-to-head: the judge is given each sign's own ask, its exact words included.
