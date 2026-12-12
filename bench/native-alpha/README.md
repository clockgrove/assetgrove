# Native alpha against matting on Nano Banana 3 (#1013)

`node scripts/native-alpha-sample.ts` makes #914's 20 test 1 subjects (`bench/best-vs-best/sprite`) twice per arm on the `still` default, `google/gemini-nano-banana-3` at 1:1 and 1K. Both arms use one prompt: #913's pixel-art ask (48 px art in a 96 px frame) on a plain background.

- `native`: the route with `nativeAlpha`, so the call asks for a transparent background. Stage keeps the alpha and would matte an opaque answer.
- `matting`: no background asked (the route before #1013); stage removes the background.

Each image is delivered as stage delivers a pixel-profile still (`styleFrames`: regrid, matte, fit). Then it is judged by `cutout` (`judgeCutout`) and `holes` (`checkHoles`, before-and-after view, on every candidate). A candidate fails when either check fails. Every call goes through the product's `Caller` against the sample's own cap and ledger.

| Arm     | Native alpha kept | `cutout` fails | `holes` fails | Passes | Images  | Judges  | Cost per pass |
| ------- | ----------------- | -------------- | ------------- | ------ | ------- | ------- | ------------- |
| native  | 40/40             | 0              | 0             | 40/40  | $1.6750 | $0.0016 | $0.041915     |
| matting | 0/40              | 0              | 3             | 37/40  | $1.8055 | $0.0016 | $0.048840     |

Matting's three failures: brass key (repeat 1), campfire (repeat 1) and lit candle (repeat 2). Each lost part of the subject to the matte. Native alpha fails less, so it becomes the default ([decision](../../docs/decisions.md#stage-keeps-nano-banana-3s-own-transparency-1013-2026-12-12)).

Files: `results.json` holds each candidate's call, asked and returned output, alpha path, check verdicts and costs. `<arm>-<repeat>-<subject>.png` is the delivered frame; `.made.png` is the model's image scaled to 256 px.

Not covered: no style references or bible inputs, and no pixel-refine redraws. The first eight native candidates (four subjects) were made before a request-builder fix and never sent the option. They were discarded and remade.
