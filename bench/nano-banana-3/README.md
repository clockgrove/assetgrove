# Nano Banana 3 against the default image routes (#867)

The measurement behind the `docs/decisions.md` entry of the same name. Each sample script of #866 ran live twice on the same subjects and inputs: once on its route's default model as on `main`, and once with `--model google/gemini-nano-banana-3`. Costs are what the gateway reported, apart from the one call noted under `sheet`. Times are wall-clock per call through Pendulum's relay, which passes one call at a time, so they include some queueing.

Contact sheets, every counted candidate labelled with its arm, subject and verdict: [`still.png`](still.png), [`sheet.png`](sheet.png), [`edit.png`](edit.png).

## Results

Per check and arm (moved here from `docs/decisions.md`, #877): model, passes, cost per pass, mean call time:

- **`still`, `pixel-grid` after `regrid` at 64 px:** default `openai/gpt-image-2` 7 of 10, $0.0109, 19.0 s; `google/gemini-nano-banana-3` 6 of 10, $0.0669, 32.2 s.
- **`still`, style check ≥ 0.7:** per subject and arm, with and without style references, before and after #886's prompt layout, in [`style-references/`](style-references/README.md). #867's pooled count, which mixed runs with and without references, is dropped.
- **`sheet`, imported, its strip passing `animation-qa`:** default `openai/gpt-image-2` 26 of 32, $0.0485, 22.4 s; `google/gemini-nano-banana-3` 21 of 32, $0.1560, 38.7 s.
- **`edit`, `pixel-grid` after `regrid` at 64 px:** default `bfl/flux-kontext-pro` 8 of 10, $0.0500, 27.9 s; `google/gemini-nano-banana-3` 7 of 10, $0.0737, 34.9 s.

## Where each figure comes from

The checks: `still` and `edit`, `pixel-grid` after `regrid` at 64 px; `still` style, the set audit's style check at a score of 0.7 or more; `sheet`, a first-pass sheet imported and written, with its strip passing `animation-qa`. The cost is per passing candidate.

- **`still`, pixel grid.** From `scripts/pixel-grid-sample.ts`: `bench/nano-banana-3/still-{default,nano-banana-3}/calls.json`, with `measure.txt` beside each. The committed stills are both arms' candidates. The `edit` figures come the same way from `bench/nano-banana-3/edit-{default,nano-banana-3}/`; both arms edited the default arm's stills.
- **`still`, style references.** From `scripts/style-references-bench.ts`: #867's `bench/style-references/results.json` and `results-google-gemini-nano-banana-3.json`, now in `bench/style-references/before-886/`. Both arms were staged from the same seed art (`bench/nano-banana-3/style-references/seed/`): 4 candidates for each of 4 subjects, without and with style references. With style references, the default passed 16 of 16 and Nano Banana 3 9 of 16. Without them, the default passed 2 of 16 and Nano Banana 3 3 of 16. Cost is each arm's stage spend. Time is stage time per candidate, which includes the stage's own checks.
- **`sheet`.** From `scripts/fill-facings-bench.ts`: `bench/fill-facings/results.json` and `results-google-gemini-nano-banana-3.json`. Each run has a resume file, kept sheets and written strips in `bench/nano-banana-3/fill-facings/{default,nano-banana-3}/`, beside the arm's spend ledger (`spend.jsonl`); the times come from that ledger. Both arms filled the same two locked turnarounds (`bench/nano-banana-3/fill-facings/turnarounds/`) in 8 runs each. The candidates are the 32 sheets each arm drew on its first pass. Retries made 50 sheets on the default and 49 on Nano Banana 3; of those, 39 and 30 passed. Cost per passing candidate is the spend of the kept runs' sheet calls (50 on the default, $1.892; 49 on Nano Banana 3, $4.679) over all passing sheets. Each arm's `spend.jsonl` also settles calls of runs that were not kept: 2 default sheet calls ($0.059) of an interrupted first attempt at lamplighter eight-1 (22:47–22:49 UTC), redone from the start at 23:02, and 6 Nano Banana 3 sheet calls ($0.555) of the aborted courier eight-2 attempt (00:28–00:34 UTC). With them the ledgers settle 52 default sheet calls ($1.951) and 55 Nano Banana 3 ones ($5.234). One kept Nano Banana 3 call, the no-image call in courier eight-1, carries no request ID, and its cost ($0.0897) is the route's estimate, not a gateway figure.
- **How `sheet` failed.** The default's failures were mostly sheets that drew 5 figures for 6 cells (5) and never sliced. Nano Banana 3's were strips failing `footprint-drift` (9) or `edge-halo` (3). On both arms, some second-pass sheets were refused by `write-families` as a duplicate family (5 on the default, 4 on Nano Banana 3); that is a step of the bench, not of the model. Two Nano Banana 3 sheet calls returned no image (finish reason `length`). One stopped the bench, and its run, courier eight-2, was redone from the start.
- **Holds.** Nano Banana 3 sheet calls settled above their route's estimate, and the bench acknowledged 31 holds (recorded once each in the arm's results; the redone courier eight-2 run's file repeats 22 that earlier runs hold, because its restarted process had lost the list it had acknowledged, which the bench now keeps).
- **Turnaround subject set** (`scripts/turnaround-subject-set.ts`). Each arm drew the same 37 sources, `bench/nano-banana-3/turnaround-{default,nano-banana-3}/set.json`. The `turnaround:not-subject` check judged all 50 cases 3 times each, with full agreement on both sets. It found no false passes on either set, 1 false fail on the default's set and none on Nano Banana 3's (`turnaround-{default,nano-banana-3}-measure.txt`). So both models drew the sources as asked. The script records no cost or time for the sources.

Each script's header says how to re-measure.

The walk sheets re-judged with newer decision models (#870): [`rejudge/`](rejudge/README.md).

The best-against-best comparison that followed (#873), each model on its best settings: [`bench/best-vs-best/`](../best-vs-best/README.md#results).
