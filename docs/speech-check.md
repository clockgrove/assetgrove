# Check a spoken line

Call `checkSpeech` separately on an English WAV master. Generation never runs it. Only `pass` means the words matched. A human still decides whether to use the clip.

```ts
import { checkSpeech } from "@clockgrove/assetgrove/speech-check";
import { readFile } from "node:fs/promises";

const result = await checkSpeech({
  wav: await readFile("line.wav"),
  script: "Open the blue door",
});
console.log(result.status, result.transcript, result.edits, result.costUsd);
```

## Reading a result

A paid `mismatch` gives the model’s short `reason` alongside the transcript as heard. A local `mismatch` lists ordered edits. A missing word has `expected`, an added word has `heard`, and a changed word has both. Silence, steady tones, empty recognition, local recognition warnings and a model reporting indistinct speech give `unclear`. A recognizer can still mistake noise for words.

Locally, English numbers expand to words before alignment. The CMU dictionary matches pronunciations such as Jon and John or gray and grey. A compound can be heard as one word or several, such as fieldstone and field stone. For a name outside the dictionary, pass a lowercase spelling map such as `aliases: { zayr: "zare" }`. Local comparison accepts up to 256 expanded words and 12 characters per number. Both routes accept up to 4096 script characters. The clip limit is 30 seconds and 32 MiB.

## Choosing a recognizer

Local recognition is the default and costs $0. Install both optional peers and download Parakeet once (673 MB). Checks load the model on demand and keep the audio on your machine.

```sh
npm install @clockgrove/groveconvert@^1.11.3 sherpa-onnx-node@^2.0.4
node --input-type=module -e 'import { installSpeechModel } from "@clockgrove/groveconvert/media"; await installSpeechModel({ model: "parakeet-tdt-0.6b-v3", modelsDir: "models" })'
```

Pass `modelsDir` to use another installation folder. The default is `models` under the working directory.

### Paid checks

To send **both the script and recording** to `google/gemini-3.8-flash`, add `route: "gateway", maxCostUsd: 0.03`. Configure a paid `vercel-ai-gateway` provider and its limit in [settings](settings.md), or name its settings ID with `provider`. Make uses the same model with its own context. One call sends a mono WAV without metadata and the script as quoted data. The model transcribes by ear before comparing every word in order. A natural pronunciation of an invented name can pass with a different spelling. Another name or number and changed, missing, extra or repeated words fail. Cut-off, malformed and indistinct answers give `unclear`.

### Reservation

The gateway route reserves against the run cap and ledger. Without a receipt, it charges the full reservation and sets `estimated`. Make checks the same ceiling against `capUsd`. Replacement providers must respect it.

Both packages allow 512 tokens for fixed instructions and framing, one per UTF-8 byte of the JSON-quoted script (angle brackets escaped), and [32 audio tokens per started second](https://ai.google.dev/gemini-api/docs/audio#technical-details). Reserve all 2048 output tokens, including thinking at low reasoning. [Gemini 3.8 Flash standard prices](https://aistudio.google.com/docs/pricing#gemini-3.8-flash) per million tokens are $0.75 input and $3.75 output through December 31, 2026, then $1.50 and $7.50 from January 1, 2027 UTC. Round the total up to whole microdollars. One second of “Go” reserves $0.008091, then $0.016182.

## Paid measurement

[Issue #1695](https://github.com/clockgrove/assetgrove/issues/1695) reports December 29, 2026 measurements with Gemini 3.8 Flash TTS through Vercel AI Gateway. The first run refused 0/28 right lines and passed 0/20 wrong ones. Two more runs with new lines and a second voice refused 1/88 right lines (1.1%) and passed 0/80 wrong ones. Errors tested included Hester for Hesper, another number, missing “not” or a surname, and repeated speech. The shipped prompt is worded slightly differently and can also answer unclear. Run once on the same 84 recordings, it refused 0/44 right lines and passed 0/40 wrong ones. These synthetic results do not establish accuracy for human voices.

## Local measurement

The 23 December reference measurement in [issue #1377](https://github.com/clockgrove/assetgrove/issues/1377) used two sets. Each has four lines, each performed normally, whispered and with a simulated shout. A false pass accepts the altered script. A false alarm rejects the matching script, including an unclear result. Each clip contributes one comparison to each rate.

| Parakeet v3, 23 December 2026 | False passes | False alarms |
| ----------------------------- | -----------: | -----------: |
| Short lines                   |    0/12 (0%) |    0/12 (0%) |
| Longer lines                  |    0/12 (0%) | 2/12 (16.7%) |
| Combined                      |    0/24 (0%) |  2/24 (8.3%) |

Both false alarms came from hearing “ferryman” as another word. The longer set changes sunset to sunrise, changes 27 to 26, drops “old” from Margaret’s line and drops “not” from the warning. These small synthetic sets cannot establish accuracy for human voices.

### Run with the benchmark below

Using GroveConvert 1.5.0, sherpa-onnx-node 2.0.4 and eSpeak NG 1.0.2, the local check rejected more correct lines than in the reference measurement. It adds 300 ms of silence at each end to help the voice detector find the first word. Some opening words were still lost. Review rejected clips by ear.

| Set          | False passes | False alarms |
| ------------ | -----------: | -----------: |
| Short lines  |    0/12 (0%) | 5/12 (41.7%) |
| Longer lines |    0/12 (0%) | 4/12 (33.3%) |
| Combined     |    0/24 (0%) | 9/24 (37.5%) |

Across both sets, false alarms affected 2/8 normal readings, 6/8 whispers and 1/8 simulated shouts.

## Reproduce

After local setup, install eSpeak NG separately. The benchmark uses its US English voice, whisper variant and a simulated shout with a rough voice, raised pitch, emphasis, speed and gain.

```sh
npm install --ignore-scripts --prefix "$TMPDIR/voice" espeak-ng@1.0.2
export ESPEAK_MODULE="$TMPDIR/voice/node_modules/espeak-ng/dist/espeak-ng.js"
node scripts/speech-check.ts
```

Use `--models=PATH` for another model folder. The script reports each style and totals each set separately. For a paid run, set the configured `vercel-ai-gateway` provider’s `baseURL` to the Pendulum relay URL (`PENDULUM_GATEWAY_URL`) plus `/v4/ai`. The paid eSpeak smoke test uses three short invented-name lines with `--paid` or three longer ones with `--paid --longer`. Each normal reading gets separate matching and altered script calls (six calls per set). Developer limits and open holds apply, with an additional $0.12 cap per run.
