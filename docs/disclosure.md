# AI marks and the disclosure summary

Assetgrove marks every file it hands off, and `disclosure` summarises the library for stores' AI forms. **Neither claims that a game complies with any law or store policy**, such as Article 50 of the EU AI Act. That is a question for a lawyer.

## The marks

Each handed-off file carries the IPTC digital source type and, where IPTC defines it, the models in `AISystemUsed`. It also carries `assetgrove:callsSha256`, the sha256 of the provenance record's calls, which ties the record to the file ([decisions](decisions.md#provenance-is-bound-to-its-media)). No prompt is ever written into a file.

| Format             | Where the mark lives                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------ |
| PNG, JPEG, WebP    | an XMP packet (`iTXt`, APP1, `XMP ` chunk)                                                                   |
| glTF, GLB          | the `KHR_xmp_json_ld` extension                                                                              |
| KTX2               | the key-value entry `XMP`                                                                                    |
| WAV                | an XMP packet in the `_PMX` chunk                                                                            |
| Ogg Vorbis         | Vorbis comments `DIGITALSOURCETYPE`, `AISYSTEMUSED` and `ASSETGROVE_CALLSSHA256`                             |
| MP4 audio (`.m4a`) | an XMP packet in a top-level `uuid` box (XMP's UUID `BE7ACFCB-97A9-42E8-9C71-999491E3AFAC`), after the audio |

Other formats cannot carry the mark. Engines and packers can strip a mark, so the provenance record always holds the source type too ([library.md](library.md)).

## Content credentials

Every PNG, JPEG, WebP, WAV and `.m4a` file a hand-off writes also carries a signed C2PA manifest. Unlike the XMP mark, it cannot be rewritten without breaking its signature, and its hard binding fails when the pixels change.

- Its `c2pa.actions.v2` assertion records `c2pa.created` with the IPTC source type and the models as `softwareAgent`.
- The assertion `org.clockgrove.assetgrove.input` names the sha256 of the signed bytes, the certificate's sha256 and whether it is the development certificate.
- A WAV whose provider source carried its own C2PA manifest (Lyria 4) names that file, kept as the artifact `provider-source.wav`, as a `componentOf` ingredient titled `vendor <file>`.
- An asset adopted with `library adopt` ([library.md](library.md#review-actions)) records `c2pa.opened` of the AI-made original, as its `parentOf` ingredient, then `c2pa.edited` with source type `compositeWithTrainedAlgorithmicMedia`.

The signer is the certificate and key in the developer settings' `contentCredentials`, else a local development certificate created once in the state directory ([settings.md](settings.md#content-credentials)). The hand-off result and the provenance record which certificate signed; with the development certificate the result carries a `warning`. Re-running a hand-off on an unchanged asset, signed by the same certificate, leaves the file's bytes as they were.

The manifest is embedded, except in two cases:

- An Ogg Vorbis rendition ([transform.md](transform.md#named-renditions-from-a-mezzanine-version)) gets a sidecar `<stem>.c2pa`, bound to the Ogg through `org.clockgrove.assetgrove.input`.
- glTF, GLB and KTX2 carry the XMP mark only.

In an `.m4a` ([audio.md](audio.md#aac-through-ffmpeg)) the XMP mark goes at the end of the file, so marking moves no audio box.

The manifests are built and read by the Content Authenticity Initiative's SDK ([decisions.md](decisions.md#c2pa-content-credentials-on-the-cais-webassembly-sdk)).

## The check

Each hand-off preset's check reads the mark back from the media and from every file the preset wrote that can carry one. A file whose mark is missing, or differs from the provenance's source type or models, fails the hand-off with exit 6 `handoff_check_failed`. Nothing reaches the library. An `atlas-pack` page that holds several hand-offs' pixels carries their source types combined and all their models ([handoff.md](handoff.md#packed-atlas-pages)).

For a file that carries a C2PA manifest, the check also validates it offline: signature, certificate chain, assertion hashes and hard binding. An untrusted signing credential passes, since no trust list is configured. Each problem in `error.problems` names the `file` and a `code`:

`credentials_missing`, `credentials_mismatch` (the manifest does not match the bytes), `credentials_invalid` (any other failure, or content that differs from the provenance), `mark_missing` or `mark_invalid`.

## `disclosure`

```
assetgrove disclosure [root] [--selected <path>]... [--out <file>] [--json]
```

The `disclosure` tool takes the same arguments. It reads the cards under `root` (default the current directory) and the provenance each names; a card without provenance is read from its media's mark. No prompt text is read or shown, and no media is sent anywhere. It reports:

- assets by kind and by IPTC source type;
- models and providers, with how many assets each made. A provider is the settings id at the head of each call's route (`<providerId>:<operation>:<model>`);
- `vendors`: the model vendors behind gateway calls. This needs the developer settings, to know which provider is a gateway;
- provider terms, each with the date its route recorded (`providerTermsAsOf`);
- content credentials: how many assets were signed and by which certificate. When the development certificate signed any, a note says no C2PA trust list holds it and a recognised certificate should replace it before release;
- draft text for Steam's AI content survey and itch.io's AI disclosure, with tags;
- `sounds`: one line per audio asset, also appended to the Steam and itch.io text. The line reads `Sound: <asset> (<kind>): <models> via <provider>, <plan> plan`. It adds `, non-exclusive` when the output grant says so, and the training opt-out of the route, as `training opt-out <source>: yes since <date>`, where the source is `declared by the developer` or `provider terms`. A card without a route record says `route record unavailable`;
- `godot` and `playdate`: evidence for the Godot Asset Store's AI disclosure and Playdate Catalog's AI policy. Each has its `policy` URL, the date it was checked (`checkedOn`), `status`, `affectedAssets` and `unresolvedAssets`.

`--out` writes the summary as Markdown to a path inside the current directory. Check the store text against each store's form before submitting it.

`--selected` (repeatable; `selected` in the tool) names exact root-relative media paths for a release. Only those carded files count, and an empty list selects none. A selected path with no card, and any counted asset with missing or changed media or an unclassified source type, is listed in `unresolvedAssets`. An unresolved asset is not evidence that no AI was used.

For Godot, `what` names the generated media and `how` lists the models; the developer must describe the creation process. For Playdate, `affectedAssets` names selected AI media under the new-title policy. Neither is a judgement on a title's eligibility, its code or runtime generation.
