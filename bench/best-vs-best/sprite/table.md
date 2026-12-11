# Transparent sprite

Ask: a pixel art game sprite about 48 pixels tall, cut out cleanly from its background, ready to drop into a game

Judge: perplexity/pplx-decider-v1.2

| arm     | model and settings                                                                                   | candidates | passes    | pixel-grid | edge-halo | drawn | cut-out | at asked size | drawing faults | matte faults | h2h w/l/t | total cost | cost per pass | mean s per call |
| ------- | ---------------------------------------------------------------------------------------------------- | ---------- | --------- | ---------- | --------- | ----- | ------- | ------------- | -------------- | ------------ | --------- | ---------- | ------------- | --------------- |
| nb3     | google/gemini-nano-banana-3 1:1, 1K, transparent background asked in its image output options        | 20         | 20 (100%) | 20         | 20        | 20    | 20      | 4             | 0              | 0            | 7/8/5     | $0.817     | $0.041        | 10.7            |
| default | openai/gpt-image-2 the `still` route as shipped (1024x1024, opaque), then stage's background removal | 20         | 17 (85%)  | 20         | 20        | 20    | 17      | 7             | 0              | 3            | 8/7/5     | $0.160     | $0.009        | 11.2            |

Checks:

- pixel-grid: art at one art pixel per frame pixel, in a frame the art fits 1:1 (#823, #872)
- edge-halo: edge halo (#548): the matte left no fringe of the old background; an image that came already transparent is measured by its soft edge
- drawn: a Boolean decision on perplexity/pplx-decider-v1.2: the model's own image, before background removal (a transparent one over magenta), shows the whole subject cleanly drawn; a failure is a drawing fault
- cut-out: stage's cut-out decision (#364), on perplexity/pplx-decider-v1.2: no part of the subject lost, no background kept; a failure whose drawn decision passed is a matte fault
- at asked size (#872): the recovered art is 40 to 56 px tall; a column of its own, not part of the pass
- drawing faults: candidates whose drawn decision failed; matte faults: candidates whose drawn decision passed but whose cut-out failed

Other calls:

- probe: a transparent background asked of openai/gpt-image-2: refused, gateway image: Transparent background is not supported for this model. (HTTP 400, code internal_server_error): openai/gpt-image-2, $0.000, 1.1 s
- probe: a transparent background asked of google/gemini-nano-banana-3: honoured, a 1024x1024 PNG with 77% of its pixels not opaque (`probe-nb3.png`): google/gemini-nano-banana-3, $0.039, 9.7 s

Notes:

- Head-to-head: each arm's 1:1 cut-out after stage's background removal, scaled up by a whole factor and laid over flat magenta, so holes and halos show.
