# Sounds: `godot:audio`

Read this to hand a sound effect, ambience loop or music off to Godot.

## Options

`godot:audio` hands off an `sfx`, `ambience` or `music` version whose media is a WAV; anything else exits 2.

```json
{ "preset": "godot:audio", "options": { "project": "game" } }
```

## Format

- **WAV is the default.** The delivered WAV is the picked master. A loop carries its loop points in the RIFF `smpl` chunk (start 0, end the loop length), which Godot reads with its default loop mode, Detect From WAV. The preset writes no WAV `.import`.
- **Godot compresses WAV lossily by default.** Its WAV importer applies QOA (`compress/mode`). Tell the person to pick PCM in the import dock when they want the master's exact samples.
- **Ogg on request.** `"format": "ogg"` delivers the Ogg Vorbis rendition (`quality` −1 to 10, default 5). It goes to `ogg` (`{assetId}` replaced; default beside the WAV). Its AI mark is in Vorbis comments, and its C2PA sidecar is `<stem>.c2pa`. Core still writes the WAV where the profile's layout says; only the Ogg must be inside the project. A new Ogg `.import` gets:
  - `loop` and `loop_offset` 0 for a loop, `loop=false` otherwise;
  - `bpm`, `beat_count` (bars × beats per bar) and `bar_beats` for a music loop;
  - any `import` options.

## Sets

- **Variant sets.** Each member (an `sfx` with `subject` and `variant`) joins one `AudioStreamRandomizer` per subject at `randomizer` (`{subject}` replaced; default `{subject}.tres` beside the stream). Godot replaces the member's stream or adds it at weight 1, keeps the others and their weights, orders them by path, and keeps the resource's UID.
- **Layer sets.** A picked stem edit of a music track (same frame count as its parent) joins one `AudioStreamSynchronized` per set at `layers` (`{root}` replaced; default `{root}.layers.tres` beside the root's stream): every member's stream (WAV, or Ogg with `format: "ogg"`), at 0 dB, in the hand-off's order (root first), UID kept. An existing file there that is not an `AudioStreamSynchronized` is refused, never overwritten.

## The check

It reads the WAV's `smpl` loop back. It exits 6, naming the file and setting, when the project's existing `.import` disagrees with the version. It compares an Ogg's `loop`, `loop_offset`, `bpm`, `beat_count` and `bar_beats`, and a WAV's `edit/loop_mode`, `edit/loop_begin` and `edit/loop_end`. Tell the person to fix that setting in Godot's import dock, or delete the `.import` and hand off again.
