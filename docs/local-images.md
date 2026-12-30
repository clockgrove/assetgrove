# Images marked local

Some images may be looked at and measured but never sent to a model: a photo of someone else's print, a film frame. Mark them `use: local` and Assetgrove keeps them away from every provider. Assetgrove records the statement and enforces it; it does not judge rights.

## Marking an image

In `BIBLE.md` ([bible format](../skills/assetgrove-art-direction/references/bible-format.md)), `use: local` goes on:

- an anchor, positive or negative;
- a `styleReferences` entry ([style references](style-references.md)); an entry whose anchor is local is local too;
- an identity lock, `identities.<subject>.use`, which marks its turnaround and every reference.

```yaml
anchors:
  positive:
    - { path: refs/print-photo.jpg, role: mood, subject: fox, use: local }
```

`local` is the only value; another is refused when the bible loads, exit 2 `invalid_input`. Unset, the image may be sent.

Every command sees the marks of its project's own bible (`.assetgrove/art-direction/BIBLE.md` of `--target`, else of the working directory's project), whether or not it is given that bible, and of any other bible it loads. A `styleReferences` entry naming a library asset marks that asset's file too.

A source image on the command line takes the suffix `#use=local`, alone or joined with `&` to a region or mask: `--sheet scan.png#use=local`, `--photo shot.jpg#xywh=10,10,200,200&use=local`. `bible anchor add --image print.jpg#use=local` lists the anchor with `use: local`.

## What happens

A command that would send a local image's pixels to a provider, as a reference, a source to edit or a style reference, exits 2 `invalid_input` in its plan step, before anything is reserved or confirmed. `error.localImages` names each image:

```json
{
  "path": "refs/print-photo.jpg",
  "sha256": "…",
  "use": "local",
  "from": {
    "bible": "/work/game/.assetgrove/art-direction/BIBLE.md",
    "entry": "anchors.positive[0]"
  },
  "command": "stage",
  "route": "gateway:still:google/gemini-nano-banana-3"
}
```

`from` is the bible and its entry, `{ "suffix": "#use=local", "option": "--sheet" }`, or `{ "record": "<file>" }`, the record of a file made from a local image. `route` is `provider:operation:model`; when the plan cannot tell which of its calls would carry the image, it lists each.

A frame, crop or thumbnail of a local image is local too: a library strip whose frames `fill-facings` or `animation-qa` would show a model, the renders `look-dev`, `card describe` and `library judge-stale` make or read of a model.

A file made from a local image is local as well. Its record names the image (`sheet`, `sourceFile` or `sources`) with `use: local`: the provenance beside it, the record of the `op` or `transform` that wrote it, or the `import.json` or `run.json` of the folder that holds it. A side file takes the record of its asset. So a strip cut from a local sheet is refused with no mark of its own, and so is a strip rendered from a local model. The same goes for a run's renders and previews, a picked model's detail-level files, a mixed scene, and a `lineup`, `compare` or `audit` sheet that shows a local picture. A music track made from a local one can't guide or parent a new track.

A direction `fill-facings` mirrors sends nothing, so a local strip can be mirrored.

A local image that the request would not send does not stop it: a still of another subject goes ahead.

`plan` and `apply` do not refuse. They leave local images out of every request they build and list each in the plan's `leftOut`, with the same fields. A local identity lock, or a lock with any local reference, is left out with its identity check; an identity-cast check leaves out every other lock with a local image.

Commands that only read an image keep working on it: `bible describe`, `bible swatch`, `look segment` and the other local measuring commands. Each local image a command reads is recorded by sha256 in its result's `localImages` and, for a run, in `run.json`. A staged `--source` carries `use: local` in its record.

As a last guard, the call layer refuses any local image a plan step did not declare, or a picture made from one, before that call is reserved.
