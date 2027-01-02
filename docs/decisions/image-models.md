# Image models

## Compare models in one stage request

Repeat `stage --model <id>` to stage a run per image model in argument order. The request uses the matching configured route or the serving adapter’s own prices and options. It leaves settings unchanged. Planning every model together checks the full forecast before confirmation and charges the prompt check once. Each entry in `runs` names its model and its own `runDir` for comparison or picking. Model routes carry their own grant and terms so a trial winner can be picked. Previews and MCP resources follow the child runs on first use and replay because the parent holds only the request.

The Vercel gateway measured one high-quality 1024×1024 PNG from `openai/gpt-image-2.6-sunburst` at 1,756 output tokens ($0.0528 total) on 2026-12-27. Use the same quality bounds as the direct adapter (2,000 tokens at high) to cover variation between calls and reserve separately for prompt and reference inputs. Record the gateway’s `output_format` as `outputFormat` in provenance so the returned format can be checked.

## OpenAI pictures during play

Keep high quality, opaque PNG and implicit planning for `make()` unless the caller opts in. Only Vercel forwards these settings in the package. Use the sent quality for the reservation because it determines the output token bound. Planning is independent and only GPT Image 2.6 supports it. Keep explicit complexity in CLI provider options so replay distinguishes different planning requests.

## Nano Banana 3 is the default for still, sheet and edit

`still`, `sheet` and `edit` run on `google/gemini-nano-banana-3`. The rule: switch to a model where it passes at least as often; cost breaks a tie. Each model ran on its best settings; the repository's checks score every candidate, and a two-order head-to-head on `perplexity/pplx-decider-v1.2` judges each subject. No person judges a candidate during a run. Passes and cost per pass ([bench README](../../bench/best-vs-best/README.md#results)):

| Test (operation)   | Nano Banana 3 | `gpt-image-2` (edit: Kontext)        |
| ------------------ | ------------- | ------------------------------------ |
| 1 sprite (`still`) | 18/20, $0.096 | 18/20, $0.303                        |
| 2 walk (`sheet`)   | 5/24, $0.429  | 4/24, $1.100                         |
| 3 poses (`still`)  | 11/12, $0.070 | 11/12, $0.260                        |
| 4 style (`still`)  | 20/20, $0.062 | 20/20, $0.269 / $0.302 (4/8 anchors) |
| 5 edit (`edit`)    | 15/20, $0.055 | 0/20, no pass                        |
| 6 text (`still`)   | 20/20, $0.059 | 20/20, $0.211                        |

- **Sizes.** `still` is 1024x1024 and `sheet` 1536x1024 (2K), each with 4 style references. An edit keeps its input's ratio at 1K .
- **Style leans to `gpt-image-2`.** Test 4's forced head-to-head prefers it (13/4/3 with either anchor count).
- **Forecast.** A call reserves the worst case of its tier, at least $0.095 at 1K and $0.112 at 2K ([thinking tokens](#nano-banana-3-sends-4096-thinking-tokens-and-reserves-8192)).
- **Live.** One call per operation through the caps and ledger passed QA: `still` $0.050657, `edit` $0.041484, `sheet` $0.093588 ([results](../../bench/default-nb3/results.json)).

## A head-to-head win needs a clear margin

A small difference is a toss-up, and a forced pick makes a slight preference read as a landslide. So the judge places each order on 7 levels, from much closer to about the same, and keeps each order's answer.

- **Measured margin.** Per test, the judge compares two same-arm, same-settings candidates; the margin is the smallest step they reach in at most 5%. Tests 1, 3 and 5 hold one candidate per subject and arm, so they borrow the pooled margin.
- **Rule.** A win needs both orders to favour one arm by at least the margin. Otherwise it is a tie: within the margin, or the orders disagree.

Same-arm rates at one step are 0%, except `style` 1.0% and `walk-918` 1.6% (pooled 0.4%), and none at two steps. The margin is one step in all six measured tests. Nano Banana 3 wins/losses/ties, forced pick, then under the margin:

- 1 `sprite` 15/3/2 then 4/2/14; 2 `walk` 24/0/0 then 1/0/23; 3 `poses` 8/3/1 then 1/0/11
- 4 `style` 8/26/6 then 0/0/40; 5 `edit` 20/0/0 then 10/0/10; 6 `text` 7/5/8 then 0/0/20

Clear differences remain for edit, sprite and style. [Details](../../bench/best-vs-best/README.md#results).

## Nano Banana 3 sends 4,096 thinking tokens and reserves 8,192

A call sends `maxOutputTokens` 4,096 and reserves 8,192 thinking tokens at the output price (`src/routes.ts`, `src/image-model.ts`). They differ because the provider does not enforce the cap strictly: thinking has reached 6,358. A probe ([results](../../bench/nb3-limits/results.json), 36 calls) found 4,096 honoured at 1K and 2K (thinking and text peaked at 2,323). 1,024 lost images, `thinkingBudget` is ignored, and `thinkingLevel: "low"` bounds nothing. A reservation of 65,536 forecast $13.55 for a default 4-candidate sprite-strip `stage --dry-run` against a $5 run cap, which is why the cap is 4,096.

The estimate is $0.130848 at 1K and $0.147648 at 2K. Measured calls against their reservation, at their own tier and references:

| Call                                            | Cost                            | Reserved                                |
| ----------------------------------------------- | ------------------------------- | --------------------------------------- |
| costliest `sheet`: 2K, 3 references             | $0.116372                       | $0.129168                               |
| $0.176 candidate: two 1K calls, 5 references    | $0.176453                       | $0.115728 each                          |
| overshoot: 2K, 3 references, 2,300 prompt bytes | $0.1203                         | $0.12033                                |
| probe's costliest at the cap: 2K, 1 reference   | $0.063752                       | $0.113747                               |
| default `still`, `edit`, `sheet`                | $0.050657, $0.041484, $0.093588 | at least $0.09504 at 1K, $0.11184 at 2K |

Unknown prompt sizes count 8,192 bytes. A call settling above its reservation still holds ([settings](../settings.md#billing)). One live call per operation passed QA ([results](../../bench/nb3-limits/live/results.json)): `still` $0.058427 of $0.102125, `edit` $0.040074 of $0.097245, `sheet` $0.099108 of $0.120465.

## Nano Banana 3 at low thinking is the default for lookdev and turnaround

`lookdev` and `turnaround` run on `google/gemini-nano-banana-3` with `thinkingLevel: "low"` (`LOW_THINKING` in `src/routes.ts`). Lookdev uses 1024x1024 and [turnaround](turnaround.md) defaults to 2K. The benchmark ran each at 1024x1024 on 12 neutral subjects, scored by `lookdev-marking` and by `turnaround-subject` with the turnaround's other checks, judged with the one-step margin. $8.032 went through the bench cap and ledger ([README](../../bench/nb3-lookdev-turnaround/README.md)). Cells give passes, cost per pass and mean time per call:

| Operation    | gpt-image-2         | Nano Banana 3       | Nano Banana 3, low  |
| ------------ | ------------------- | ------------------- | ------------------- |
| `lookdev`    | 11/12, $0.250, 83 s | 11/12, $0.064, 16 s | 12/12, $0.043, 10 s |
| `turnaround` | 11/12, $0.250, 90 s | 11/12, $0.059, 16 s | 11/12, $0.047, 11 s |

Under the margin, 71 of 72 pairs tie. Low passes at least as often as unset and costs less.

- **Caveats.** The turnaround subjects are drawings, not photos. Lookdev uses 2D stand-ins, not 3D renders.
- **Only these two.** `still`, `sheet` and `edit` keep no thinking level; only these two ran at `low`.
- **Reservation.** The thinking cap and reservation above apply; each call reserves at its own tier.
- **Recorded.** Each call records the level it asked and the provider's thinking tokens. `output-settings` fails a reported other level.
- **Live.** One call per operation passed its checks ([results](../../bench/default-nb3-low/README.md)): `lookdev` $0.042914 of $0.102099 reserved, `turnaround` $0.041974 of $0.101175.

## Gemini image routes get a labelled prompt layout

On a route with `imageModel`, a `still`, `sheet` or strip frame `edit` goes in the labelled layout ([style-references.md](../style-references.md)): look first, each image beside its label, no pixel art asked. Other routes keep the flat layout (`test/release/prompt-layout.test.ts`); provenance records `promptLayout`.

- **Why.** On the flat layout Nano Banana 3 drew pixel art with clay shading. Google's [guidance](https://ai.google.dev/gemini-api/docs/image-generation) says style first, each image's role labelled. The labels are unchecked against its current text.
- **Measured** live, 4 candidates per subject on six subjects, with style references: Nano Banana 3 passes 18 of 24 on the labelled layout against 24 of 24 for `gpt-image-2`. Its misses are glossy, not pixel art. Per-subject passes (0.7) and mean scores are in [the bench README](../../bench/nano-banana-3/style-references/README.md).

## Nano Banana 3's request on the Gemini route is verified

These rules hold on the Gemini route only; other routes' requests are pinned byte for byte (`test/release/prompt-layout.test.ts`). Counts and diagnoses are in [the bench README](../../bench/nb3-hold/README.md).

- **Verified.** A recorded request checks each reference's bytes, size, format, label and order, and the text and output options, as sent (the captured bodies in `bench/best-vs-best/style-918/requests.json` and `walk-918/requests.json`; `test/release/prompt-layout.test.ts` pins the flat layout). Nothing is downscaled, re-encoded, dropped or reordered.
- **Facing.** Every faced sheet states its facing, names the side to draw from the turnaround, and restates it last. 2 of 24 walk strips face wrong.
- **Motion.** `frameGuidance` puts each beat on its nearest frame, as 6 frames over 4 beats need a frame plan. 3 strips change silhouette above 0.4. Passing poses are 18, near the judge's bar; passes are 13.
- **Style.** Style references go last, a closing line names them, and the still restates the palette. The head-to-head stays at 1 win in 40. The gap left is the model's thinner line work.
