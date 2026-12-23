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

A `mismatch` lists ordered edits. A missing word has `expected`, an added word has `heard`, and a changed word has both. Silence, steady tones, empty recognition, local recognition warnings and a model reporting indistinct speech give `unclear`. A recognizer can still mistake noise for words.

English numbers expand to words before alignment. The CMU dictionary matches pronunciations such as Jon and John or gray and grey. For a name outside the dictionary, pass a lowercase spelling map such as `aliases: { zayr: "zare" }`. Use at most 256 expanded words, 4096 characters and 12 characters per number. The clip limit is 30 seconds and 32 MiB.

## Choosing a recognizer

Local recognition is the default and costs $0. Install both optional peers and download Parakeet once (673 MB). Checks load the model on demand and keep the audio on your machine.

```sh
npm install @clockgrove/groveconvert@^1.5.0 sherpa-onnx-node@^2.0.4
node --input-type=module -e 'import { installSpeechModel } from "@clockgrove/groveconvert/media"; await installSpeechModel({ model: "parakeet-tdt-0.6b-v3", modelsDir: "models" })'
```

Pass `modelsDir` to use another installation folder. The default is `models` under the working directory.

### Paid checks

To send audio to Gemini 2.5 Flash Lite, add `route: "gateway", maxCostUsd: 0.01`. Configure a paid `vercel-ai-gateway` provider and its limit in [settings](settings.md), or name its settings ID with `provider`. The request sends mono samples without the script or WAV metadata. Each check reserves $0.01 against the run cap and ledger. When no receipt arrives, the full reservation counts. Check `estimated` before treating `costUsd` as a receipt.

## Local measurement

Each set has four lines, each performed normally, whispered and with a simulated shout. A false pass accepts the altered script. A false alarm rejects the matching script, including an unclear result. Each clip contributes one comparison to each rate.

| Parakeet v3, 23 December 2026 | False passes | False alarms |
| ----------------------------- | -----------: | -----------: |
| Short lines                   |    0/12 (0%) |    0/12 (0%) |
| Longer lines                  |    0/12 (0%) | 2/12 (16.7%) |
| Combined                      |    0/24 (0%) |  2/24 (8.3%) |

Both false alarms came from hearing “ferryman” as another word. The longer set changes sunset to sunrise, changes 27 to 26, drops “old” from Margaret’s line and drops “not” from the warning. These small synthetic sets cannot establish accuracy for human voices. Paid error rates are unmeasured.

## Reproduce

After local setup, install eSpeak NG separately. The benchmark uses its US English voice, whisper variant and a simulated shout with a rough voice, raised pitch, emphasis, speed and gain.

```sh
npm install --ignore-scripts --prefix "$TMPDIR/voice" espeak-ng@1.0.2
export ESPEAK_MODULE="$TMPDIR/voice/node_modules/espeak-ng/dist/espeak-ng.js"
node scripts/speech-check.ts
```

Use `--models=PATH` for another model folder. The script reports each style and totals each set separately. With a Pendulum relay, state directory and Gateway key, `--paid` runs the short set and `--paid --longer` runs the longer one. Each paid run has a $0.12 cap.
