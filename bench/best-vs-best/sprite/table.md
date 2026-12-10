# Transparent sprite

Ask: a pixel art game sprite about 48 pixels tall, cut out cleanly from its background, ready to drop into a game

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                                                                   | candidates | passes    | pixel-grid | edge-halo | cut-out | at asked size | h2h w/l/t | total cost | cost per pass | mean s per call |
| ------- | ---------------------------------------------------------------------------------------------------- | ---------- | --------- | ---------- | --------- | ------- | ------------- | --------- | ---------- | ------------- | --------------- |
| nb3     | google/gemini-nano-banana-3 1:1, 1K, transparent background asked in its image output options        | 20         | 20 (100%) | 20         | 20        | 20      | 4             | 6/10/4    | $0.817     | $0.041        | 10.7            |
| default | openai/gpt-image-2 the `still` route as shipped (1024x1024, opaque), then stage's background removal | 20         | 17 (85%)  | 20         | 20        | 17      | 7             | 10/6/4    | $0.160     | $0.009        | 11.2            |

Checks:

- pixel-grid: art at one art pixel per frame pixel, in a frame the art fits 1:1 (#823, #872)
- edge-halo: the matte left no fringe of the old background (#548)
- cut-out: stage's cut-out decision: no part of the subject lost, no background kept (#364), on perplexity/pplx-decider-v1.2

Notes:

- Probe, 2026-12-10, before the test: one `still` call on openai/gpt-image-2 asking for a transparent background (`providerOptions.openai.background: "transparent"`) was refused by the gateway, HTTP 400 "Transparent background is not supported for this model", so the default model's own transparent background is not an arm. The same probe on Nano Banana 3 (`responseFormat` image entry `background: "transparent"`) returned a 1024x1024 PNG with 73% of its pixels not opaque ($0.0374, 8.2 s).
