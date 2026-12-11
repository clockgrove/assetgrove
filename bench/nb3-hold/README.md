# Nano Banana 3 holds style, facing and walk motion (#918)

#873 left Nano Banana 3 (`google/gemini-nano-banana-3`) with three gaps that #886's prompt layout did not close: style hold, walk facing and walk motion. This bench checks what Assetgrove sends it, then diagnoses each gap. Where Assetgrove's request is the cause, the request is fixed on the Gemini route only. Each gap is measured live against #873's committed results: the same subjects, references, routes, checks and judge (`perplexity/pplx-decider-v1.2`). No default route changes.

- `scripts/best-vs-best.ts walk-918|style-918 [requests|generate|check|h2h|all]`: the after-runs, written to [`walk-918/`](../best-vs-best/walk-918/) and [`style-918/`](../best-vs-best/style-918/). The first attempt at each is kept in `walk-918-first/` and `style-918-first/`.
- `scripts/nb3-hold-report.ts` writes [`summary.json`](summary.json): the before, first-attempt and after counts. It makes no call.

## What Nano Banana 3 receives

The `requests` step runs each test's first job through the product's `Caller` and the gateway adapter. The job is a styled still (`gardener#1`, 8 style anchors) or a walk sheet (`lamplighter-south#1`). The `fetch` the gateway SDK posts with keeps the body and answers HTTP 400, so nothing is sent and nothing is spent. The step then checks the captured body against what Assetgrove meant to send ([`style-918/requests.json`](../best-vs-best/style-918/requests.json), [`walk-918/requests.json`](../best-vs-best/walk-918/requests.json)):

- **Each reference image** goes out as its source's own bytes, so it is not re-encoded. It keeps its source's pixel size and format, so it is not downscaled. The still sends the subject reference (PNG 1536x1024), the perspective sample (PNG 1536x1024), the palette swatch (PNG 80x16) and 8 style references (PNG 1024x1024). The walk sends the turnaround as subject reference and as perspective sample (PNG 1024x1024 each) and the swatch (PNG 112x16). None is dropped. Each is in the meant order, and its label is the text part just before it.
- **The text parts** equal the meant texts, in order: the look, each label, then the subject.
- **The output options:** `responseFormat` `[{type: "image", mimeType: "image/png", aspectRatio, imageSize}]` (the walk's also has `background: "transparent"`) and `maxOutputTokens: 4096`, as the route asks.

Nothing needed fixing on the way. One limit stays: what the gateway forwards to Google cannot be seen from here. Google's own resizing of an input image is the model's, not the request's.

## Diagnoses

**Walk facing (4 of 24 wrong).**

- Cause found: on the shipped route, a plain `generate-sheet` with a `facing` never told the Gemini model which way to face. `sheetLayout` stated the facing only for `fill-facings`.
- Cause found: #873's bench sent the flat prompt with plain labels (`plainLayout`). Its facing was stated once, mid-text, and the subject reference is a turnaround showing several sides.
- Fixed on the Gemini route: every faced sheet states its facing. The subject reference's label names the side to draw, and the facing is restated last.

**Walk motion (silhouette change above 0.4).**

- Cause found: the walk template has 4 beats, so at 6 frames the two passing beats fall between frames. Nothing said which frame shows what.
- Fixed on the Gemini route: `frameGuidance` gives each frame its place among the beats.
- The first attempt placed frames partway between beats. Passing poses then fell from 22 to 16, so the fix puts each beat on its nearest frame.
- The issue's 9 of 24 was counted before #912's footprint fix. #873's committed strips, re-checked with today's animation QA, have 5.

**Style hold (36 losses of 40).**

- Ruled out: downscaling, re-encoding, dropped or reordered references (the request record above), and anchors that favour one model (#873 balanced them).
- Ruled out by measurement: style anchors sent first, so that the grey clay renders sat nearest the subject text. The first attempt sent the call's own references first and the style references last, as the flat route does, and closed with a style line. The head-to-head did not move.
- Looking at the pairs, Nano Banana 3 keeps a subject's natural colours (a brown owl) where the default holds the bible's palette (a teal owl). It also draws thinner lines. The after-run restates the palette beside the subject.

## Results

Nano Banana 3, before (#873's committed `nb3` arm) and after (`nb3-918`). Head-to-heads are against #873's committed default candidates.

| Gap / check (Nano Banana 3)         | Before (#873) | First attempt | After         |
| ----------------------------------- | ------------- | ------------- | ------------- |
| Walk: facing the asked way          | 20/24         | 21/24         | 22/24         |
| Walk: silhouette change above 0.4   | 5/24          | 3/24          | 3/24          |
| Walk: animation QA passes           | 19/24         | 20/24         | 21/24         |
| Walk: leg motion ≥ 0.25             | 22/24         | 23/24         | 24/24         |
| Walk: passing pose                  | 22/24         | 16/24         | 18/24         |
| Walk: every check passes            | 12/24         | 12/24         | 13/24         |
| Style: head-to-head against default | 1/18/1        | 0/18/2        | 0/20/0        |
| Style: against default-8            | 0/18/2        | 1/18/1        | 1/18/1        |
| Style: both, wins/losses/ties       | 1/36/3        | 1/36/3        | 1/38/1        |
| Style: style score ≥ 0.7 (mean)     | 20/20 (0.979) | 20/20 (0.989) | 20/20 (0.991) |

What the counts say:

- **Walk facing improved:** 4 wrong to 2. Both that remain are the lamplighter asked to face south, read as a side view.
- **Walk motion improved:** 5 strips with a silhouette change above 0.4, down to 3.
- **Passing poses fell:** 22 to 18. Of the after-run's six misses, five sit at 0.34–0.48 against the judge's 0.5 bar. #873's two misses were 0.47 and 0.49. Putting each beat on a frame recovered 2 of the first attempt's 6 lost. Overall passes went from 12 to 13.
- **Style hold did not improve.** The request reaches the model as meant (above). Neither the reference order, nor the closing line, nor the palette restated beside the subject moved the head-to-head: 1/36/3, then 1/36/3, then 1/38/1. The palette line brought the bible's teal into the drawings, but Nano Banana 3 still draws thinner, finer line work than the default's bold carved outlines. Nothing in Assetgrove's request is left to explain it: the remaining gap is the model's rendering.

**Cost.** The bench ledger was spent through Pendulum's relay, generation and every decision included:

| Run               | Cost   |
| ----------------- | ------ |
| `walk-918-first`  | $2.059 |
| `style-918-first` | $1.310 |
| `walk-918`        | $2.011 |
| `style-918`       | $1.298 |
| Total             | $6.677 |

The `requests` steps cost nothing.
