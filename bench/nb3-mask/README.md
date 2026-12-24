# Does Nano Banana 3 take a mask through the gateway? (#1014)

The probe sent `google/gemini-nano-banana-3`, through the Vercel AI Gateway, four of #914's test 5 edits ([`best-vs-best/edit`](../best-vs-best/edit/)) twice each, in the request form the product's Gemini route sends (1K at 1:1, `maxOutputTokens` 4,096):

- `mask`: the prompt, the opaque base (test 5's source still) and a same-size binary mask (`region-<subject>.png`: opaque white inside the edit's box, opaque black outside), the prompt naming which image is which;
- `control`: the prompt and the base alone, as today's whole-image edit sends it.

Each call is reserved at its worst case ($0.10) against the probe's own cap ($4) and ledger (work item `nb3-mask`), and settled at the gateway's reported cost. `results.json` keeps each call's input tokens, cost, request ID, and on the base's pixels the share of the figure changed outside the box (`compareRasters`, the `changed_outside_region` measure) and the share of the box changed. The returned images are `<arm>-<subject>.png`.

Run on 2026-12-11 through Pendulum's relay: 8 calls, $0.340576.

- **The gateway forwards the mask.** Every `mask` call counted 1,152 input tokens more than its `control`, one more image's worth, and was answered.
- **The edit stays inside the mask.** All four masked edits changed at most 0.13% of the figure outside the box (limit 5%) and changed the box as much as the control did (27% to 43% of its pixels).
- The control stayed inside too on these opaque stills (at most 0.41%). The model's redraw outside the region is small here but not zero, so the product still takes only the masked pixels from the result ([design decision](../../docs/decisions/stills.md#an-edit-changes-only-the-pixels-inside-its-region)).
