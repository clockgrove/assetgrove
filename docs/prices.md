# Default route prices

`init` (`prices`) and `settings show` (`prices`) list each core adapter's default routes with their list price per unit, with no settings file and no key, and call no provider. They read core's route table (`src/prices.ts`), the same table `estimate` and every dry run forecast from; a test checks this table against it.

- `usd`: the list price of one unit at the route's `quality` and `size` with `references` reference images (none, unless the operation's plan always sends some) and no prompt. On a Gemini route (`google/gemini-nano-banana-3`), its size tier's image price, without thinking; an `edit` has no size and is priced at 1K.
- `reservationUsd`: what one call reserves, the worst case the estimates use: the route's own estimate, or, for `lookdev`, the forecast at the flat render and three references a restyle sends.
- `listedOn`: the date the prices were listed.
- `callsPerRun`, `runUsd`: on `turnaround`, the calls and forecast total of one run at its default 3 candidates (3 sheets, 12 subject decisions and 3 vision reads).

For [OpenAI images](models.md#openai-image-models), `usd` uses the output-token bound for the selected quality. The high-quality bound covers the $0.0528–0.0529 measured for a 1024×1024 cut-out.

<!-- prices:start -->
| Route                | Provider            | Model                                | Unit            | USD      | Quality | Size      | References | Reservation | Calls per run | Run USD  | Listed on  |
| -------------------- | ------------------- | ------------------------------------ | --------------- | -------- | ------- | --------- | ---------- | ----------- | ------------- | -------- | ---------- |
| `still`              | `vercel-ai-gateway` | `google/gemini-nano-banana-3`        | 1024x1024 image | 0.0336   |         | 1024x1024 | 0          | 0.130848    |               |          | 2026-12-09 |
| `edit`               | `vercel-ai-gateway` | `google/gemini-nano-banana-3`        | image           | 0.0336   |         |           | 0          | 0.130848    |               |          | 2026-12-09 |
| `sheet`              | `vercel-ai-gateway` | `google/gemini-nano-banana-3`        | 1536x1024 image | 0.0504   |         | 1536x1024 | 0          | 0.147648    |               |          | 2026-12-09 |
| `compare`            | `vercel-ai-gateway` | `anthropic/claude-opus-5.6`          | call            | 0.02     |         |           |            | 0.02        |               |          | 2027-01-01 |
| `vision`             | `vercel-ai-gateway` | `google/gemini-3-flash`              | call            | 0.032    |         |           |            | 0.032       |               |          | 2026-12-04 |
| `identity`           | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `prompt-policy`      | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `brief-policy`       | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `reference-view`     | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `model3d-facing`     | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `lookdev-marking`    | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `bible-staleness`    | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `motion-template`    | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `cutout`             | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `landmark`           | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `handedness`         | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `sheet-blob`         | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `style-verdict`      | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `brief-clamp`        | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `ui-asset`           | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `map-flicker`        | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `clip-map`           | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `puppet-facing`      | `vercel-ai-gateway` | `google/gemini-decision-2`           | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-12-31 |
| `puppet-joints`      | `vercel-ai-gateway` | `anthropic/claude-opus-5.6`          | call            | 0.45     |         |           |            | 0.45        |               |          | 2027-01-01 |
| `puppet-paint`       | `vercel-ai-gateway` | `openai/gpt-image-2.6-sunburst`      | 1536x1024 image | 0.1028   | high    | 1536x1024 | 1          | 0.14376     |               |          | 2026-12-27 |
| `identity-cast`      | `vercel-ai-gateway` | `openai/gpt-6.1-terra`               | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-11 |
| `identity-check`     | `vercel-ai-gateway` | `openai/gpt-6.1-terra`               | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-11 |
| `flicker`            | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `turnaround`         | `vercel-ai-gateway` | `google/gemini-nano-banana-3`        | 2048x2048 image | 0.0504   |         | 2048x2048 | 0          | 0.147648    | 18            | 0.550944 | 2026-12-09 |
| `turnaround-subject` | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `lookdev`            | `vercel-ai-gateway` | `google/gemini-nano-banana-3`        | 1024x1024 image | 0.0336   |         | 1024x1024 | 0          | 0.114048    |               |          | 2026-12-09 |
| `lookdev-locate`     | `vercel-ai-gateway` | `google/gemini-3-flash`              | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-12-04 |
| `lookdev-groom`      | `vercel-ai-gateway` | `google/gemini-3-flash`              | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-12-04 |
| `lookdev-markings`   | `vercel-ai-gateway` | `google/gemini-3-flash`              | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-12-04 |
| `holes`              | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `fix-scale`          | `vercel-ai-gateway` | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `compiler`           | `vercel-ai-gateway` | `google/gemini-3-flash`              | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-12-04 |
| `material-qa`        | `vercel-ai-gateway` | `google/gemini-3-flash`              | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-12-04 |
| `video`              | `vercel-ai-gateway` | `klingai/kling-v2.6-i2v`             | clip            | 0.35     |         |           |            | 0.35        |               |          | 2026-12-04 |
| `still`              | `openrouter`        | `google/gemini-nano-banana-3`        | 1024x1024 image | 0.0336   |         | 1024x1024 | 0          | 0.130848    |               |          | 2026-12-09 |
| `edit`               | `openrouter`        | `google/gemini-nano-banana-3`        | image           | 0.0336   |         |           | 0          | 0.130848    |               |          | 2026-12-09 |
| `sheet`              | `openrouter`        | `google/gemini-nano-banana-3`        | 1536x1024 image | 0.0504   |         | 1536x1024 | 0          | 0.147648    |               |          | 2026-12-09 |
| `compare`            | `openrouter`        | `anthropic/claude-opus-5.6`          | call            | 0.02     |         |           |            | 0.02        |               |          | 2027-01-01 |
| `vision`             | `openrouter`        | `google/gemini-3-flash-preview`      | call            | 0.032    |         |           |            | 0.032       |               |          | 2026-12-16 |
| `identity`           | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `prompt-policy`      | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `brief-policy`       | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `reference-view`     | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `model3d-facing`     | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `lookdev-marking`    | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `bible-staleness`    | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `motion-template`    | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `cutout`             | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `landmark`           | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `handedness`         | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `sheet-blob`         | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `style-verdict`      | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `brief-clamp`        | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `ui-asset`           | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `map-flicker`        | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `clip-map`           | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `puppet-facing`      | `openrouter`        | `google/gemini-decision-2`           | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-12-31 |
| `puppet-joints`      | `openrouter`        | `anthropic/claude-opus-5.6`          | call            | 0.45     |         |           |            | 0.45        |               |          | 2027-01-01 |
| `puppet-paint`       | `openrouter`        | `openai/gpt-image-2.6-sunburst`      | 1536x1024 image | 0.3728   |         | 1536x1024 | 1          | 0.41376     |               |          | 2026-12-27 |
| `identity-cast`      | `openrouter`        | `openai/gpt-6.1-terra`               | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-11 |
| `identity-check`     | `openrouter`        | `openai/gpt-6.1-terra`               | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-11 |
| `flicker`            | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `turnaround`         | `openrouter`        | `google/gemini-nano-banana-3`        | 2048x2048 image | 0.0504   |         | 2048x2048 | 0          | 0.147648    | 18            | 0.550944 | 2026-12-09 |
| `turnaround-subject` | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `lookdev`            | `openrouter`        | `google/gemini-nano-banana-3`        | 1024x1024 image | 0.0336   |         | 1024x1024 | 0          | 0.114048    |               |          | 2026-12-09 |
| `lookdev-locate`     | `openrouter`        | `google/gemini-3-flash-preview`      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-12-16 |
| `lookdev-groom`      | `openrouter`        | `google/gemini-3-flash-preview`      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-12-16 |
| `lookdev-markings`   | `openrouter`        | `google/gemini-3-flash-preview`      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-12-16 |
| `holes`              | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `fix-scale`          | `openrouter`        | `perplexity/pplx-decider-v1.2`       | call            | 0.001    |         |           |            | 0.001       |               |          | 2026-11-08 |
| `compiler`           | `openrouter`        | `google/gemini-3-flash-preview`      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-12-16 |
| `material-qa`        | `openrouter`        | `google/gemini-3-flash-preview`      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-12-16 |
| `audio`              | `openrouter`        | `bytedance-seed/seed-audio-1-0`      | generation      | 0.3      |         |           |            | 0.3         |               |          | 2026-12-16 |
| `still`              | `cloudflare`        | `google/nano-banana-3`               | 1024x1024 image | 0.0336   |         | 1024x1024 | 0          | 0.130848    |               |          | 2026-12-22 |
| `edit`               | `cloudflare`        | `google/nano-banana-3`               | image           | 0.0336   |         |           | 0          | 0.130848    |               |          | 2026-12-22 |
| `sheet`              | `cloudflare`        | `google/nano-banana-3`               | 1536x1024 image | 0.0504   |         | 1536x1024 | 0          | 0.147648    |               |          | 2026-12-22 |
| `puppet-paint`       | `cloudflare`        | `google/nano-banana-3`               | 1536x1024 image | 0.0504   |         | 1536x1024 | 0          | 0.125808    |               |          | 2026-12-22 |
| `turnaround`         | `cloudflare`        | `google/nano-banana-3`               | 2048x2048 image | 0.0504   |         | 2048x2048 | 0          | 0.147648    | 18            | 1.659072 | 2026-12-22 |
| `lookdev`            | `cloudflare`        | `google/nano-banana-3`               | 1024x1024 image | 0.0336   |         | 1024x1024 | 0          | 0.114048    |               |          | 2026-12-22 |
| `audio`              | `cloudflare`        | `elevenlabs/eleven-text-to-sound-v3` | generation      | 0.06     |         |           |            | 0.06        |               |          | 2026-12-22 |
| `video`              | `cloudflare`        | `klingai/kling-v4`                   | clip            | 0.785    |         |           |            | 0.785       |               |          | 2026-12-22 |
| `vision`             | `cloudflare`        | `openai/gpt-6-luna`                  | call            | 0.4      |         |           |            | 0.4         |               |          | 2026-12-27 |
| `compare`            | `cloudflare`        | `openai/gpt-6-luna`                  | call            | 0.4      |         |           |            | 0.4         |               |          | 2026-12-27 |
| `lookdev-locate`     | `cloudflare`        | `openai/gpt-6-luna`                  | call            | 0.4      |         |           |            | 0.4         |               |          | 2026-12-27 |
| `lookdev-groom`      | `cloudflare`        | `openai/gpt-6-luna`                  | call            | 0.4      |         |           |            | 0.4         |               |          | 2026-12-27 |
| `lookdev-markings`   | `cloudflare`        | `openai/gpt-6-luna`                  | call            | 0.4      |         |           |            | 0.4         |               |          | 2026-12-27 |
| `puppet-facing`      | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `puppet-joints`      | `cloudflare`        | `openai/gpt-6-luna`                  | call            | 0.4      |         |           |            | 0.4         |               |          | 2026-12-27 |
| `identity-cast`      | `cloudflare`        | `openai/gpt-6-luna`                  | call            | 0.4      |         |           |            | 0.4         |               |          | 2026-12-27 |
| `identity-check`     | `cloudflare`        | `openai/gpt-6-luna`                  | call            | 0.4      |         |           |            | 0.4         |               |          | 2026-12-27 |
| `material-qa`        | `cloudflare`        | `openai/gpt-6-luna`                  | call            | 0.4      |         |           |            | 0.4         |               |          | 2026-12-27 |
| `identity`           | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `flicker`            | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `holes`              | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `fix-scale`          | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `prompt-policy`      | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `brief-policy`       | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `reference-view`     | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `model3d-facing`     | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `lookdev-marking`    | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `bible-staleness`    | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `motion-template`    | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `cutout`             | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `landmark`           | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `handedness`         | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `sheet-blob`         | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `style-verdict`      | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `brief-clamp`        | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `ui-asset`           | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `map-flicker`        | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `clip-map`           | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `turnaround-subject` | `cloudflare`        | `typesafe/jev`                       | call            | 0.001344 |         |           |            | 0.001344    |               |          | 2026-12-22 |
| `compiler`           | `cloudflare`        | `openai/gpt-6-luna`                  | call            | 0.4      |         |           |            | 0.4         |               |          | 2026-12-27 |
| `compare`            | `anthropic`         | `claude-opus-5-6`                    | call            | 0.02     |         |           |            | 0.02        |               |          | 2027-01-01 |
| `vision`             | `anthropic`         | `claude-sonnet-5-5`                  | call            | 0.1      |         |           |            | 0.1         |               |          | 2026-11-14 |
| `identity`           | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `prompt-policy`      | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `brief-policy`       | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `reference-view`     | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `model3d-facing`     | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `lookdev-marking`    | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `bible-staleness`    | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `motion-template`    | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `cutout`             | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `landmark`           | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `handedness`         | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `sheet-blob`         | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `style-verdict`      | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `brief-clamp`        | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `ui-asset`           | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `map-flicker`        | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `clip-map`           | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `puppet-facing`      | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `puppet-joints`      | `anthropic`         | `claude-sonnet-5-5`                  | call            | 0.1      |         |           |            | 0.1         |               |          | 2026-11-14 |
| `identity-cast`      | `anthropic`         | `claude-sonnet-5-5`                  | call            | 0.1      |         |           |            | 0.1         |               |          | 2026-11-14 |
| `identity-check`     | `anthropic`         | `claude-sonnet-5-5`                  | call            | 0.1      |         |           |            | 0.1         |               |          | 2026-11-14 |
| `flicker`            | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `turnaround-subject` | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `lookdev-locate`     | `anthropic`         | `claude-sonnet-5-5`                  | call            | 0.1      |         |           |            | 0.1         |               |          | 2026-11-14 |
| `lookdev-groom`      | `anthropic`         | `claude-sonnet-5-5`                  | call            | 0.1      |         |           |            | 0.1         |               |          | 2026-11-14 |
| `lookdev-markings`   | `anthropic`         | `claude-sonnet-5-5`                  | call            | 0.1      |         |           |            | 0.1         |               |          | 2026-11-14 |
| `holes`              | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `fix-scale`          | `anthropic`         | `claude-haiku-5-5`                   | call            | 0.01     |         |           |            | 0.01        |               |          | 2026-11-14 |
| `compiler`           | `anthropic`         | `claude-sonnet-5-5`                  | call            | 0.1      |         |           |            | 0.1         |               |          | 2026-11-14 |
| `material-qa`        | `anthropic`         | `claude-sonnet-5-5`                  | call            | 0.1      |         |           |            | 0.1         |               |          | 2026-11-14 |
| `still`              | `openai`            | `gpt-image-2.6-sunburst`             | 1024x1024 image | 0.06     | high    | 1024x1024 | 0          | 0.30576     |               |          | 2026-12-27 |
| `edit`               | `openai`            | `gpt-image-2.6-sunburst`             | 1024x1024 image | 0.06     | high    | 1024x1024 | 0          | 0.30576     |               |          | 2026-12-27 |
| `sheet`              | `openai`            | `gpt-image-2.6-sunburst`             | 1536x1024 image | 0.09     | high    | 1536x1024 | 0          | 0.33576     |               |          | 2026-12-27 |
| `compare`            | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `vision`             | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `identity`           | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `prompt-policy`      | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `brief-policy`       | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `reference-view`     | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `model3d-facing`     | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `lookdev-marking`    | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `bible-staleness`    | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `motion-template`    | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `cutout`             | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `landmark`           | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `handedness`         | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `sheet-blob`         | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `style-verdict`      | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `brief-clamp`        | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `ui-asset`           | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `map-flicker`        | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `clip-map`           | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `puppet-facing`      | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `puppet-joints`      | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `puppet-paint`       | `openai`            | `gpt-image-2.6-sunburst`             | 1536x1024 image | 0.1028   | high    | 1536x1024 | 1          | 0.14376     |               |          | 2026-12-27 |
| `identity-cast`      | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `identity-check`     | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `flicker`            | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `turnaround`         | `openai`            | `gpt-image-2.6-sunburst`             | 1024x1024 image | 0.06     | high    | 1024x1024 | 0          | 0.30576     | 18            | 1.21728  | 2026-12-27 |
| `turnaround-subject` | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `lookdev`            | `openai`            | `gpt-image-2.6-sunburst`             | 1024x1024 image | 0.1112   | high    | 1024x1024 | 4          | 0.15216     |               |          | 2026-12-27 |
| `lookdev-locate`     | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `lookdev-groom`      | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `lookdev-markings`   | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `holes`              | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `fix-scale`          | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `compiler`           | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `material-qa`        | `openai`            | `gpt-6.1-terra`                      | call            | 0.02     |         |           |            | 0.02        |               |          | 2026-11-14 |
| `model3d`            | `tripo`             | `tripo/v3.1-20260211`                | call            | 0.4      |         |           |            | 0.4         |               |          | 2026-12-27 |
| `model3d`            | `tripo`             | `tripo/v3.5-20261108`                | call            | 0.4      |         |           |            | 0.4         |               |          | 2026-12-27 |
| `rig3d`              | `tripo`             | `tripo/animate-rig`                  | call            | 0.25     |         |           |            | 0.25        |               |          | 2026-12-27 |
| `clips3d`            | `tripo`             | `tripo/animate-retarget`             | clip            | 0.1      |         |           |            | 0.1         |               |          | 2026-12-27 |
| `audio`              | `stability`         | `stable-audio-2.5`                   | generation      | 0.08     |         |           |            | 0.08        |               |          | 2026-11-18 |
| `audio`              | `elevenlabs`        | `eleven_text_to_sound_v3`            | generation      | 0.06     |         |           |            | 0.06        |               |          | 2026-11-18 |
<!-- prices:end -->
