# Sample set: one of each kind, made with Assetgrove

A small Godot 4 project holding one finished asset of each kind Assetgrove makes, picked and handed off through one target profile ([`.assetgrove/profile.json`](.assetgrove/profile.json)) and checked to load in Godot and in Three.js. Every item is synthetic and neutral, and each one's records sit beside it: its provenance, its card, its review record, and the library's [credits report](assets/source/credits.report.md).

| Item         | What it is                                                   | How it was made                                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `chime`      | A sound: a short two-note chime (`sfx`)                      | A WAV written by a script, [`sources/make-chime.py`](sources/make-chime.py), with no model; taken in by `stage-source` and declared `algorithmicMedia` ([spec](specs/chime.json)).                                 |
| `grass-dirt` | A tile set: a corner-16 terrain between grass and dirt       | The tiles pack's `tiles:terrain` kind on the gateway's image route ([spec](specs/grass-dirt.json)); handed off as a Godot TileSet.                                                                                 |
| `ball`       | A sprite strip: a four-frame bounce                          | A key pose generated as a still ([spec](specs/ball-still.json), [`refs/ball.png`](refs/ball.png)), then the strip as frame edits of it ([spec](specs/ball-bounce.json)); a SpriteFrames and the shared atlas page. |
| `crate`      | A static 3D prop (`.glb`)                                    | A front reference generated as a still ([spec](specs/crate-still.json)), then a `prop-3d` on Tripo ([spec](specs/crate.json)); imported in Godot through `godot:gltf`.                                             |
| `robot`      | A rigged, animated 3D character (`.glb`) with a looping walk | A front reference generated as a still ([spec](specs/robot-still.json)), then a `character-3d` on Tripo, rigged, with its walk clip ([spec](specs/robot.json)).                                                    |

Where things are:

- `assets/source/<item>/`: each item's media, `.provenance.json`, card (`.md`), `.review.json`, folder index and log.
- `assets/manifests/`: the manifest each item's hand-off wrote.
- `assets/atlas/`: the shared atlas page, as PNG and KTX2, and its index (`atlas-pack`).
- `assets/godot/`: the SpriteFrames and the TileSet Godot built.
- `specs/`, `refs/`, `sources/`: the requests, the reference images, and the script that writes the sound's source.

Every item's review is pending: picked, not approved. Its records name the operator that confirmed each pick under headless settings as `process:headless:local:assetgrove-owner:sample-set`. The records are signed and hashed as they were handed off, so that name stays until the set is next handed off, which records a neutral operator name instead.
