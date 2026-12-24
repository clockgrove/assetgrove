# Content credentials

## C2PA content credentials on the CAI's WebAssembly SDK

With [`contentCredentials`](../settings.md#content-credentials) configured, hand-off signs and reads back a C2PA manifest for each supported file (`src/credentials.ts`, [disclosure.md](../disclosure.md#content-credentials)).

- **SDK: `@contentauth/c2pa-wasm`** 0.15.3, the Content Authenticity Initiative's WebAssembly build of c2pa-rs. The official `@contentauth/c2pa-node` downloads a native binary in `postinstall`, which CI's `--ignore-scripts` install skips.
- **A shim.** The SDK reads through the browser's `FileReaderSync`; `src/credentials.ts` supplies one over in-memory bytes.
- **Signing is opt-in.** A local development certificate adds bytes without establishing trust. Without configured credentials, keep the marks and provenance and add no manifest. Existing signatures still undergo verification.
- **Byte stability.** Each signature is new, so a hand-off keeps the file at its destination when it validates and names the same bytes, claim and certificate.
- c2pa-rs has no handler for glTF, GLB or KTX2; those keep only the XMP marks.
- **The independent reader.** No second C2PA implementation installs without a native binary. So `test/fixtures/c2pa-reader.ts` verifies with exiftool, `cbor2` and `node:crypto`: the signature, the chain, the assertion hashes and the data hash. It shares `cbor2` with `src/cose.ts`, whose bytes are pinned separately.

## COSE signing is written here, over `cbor2`

The SDK's signer callback must return a whole COSE_Sign1 with the payload detached and a `pad` header. `src/cose.ts` builds it with `cbor2` 2.4.2 and `node:crypto`.

No COSE library fits:

- `@auth0/cose` (up to 0.3.9) pulls in `cbor-extract`'s install script ([native builds](tooling.md#no-native-builds-in-cores-install)).
- `cose-js` has no EdDSA.
- `@ldclabs/cose-ts` has no RSA-PSS.
- `@transmute/cose` is an unmaintained 0.x.

`test/release/content-credentials.test.ts` pins the bytes `@auth0/cose` 1.0.2 writes for a fixed Ed25519 key. That library is not installed.
