# Image metadata and privacy

## A reference image leaves as displayed, without its metadata

A phone photo names where, when and on what device it is taken, and is stored turned, with an EXIF orientation tag. Every reference image (photo, anchor, bible, spec or change-request reference) is loaded through `sentImage` (`src/image/sent.ts`).

- **As displayed.** `decodeAs` applies the EXIF orientation of a JPEG, PNG or WebP, as libheif applies a HEIC's. Regions and the contact sheet come from that image.
- **Shown as stored:** only the container is rewritten (`withoutMetadata`); the coded pixels and colour profile stay.
  - JPEG keeps JFIF, the ICC profile and Adobe's colour transform; other application segments, comments and bytes after the end marker go.
  - PNG keeps critical chunks and the ancillary ones that draw it; text, `eXIf`, `tIME` and unknown chunks go.
  - WebP keeps image, alpha, animation and `ICCP` chunks; `EXIF`, `XMP ` and unknown chunks go.
- **With a turn to apply, and a HEIC or HEIF:** decoded and written again as the [HEIC entry](staging.md#a-heic-or-heif-reference-goes-on-as-a-jpeg-its-region-as-a-png) says; neither encoder writes metadata. Only a JPEG's ICC profile is carried over.
- **The mark.** The digital source type mark is written back alone: `plan` reads a key pose's from the bytes sent. A file with only that mark, or no metadata, goes on unchanged.
- **File records** use `sourceRecord` (`src/image/region.ts`) for the original sha256 and media type. This lets `apply` compare the file on disk with the plan and detect even a metadata edit. A call’s `referenceHashes` identify the prepared bytes sent.
- **Refused, not sent:** a file whose container does not read.

## No image leaves in a provider call with its metadata

References are cleaned where they are loaded (the entry above). Other images reach a provider too. Library media, which `import --spec` and `library adopt` take with the bytes a developer gave, goes to `audit`, `request-change` and every vision check, and a pack may send a file it read itself.

- **One place.** `Caller.record` (`src/calls.ts`) builds every request from images passed through `leaving` (`src/image/sent.ts`), which is `sentImage` as stored. Metadata goes; the pixels, colour profile and mark stay. An EXIF orientation is not applied: Assetgrove and an engine draw library media as stored. A clean file goes on unchanged.
- **Records.** A call names each image by the sha256 of the bytes loaded, so library media keeps its version's hash.
- **Not at import.** Rewriting a bought or hand-edited file as it enters the library would drop its rights text and content credentials from the asset that ships, and change the bytes its origin record names. Only what leaves is cleaned.
- **Cleaned where loaded too:** `materials --albedo`, as displayed; a `request-change` reference, as displayed, and mask, as stored. The copies kept beside the review record, which can be committed, are those bytes.
- **Sent as it is:** a file of a type Assetgrove does not read.

## Metadata is removed at the container; `exif-reader` reads the orientation

- **Orientation: `exif-reader`**, pinned exactly (MIT, 44 kB installed, no dependency, install script or native binary). It parses the EXIF block Assetgrove hands it from a JPEG `APP1`, PNG `eXIf` or WebP `EXIF`. A block it cannot read means shown as stored, as a viewer shows it.
- **Removal is hand-written**, in `src/image/file-metadata.ts`: a walk of JPEG marker segments (ITU-T T.81, B.1.1) and of the PNG and WebP chunks `src/metadata.ts` already walks to write the mark. Each keeps a named list and drops the rest, so an unknown segment or chunk does not leave. `exiftool-vendored` reads the result back in tests.
- **Not `exif-be-gone`** 1.5.1 (ISC): it removes a JPEG's EXIF and XMP `APP1` and a WebP's `EXIF` only. IPTC (`APP13`), comments, a second image or video after the end marker and a WebP's `XMP ` stay, and it searches the bytes for a marker without walking segments.
- **Not `piexifjs`** 1.0.6, which removes a JPEG's EXIF only, **nor `exifr`** 7.1.3, which only reads.
- **Not `exiftool-vendored` or `sharp`:** a Perl program in a vendored binary, and a native binary.
- **Not decoding and encoding every image** with `jpeg-js`: it removes everything, but compresses every JPEG again and drops its colour profile. That is kept for the files that must be decoded anyway.
