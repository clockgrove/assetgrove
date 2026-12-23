# Check a spoken line

Call `checkSpeech` separately on an English WAV master. Generation never runs it. Only `pass` means the words matched. A human still decides whether to use the clip.

```ts
import { checkSpeech } from "@clockgrove/assetgrove/speech-check";
import { readFile } from "node:fs/promises";

const result = await checkSpeech({
  wav: await readFile("line.wav"),
  script: "Open the blue door",
  vocabulary: ["open", "close", "the", "blue", "red", "door", "gate"],
});
console.log(result.status, result.transcript, result.edits, result.costUsd);
```

## Reading a result

A `mismatch` lists ordered edits. A missing word has `expected`, an added word has `heard`, and a changed word has both. Silence, steady tones, empty recognition and a model reporting indistinct speech give `unclear`. A recognizer can still mistake noise for words.

English numbers expand to words before alignment. The CMU dictionary matches pronunciations such as Jon and John or gray and grey. For a name outside the dictionary, pass a lowercase spelling map such as `aliases: { zayr: "zare" }`. Use at most 256 expanded words, 4096 characters and 12 characters per number. The clip limit is 30 seconds and 32 MiB.

## Choosing a recognizer

Local recognition costs $0. Give SoundSwallower a vocabulary of 2–512 English dictionary words using letters only. Include plausible alternatives across the project. Restricting the vocabulary to the expected words can hide errors. The local model cannot hear words outside its grammar.

To send audio to Gemini 2.5 Flash Lite, replace `vocabulary` with `route: "gateway", maxCostUsd: 0.01`. Configure a paid `vercel-ai-gateway` provider and its limit in [settings](settings.md), or name its settings ID with `provider`. The request sends mono samples without the script or WAV metadata. Each check reserves $0.01 against the run cap and ledger. When no receipt arrives, the full reservation counts. Check `estimated` before treating `costUsd` as a receipt.

## Local measurement

Each of four lines has three synthetic performances. Each clip is checked against its words and one altered script. A false pass accepts the altered script. A false alarm rejects the matching script, including an unclear result.

| Style           | False passes | False alarms |
| --------------- | -----------: | -----------: |
| Normal          |     0/4 (0%) |    3/4 (75%) |
| Whisper         |     0/4 (0%) |    2/4 (50%) |
| Simulated shout |     0/4 (0%) |   4/4 (100%) |
| Overall         |    0/12 (0%) |   9/12 (75%) |

Local is the provisional default. It let no wrong script through in this small set, but rejected most correct ones. Review failures by ear. The paid relay was unavailable, so these results cannot establish which model is better.

## Reproduce

Install eSpeak NG separately. The benchmark uses its US English voice, whisper variant and a simulated shout with a rough voice, raised pitch, emphasis, speed and gain. These are synthetic stress tests. Human performance and an open vocabulary may give different rates.

```sh
npm install --ignore-scripts --prefix "$TMPDIR/voice" espeak-ng@1.0.2
export ESPEAK_MODULE="$TMPDIR/voice/node_modules/espeak-ng/dist/espeak-ng.js"
node scripts/speech-check.ts
```

The script lists the pairs and pools their words into one vocabulary. With a Pendulum relay, state directory and Gateway key, add `--paid` for the same pairs with a $0.12 total cap. Prefer fewer false passes, then fewer false alarms.
