# Nano Banana 3 for lookdev and turnaround (#1015)

`lookdev` and `turnaround` still default to `openai/gpt-image-2`; #914 never measured them. This bench runs each operation once, three arms on the same 12 neutral subjects, one candidate per subject and arm:

- `default`: `openai/gpt-image-2`, the default route (`high`, 1024x1024, opaque, PNG).
- `nb3`: `google/gemini-nano-banana-3` as a `settings.routes` entry would route it (1:1 at 1K, thinking level unset).
- `nb3-low`: the same route with `providerOptions.google.thinkingConfig.thinkingLevel: "low"`, recorded as sent in each call's `settings`.

`node scripts/nb3-lookdev-turnaround.ts <lookdev|turnaround> [generate|check|graded|report|all]` re-runs it. Each step resumes from `results.json`. Every paid call reserved against the bench's cap and ledger (`openBench` in `scripts/best-vs-best-lib.ts`). Image calls ran one at a time, the three arms in turn for each subject. The ledger settled $8.032 for the whole bench: image calls, checks and head-to-heads.

## Subjects and checks

- **`lookdev`** ([`lookdev/`](lookdev/)). The subjects are 12 creatures drawn in code: three body shapes, each with four sets of identity markings (bands, socks, masks, stripes, spots, blazes, tips).
  - Each has a reference view with outlines and markings (`inputs/<subject>-reference.png`).
  - Each has a stand-in for a flat-lit render of its 3D model (`inputs/<subject>-render.png`): other proportions, one flat coat colour, eyes and nose, no markings.
  - The restyle sends the product's own request (`restylePrompt`, side view), then the render, then the reference.
  - The check is the product's `lookdev-markings`. First the restyle is registered onto the render and cut to the figure (`register`, `figureCrop`). One box call on the check's route (`google/gemini-3-flash`, low thinking) gets the reference and that cut. Then one `lookdev-marking` decision is made per marking (`perplexity/pplx-decider-v1.2`).
  - A candidate passes as `markingsReason` passes it. In the product this check is advisory: it has no stability entry. The bench still counts its verdict.
- **`turnaround`** ([`turnaround/`](turnaround/)). The subjects are the 12 subject-alone 2x2 subjects of the committed `turnaround-subject` set (`test/fixtures/turnaround-subject/`).
  - Each subject's two photos are the front and three-quarter cells of its committed sheet, at 512 px.
  - The request is the product's `turnaroundPrompt`.
  - The checks are the ones `runTurnaround` applies, through `applyStability`: the cell cut and matte, one `turnaround-subject` decision per view, and `output-settings`.

Each candidate is `<subject>-<arm>.png`. `results.json` holds, for each candidate:

- each call's model, settings, cost and time;
- each check's verdict and reasons;
- each graded head-to-head.

`table.md` is the report.

- **Time** is the image call's own wall-clock time. Checks and judges are not timed.
- **Cost per pass** is the arm's image spend over its passing candidates.
- **Head-to-head.** #987's graded head-to-head runs on `perplexity/pplx-decider-v1.2`, in both orders, for each pair of arms on each subject. The judge first sees the reference and the render (lookdev), or the photos (turnaround).
- **Margin.** There is one candidate per subject and arm, so the margin cannot be measured here. It borrows #987's pooled margin of one step, as #987's tests 1, 3 and 5 did.
- **Forced.** A pair counts for an arm when both orders lean its way at all.

## Results

### lookdev

| Arm       | Passes | Image spend | Cost per pass | Mean time per call | Total time | Markings kept |
| --------- | ------ | ----------- | ------------- | ------------------ | ---------- | ------------- |
| `default` | 11/12  | $2.755      | $0.250        | 82.6 s             | 16.5 min   | 46/47         |
| `nb3`     | 11/12  | $0.700      | $0.064        | 16.4 s             | 3.3 min    | 60/61         |
| `nb3-low` | 12/12  | $0.514      | $0.043        | 9.9 s              | 2.0 min    | 52/52         |

- **Misses.** `long-3` on both `default` and `nb3`: the dark ear tips judged drifted (p 0.55).
- **Unjudged pass.** `fox-1` on `default` passes with no marking judged: its box call named none. That is the product's verdict ("not measured" passes). Counting it a miss leaves `default` at 10/12.

| Pair                  | Wins (first / second) | Ties | Forced (first / second / split) |
| --------------------- | --------------------- | ---- | ------------------------------- |
| `default` v `nb3`     | 0 / 0                 | 12   | 9 / 1 / 2                       |
| `default` v `nb3-low` | 0 / 0                 | 12   | 11 / 0 / 1                      |
| `nb3` v `nb3-low`     | 0 / 0                 | 12   | 4 / 2 / 6                       |

### turnaround

| Arm       | Passes | Image spend | Cost per pass | Mean time per call | Total time | `turnaround-subject` |
| --------- | ------ | ----------- | ------------- | ------------------ | ---------- | -------------------- |
| `default` | 11/12  | $2.752      | $0.250        | 90.2 s             | 18.0 min   | 12/12                |
| `nb3`     | 11/12  | $0.649      | $0.059        | 15.8 s             | 3.2 min    | 12/12                |
| `nb3-low` | 11/12  | $0.520      | $0.047        | 10.9 s             | 2.2 min    | 12/12                |

Every miss was the cell and matte check:

- `fox` on `default` and on `nb3-low`: background colour inside the figure.
- `wheelbarrow` on `nb3`: the side figure touches its cell's edge.

| Pair                  | Wins (first / second) | Ties | Forced (first / second / split) |
| --------------------- | --------------------- | ---- | ------------------------------- |
| `default` v `nb3`     | 1 / 0                 | 11   | 5 / 2 / 5                       |
| `default` v `nb3-low` | 0 / 0                 | 12   | 7 / 2 / 3                       |
| `nb3` v `nb3-low`     | 0 / 0                 | 12   | 1 / 3 / 8                       |

## Limits

- **Lookdev is a stand-in.** It judges one restyle of a code-drawn render, not a lit render of a re-projected 3D model, and the references are flat drawings.
- **Turnaround photos are drawings.** They are cells of `gpt-image-2`'s own drawings, from #627.
- **Margin.** It is borrowed, not measured on these operations.
- **Sample size.** With 12 subjects, one pass is 8 points.
