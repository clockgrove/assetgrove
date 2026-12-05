# Demo Garden: the launch guide's synthetic example

The files the [launch guide](../../launch-guide.md) uses. Demo Garden, its assets, artist and URLs are synthetic; `example.test` resolves nowhere.

| File                    | What                                                                                                                                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profile-fragment.json` | The profile fields the guide changes from `init`'s. They set a pixel-art style, a 32 px frame and media inside the Godot project. They also set a manifest recording each asset's source type and origin, and the `godot:sprite-frames` hand-off. |
| `fern.json`             | The spec of `fern`, an AI-generated still.                                                                                                                                                                                                        |
| `mole-walk.json`        | The spec of `mole`'s walk, drawn by a person in Aseprite.                                                                                                                                                                                         |
| `beetle.origin.json`    | The origin record of `beetle`, a third-party sheet under CC BY 4.0.                                                                                                                                                                               |

Copy each top-level field of `profile-fragment.json` over the `.assetgrove/profile.json` that `init` writes, keeping `format`, `values` and `review`. `init`'s manifest template labels every asset `generated` by `assetgrove`. The fragment's `source` block records the resolved IPTC digital source type and any supplier origin record instead.
