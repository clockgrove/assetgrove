# The Nano Banana 3 walk sheets, re-judged (#870)

Whether the decision model judging animation QA changes the walk-sheet verdicts of [#867's measurement](../README.md). No image was generated. `scripts/rejudge-walk-sheets.ts` rebuilt each of #867's 16 runs (8 per arm) from the files committed under `bench/nano-banana-3/fill-facings/{default,nano-banana-3}/`. It ran `animation-qa --import` on each of the 82 imports that wrote a strip (40 default, 42 Nano Banana 3), and `animation-qa --action walk --bible` on each run's strips, as #867's bench did. It did this once per judge. The developer settings put `routes.flicker`, `routes.holes`, `routes.identity` and `routes.motion-template` on the judge:

- `google/gemini-decision-1`: [`google-gemini-decision-1/`](google-gemini-decision-1/judge.json)
- `perplexity/pplx-decider-v1.3`: [`perplexity-pplx-decider-v1-3/`](perplexity-pplx-decider-v1-3/judge.json)
- `perplexity/pplx-decider-v1.2`, today's judge, re-run on the same rebuild as a control: [`perplexity-pplx-decider-v1-2/`](perplexity-pplx-decider-v1-2/judge.json)
- `google/gemini-decision-2`, added on 2026-12-15: [`google-gemini-decision-2/`](google-gemini-decision-2/judge.json)

Each directory holds one file per arm and run (`<arm>/<run>.json`). Each file holds, per strip, every check's reasons and every raw decision: label, probability, cutoff, model, request ID and cost. The `animation-qa --action` results are there too: per-strip QA, cross-direction reasons, flicker and identity decisions, and #867's committed cross-direction reasons beside them. The directions report writes its decisions with fewer fields, so [`scripts/rejudge-walk-sheets-records.ts`](../../../scripts/rejudge-walk-sheets-records.ts) completes them, with no call. A `direction-flicker` decision (`action.flicker`) gets a `label`. The gateway's boolean answer is a probability alone, so the label is `changes` at 0.5 or more, else `holds`, as the per-strip flicker check sets `flicker` or `same`. A `direction-identity` decision (`action.identity`) gets its `label`, `probability`, `requestId`, `costUsd` and `at`. The label is the rubric level its reason names. The probability is the provider's confidence in that label, to the two places the reason gives. The request ID, cost and time are those of the judge ledger's identity call it was. The pass scores directions one at a time and the runs ran in turn, so the ledger's 82 identity calls per judge are the 82 records in order; the script checks the count, the model and the timing. `judge.json` holds every settled call of the judge's spend ledger. [`tables.md`](tables.md) is generated from the judges' directories by `scripts/rejudge-walk-sheets-tables.ts`. It holds the per-check table of each arm, every moved verdict with the decisions behind it, and each judge's spend.

## Inputs

- **The pixel checks are unchanged.** Each import is rebuilt from its committed `import.json`, with the committed strip as its preview; each strip's sha256 is the one #867 recorded. The script stops if any import's pixel checks (`template`, `timing`, `beats`, `ground-contact`, `footprint-drift`, `silhouette`, `loop-seam`, `edge-halo`) give verdicts other than #867's `stripQa`. All 82 gave the same verdicts under every judge. Since #912 measures the walk's footprint over both feet, the rebuild's profiles carry #867's walk template, which measures the lowest foot; without it, Nano Banana 3's `footprint-drift` verdicts move and the script stops.
- **`holes` sees the strip only.** #867 committed no frame crops from before background removal. So `holes` judges the enclosed see-through areas of each strip frame. That is the view `animation-qa --action` gives library strips, and #867's own step 5 used it.
- **No motion-template decision.** #867's spec declared `template: walk`, so no judge was asked for a template. Every footprint rule is the walk template's under every judge, and none of the 6,090 judge calls was `motion-template`.
- **Baselines.** #867's `sheet` verdict came from `write-families`' strip QA, which makes no decision. #867 committed today's judge's decisions only for the checks across directions. So `#867` in the tables is the committed verdict where one exists. The v1.2 control gives today's judge on the per-strip `identity-flicker` and `holes` checks.

## Results

**No `sheet` verdict moved.** First-pass sheets passing: default 26 of 32 and Nano Banana 3 21 of 32, under #867, the control and all three new judges. Every strip's pass or fail is the same under all four judges (default 39 of 40 strips, Nano Banana 3 30 of 42). That is because every check a judge decides runs in shadow mode: per-strip `identity-flicker` and `holes`, and across directions `direction-flicker` and `direction-identity`. They are advisory, so they never fail a strip. The failures that set the counts are all pixel checks: Nano Banana 3's 9 `footprint-drift` and 3 `edge-halo`, and on each arm the sheets that never sliced.

**What moved: advisory verdicts only, each traced to one decision crossing the 0.5 cutoff.** Counts are against the control:

| Arm           | Check (strips)                 | Control passes | `gemini-decision-1` passes, moved | `pplx-decider-v1.3` passes, moved | `gemini-decision-2` passes, moved |
| ------------- | ------------------------------ | -------------- | --------------------------------- | --------------------------------- | --------------------------------- |
| default       | `identity-flicker` (40)        | 40             | 39, 1                             | 40, 0                             | 36, 4                             |
| default       | `holes` (40)                   | 38             | 36, 4                             | 38, 2                             | 38, 2                             |
| default       | `direction-flicker` (40 pairs) | 40 (#867 40)   | 40, 0                             | 40, 0                             | 39, 1                             |
| Nano Banana 3 | `identity-flicker` (42)        | 42             | 42, 0                             | 42, 0                             | 36, 6                             |
| Nano Banana 3 | `holes` (42)                   | 28             | 24, 6                             | 28, 2                             | 28, 2                             |
| Nano Banana 3 | `direction-flicker` (42 pairs) | 40 (#867 40)   | 40, 0                             | 41, 1                             | 40, 4                             |
| Nano Banana 3 | `direction-identity` (42)      | 40 (#867 40)   | 40, 0                             | 40, 0                             | 42, 2                             |

- `gemini-decision-1` flags more holes. It newly flagged a frame in 8 strips (probabilities 0.50–0.74 where v1.2 gave 0.13–0.41). It cleared 2 that v1.2 flagged (0.60 → 0.13, 0.59 → 0.31). Its one `identity-flicker` move is pair 4→5 of default courier eight-1 `walk-north`, at 0.81 where v1.2 gave 0.16.
- `pplx-decider-v1.3` sits closer to v1.2. It newly flagged a frame in 2 strips (0.64 and 0.54) and cleared the same 2 that `gemini-decision-1` cleared. Its one cross-direction move is Nano Banana 3 courier eight-2 `south → west`, at 0.49 where #867 gave 0.54, one hundredth under the cutoff.
- `gemini-decision-2` moves the most. It flagged `identity-flicker` on 10 strips where v1.2 gave every pair 0.16 or less; its flagged pairs are at 0.54–0.93. On `holes` it newly flagged 2 frames (0.85, 0.87) and cleared the 2 the other new judges cleared (to 0.02 and 0.06). Across directions it cleared 2 `direction-flicker` pairs and 2 `direction-identity` directions that #867 failed, and flagged 3 pairs #867 passed.
- The control re-run of v1.2 matched every one of #867's committed cross-direction verdicts (82 pairs, 82 directions).

**Spend.** The gateway's reported cost of each judge's decision calls (`flicker`, `holes`, `identity`; 1,522 calls each): `gemini-decision-1` $0.3345, `gemini-decision-2` $0.3289, `pplx-decider-v1.3` $0.0171, `pplx-decider-v1.2` $0.0175. The control also made two `flicker` calls that the relay dropped. They have no request ID and were settled at the route's $0.01 ceiling estimate ($0.02 in all), not at a reported cost; each was retried, and the retries are among the 1,522. Each `animation-qa` run also made one `prompt-policy` check on v1.2 (98 per judge, $0.0012), which no judge route covers.

## Re-measure

```
AI_GATEWAY_BASE_URL=<relay> node scripts/rejudge-walk-sheets.ts --judge <model> [--work <dir>]
node scripts/rejudge-walk-sheets-tables.ts
```

`--no-vision` checks the rebuild's pixel verdicts against #867's with no judge call. It still needs the key: each `animation-qa` run checks its spec's text with the prompt policy. Each command's run journal is kept in the judge's work directory, so delete that directory to judge a run again.
