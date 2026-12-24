# 3D props

## A prop is oriented by its front reference, never rejected for facing

A bowl, a shrub or a fence panel has no face, so the character facing question would fail such props after their paid model call.

**The rule.** A prop's `model3d-facing` decision is shown the subject's approved front reference beside four yaw renders of the raw mesh. It asks which render shows that side, or `unclear`.

- The answer never fails a prop: the `facing` reason always passes.
- It turns the model only when the `prop-facing` check qualifies on the run's model ([bars](model-checks.md#model-backed-checks-advisory-at-01)). Otherwise, or on `unclear`, the route's `forward` holds.
- The run records the answer, its probability, whether it qualified, and the turn (`rotationDeg`) in `parameters.facing` and `output.facing` ([props-3d.md](../props-3d.md)).
- The character question is unchanged and still rejects.

**Measured** on `bench/prop-facing/`: 36 made-up props built in code, half with a clear front and half symmetric (right answer `unclear`). On `perplexity/pplx-decider-v1.2`, 3 repeats: no false passes or false fails, agreement 1.0. The set is easier than real candidates. A wrong answer turns a prop the wrong way rather than losing it, and the person sees the turntable before picking. `google/gemini-decision-2` also qualifies, with no false passes or false fails, at about 30 times the cost ([decision routes](../../bench/decision-routes/README.md)).

## A prop's fitted extents must each reach a fifth of their bound

A fence panel declared 2.4 × 1.8 × 0.1 m can come back from image-to-3D as a crate. The uniform fit meets only the depth, so the model is 6% of its width and 5% of its height, and a plain `bounds` check passes it.

**The rule.** A `bounds` box also fails a candidate when any fitted extent is under `MIN_BOUNDS_SHARE`, 20%, of its bound (`src/model3d/core-checks.ts`). The reason names each such axis, its size, its share and its bound. A `heightM` spec has no shape to hold, so it is unchanged.

**Measured** with 5 models of a flat garden gate on the default `model3d` route: all came back flat, with smallest fitted shares of 71% to 91%. The crate's is 5–6%. 20% sits near the geometric middle, about 3.5× from each side.

## A flat subject is sent its whole lock

The `model3d` route gets every approved lock view of a flat subject, as for any prop. Tripo's `multiview_to_model` takes the front and back. No Tripo option sets a model's thickness.

**Measured** with 2 candidates per input, on a gate panel and a sign. A candidate is shape-correct when the fitted-extent floor of the previous rule passes it.

| Input                                                  | Shape-correct |
| ------------------------------------------------------ | ------------- |
| `lock`: every lock view                                | 4 of 4        |
| `front`: the front view alone                          | 3 of 4        |
| `edges`: the lock views plus drawn edge-on side strips | 4 of 4        |

`lock` and `edges` tie, and `edges` adds an input the product would have to draw, so the lock is sent as is.
