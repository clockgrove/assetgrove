# Nano Banana 3 transparency probe (#1013)

`node scripts/nb3-transparency-probe.ts` sends `google/gemini-nano-banana-3` the request the product's Gemini route sends: a `responseFormat` image entry asking PNG at 1:1 and 1K, with thinking capped at 4,096. It sends that entry with Google's `background` setting and without it. Each call is reserved against the probe's own cap and ledger first.

| Variant                     | Calls | RGBA PNG with real transparency | Answer            |
| --------------------------- | ----- | ------------------------------- | ----------------- |
| none                        | 2     | 0 (opaque RGB)                  | taken             |
| `background: "transparent"` | 2     | 2 (73% and 65% of pixels clear) | taken             |
| `background: "TRANSPARENT"` | 2     | 0                               | HTTP 400, refused |

So the gateway forwards Google's transparent-background option. Real transparency means a border stage takes as already cut out (`isCutOut`). The calls, costs and request IDs are in `results.json` ($0.355575 in all; each refused call is settled at its reservation). The images are `<variant>-<n>.png`.
