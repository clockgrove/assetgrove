# The masked edit (#1014)

Nano Banana 3 (the default `edit` route) takes the region as a binary mask, and the delivered image takes only the masked pixels from the result ([decisions.md](../../docs/decisions.md#an-edit-changes-only-the-pixels-inside-its-region-1014-2026-12-11)). The probe that showed the gateway forwards the mask is [`../nb3-mask/`](../nb3-mask/).

## Live run (`live/`)

`node scripts/masked-edit-live.ts`: #999's request again, `request-change <card> --region "0%,0%,100%,40% : make the cap red" --candidates 1` on a picked 128x128 cut-out mushroom, as shipped, through Pendulum's relay. Run 2026-12-11: job `masked-edit`, $0.0416595 ([results](live/results.json)). The edit came back 1024x1024 and was fitted to the frame (#999). Then the masked pixels were taken: 0 of the 9,856 pixels outside the region differ from the still, alpha included, all 8,047 transparent ones stay transparent, and `outsideChange` is 0. Inside it the fitted cut-out keeps its own alpha, and the staged bounds are the delivered figure's. #991's whole-image edit of the same request changed 15.6% of the figure outside it.

## Measured sample (`sample/`)

`node scripts/masked-edit-sample.ts`, run 2026-12-11 on `google/gemini-nano-banana-3`, judge `perplexity/pplx-decider-v1.2` ([results](sample/results.json)).

**Edits:** #914's test 5, 20 edits of test 1's default stills, each with its hand-set box. The masked arm runs `request-change` as shipped (`sample/edit-<subject>.png`). The whole-image arm is test 5's committed Nano Banana 3 candidates, made through the same route without a mask. Both get test 5's checks.

| arm         | passes | change made | identity (mean score) | outside the box ≤ 5% (mean) | cost   |
| ----------- | ------ | ----------- | --------------------- | --------------------------- | ------ |
| masked      | 18/20  | 19          | 19 (0.735)            | 20 (0.00%)                  | $0.854 |
| whole image | 15/20  | 20          | 19 (0.732)            | 16 (2.49%)                  | $0.827 |

The masked arm failed `stone-lantern` (the change was not judged made) and `red-mushroom` (identity). Every masked candidate passed the product's own QA (`transparency`, `frame-count`).

**Frame fixes:** five walk strips of #914's test 2. Frame 3's head and shoulders (the top 40% of its figure) are smeared flat grey (`sample/fix-smeared-*.png`), then `fixFrame` (request-change's frame fix) runs from frame 2, with the box as a mask (`masked`) and without one (`whole`, the whole-frame fix with its matte, scale decision and registration).

| arm    | figure still differing from the frame before the smear | flicker against frames 2 and 4 | changed outside the box | cost   |
| ------ | ------------------------------------------------------ | ------------------------------ | ----------------------- | ------ |
| masked | 16.9%                                                  | 0.012                          | 0%                      | $0.301 |
| whole  | 74.0%                                                  | 0.101                          | 48.9%                   | $0.265 |

Flicker is the mean, over frames 2 and 4, of how far the fixed frame's change from that neighbour is from the original frame's change from it (shares of the figure). The masked fix did better on every strip.

The first masked fixes, before the backdrop rule, filled the transparent part of one box (`nb3-courier-east-1`) with the grey backdrop the model drew. The composite now also reads the backdrop the model drew where the version is transparent outside the mask. Only the masked fixes were rerun, on the final code; the table holds that run.
