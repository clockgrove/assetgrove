# Sound effects, ambience and music

Read this to make, bring in or edit a sound. `stage`'s options are in [images.md](images.md#stage). Options as `--help` prints them; the "MCP tool" line gives the tool and its arguments.

## Before the first sound

- **Loudness.** The profile's `audio.loudness` has no default, so sound is refused at plan until the person chooses it. Ask the `audioQuestions` that `init` returned. EBU R 128's reference, -23 LUFS and -1 dBTP, is a sound suggestion: `{"target": -23, "tolerance": 1, "truePeakCeiling": -1, "encoderHeadroom": 1}`.
- **A provider.** The `audio` role's routes call OpenAI Sound through Codex (a paid ChatGPT plan, no API key, [setup](https://github.com/clockgrove/assetgrove/blob/main/docs/settings.md#codex-sound)), Stability (`STABILITY_API_KEY`) or ElevenLabs (`ELEVENLABS_API_KEY`, with its SDK `@elevenlabs/elevenlabs-js` installed beside Assetgrove; a free tier is refused). With more than one configured, the person sets `roles.audio` in the settings. See [audio routes](https://github.com/clockgrove/assetgrove/blob/main/docs/settings.md#audio-routes).

## Make one

| Kind | Spec |
| --- | --- |
| `sfx` | `{"kind": "sfx", "assetId": "coin", "brief": "a bright coin pickup", "maxDurationS": 1}`; at most 30 s |
| `ambience` | `{"kind": "ambience", "assetId": "forest", "brief": "a calm forest at dusk", "loopS": 20}` |
| `music` | `{"kind": "music", "assetId": "theme", "brief": "a gentle village theme", "form": "track", "durationS": 60}`; for a loop, `"loop": {"bpm": 90, "bars": 8, "beatsPerBar": 4}` in place of `durationS` |

Add `animationFamily` when the profile's file layout names it, as the sprite presets do. For several takes of one effect, give each a `subject` and `variant`, and the id `<subject>-NN`: `coin-01`, `coin-02`.

Then `stage`: dry-run, tell them the cost, run, send each `previews` sound so they can play it, `pick`. Each candidate is a WAV master checked for loudness, true peak and, where the spec declares a loop, its loop points.

`stage-source` makes a sound they already have into a master, free ([own-files.md](own-files.md)). `audit <folder> --checks loudness` checks that the takes of one effect match, free ([library.md](library.md)). The formats the game receives (`wav`, `vorbis`, `opus`, `aac`) are the profile's `audio.delivery`. See [audio](https://github.com/clockgrove/assetgrove/blob/main/docs/audio.md).

## What Codex Sound can do

It follows long, detailed directions. Write a brief as you would direct a performer or a sound recordist. These show the range and aren't templates:

| To get | Say, for example |
| --- | --- |
| One clean effect | "a heavy iron latch drops into place, one dull clunk, close and dry" |
| A sequence | "a match scrapes, flares, then a wick catches and settles", with each part in `timedSections` (`{"start": 0, "end": 1, "description": "a match scrapes"}`, in seconds); they must not overlap |
| A place that loops | `ambience`: "a harbour before dawn, ropes creaking, one gull far off, no music or voices" |
| Many sources at once | "a market heard from a doorway: a knife on a board close on the right, crates stacked further off, a cart passing behind" |
| Movement | "a cart starts hard in the left channel and rolls across to the right, fading behind" |
| A creature that speaks | in `delivery`: "a tiny lizard with a puffed throat, chirps between words, a dry hiss at the end" ([speech](https://github.com/clockgrove/assetgrove/blob/main/docs/audio.md#direct-a-creature)) |
| Music | "a slow waltz on a worn-out music box, two notes missing" |

- Describe each source by its material, weight, distance and pace. Name what must not be heard.
- For width or movement, set the kind's channels to `"stereo"` and name the left and right channels.
- `audioGuidance` runs from 0 to 5. Raise it when a take ignores the directions. Takes vary, so compare two.
- If Sound blocks a request, stop. Never reword it to get past the block.
- To turn one recording or voice into a group, or make many variations free, use a [voice group](https://github.com/clockgrove/assetgrove/blob/main/docs/audio.md#swarms-and-crowds).

## Commands

### `edit-track`

```text
edit-track --track <master.wav> --bible <BIBLE.md> --profile <profile.json> [--extend <s>] [--intro <s>] [--regenerate <M:SS-M:SS>] [--remove-stem <stem>] [--add-stem <stem>] [--swap-stem <stem> --with <stem>] [--candidates 1] [--cap <usd>] [--runs .assetgrove/runs] [--work-item <label>] [--provider-script <module>] [--round 1] [--dry-run] [--json]
```

Stages one edit of a picked Lyria master as `stage` does; `pick` its candidates.

MCP tool: `edit_track`, arguments `track`, `bible`, `profile`, `extend`, `intro`, `regenerate`, `removeStem`, `addStem`, `swapStem`, `with`, `candidates`, `cap`, `runs`, `workItem`, `round`.

### `scene`

```text
scene --file <scene.json> --profile <profile.json> --out <new-directory> [--json]
```

Mix listed speech, effects and beds locally. See the [scene format](https://github.com/clockgrove/assetgrove/blob/main/docs/audio.md#scenes). Return the timed transcript and report missing labels to the person.
