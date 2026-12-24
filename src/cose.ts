/**
 * COSE_Sign1 (RFC 9052 section 4.2) with a detached payload, the one COSE structure C2PA's signer
 * callback needs. Built here over `cbor2` and `node:crypto` because the COSE libraries pull in a
 * native build a consumer's pnpm must approve (docs/decisions/tooling.md#no-native-builds-in-cores-install).
 */
import { constants, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { encode, Tag } from "cbor2";

/** The signing algorithms content credentials use. */
export type CoseAlg = "es256" | "es384" | "ps256" | "ed25519";

/** COSE algorithm identifiers (IANA COSE Algorithms registry). */
const ALGORITHM: Record<CoseAlg, number> = { es256: -7, es384: -35, ps256: -37, ed25519: -8 };
/** COSE header labels. */
const HEADER_ALG = 1;
const HEADER_X5CHAIN = 33;
const COSE_SIGN1_TAG = 18;

/** The signature over `data`: ECDSA as r‖s, RSA-PSS with a digest-length salt, or Ed25519. */
function signature(alg: CoseAlg, key: KeyObject, data: Uint8Array): Buffer {
  if (alg === "ed25519") return sign(null, data, key);
  const digest = alg === "es384" ? "sha384" : "sha256";
  if (alg === "ps256")
    return sign(digest, data, {
      key,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
    });
  return sign(digest, data, { key, dsaEncoding: "ieee-p1363" });
}

/** The bytes as a plain Uint8Array: cbor2 writes a Node Buffer as an array, not a byte string. */
const plain = (bytes: Uint8Array): Uint8Array =>
  new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** A signed COSE_Sign1 whose payload travels beside it; `encode` writes it with an unprotected header. */
export interface DetachedSign1 {
  encode(unprotected: Map<string | number, unknown>): Uint8Array;
}

/**
 * Signs `payload` with `key`, the protected header naming `alg` and the certificate chain (leaf
 * first, DER; a lone certificate as itself, more as an array).
 */
export function signDetached(
  alg: CoseAlg,
  key: KeyObject,
  chain: Uint8Array[],
  payload: Uint8Array,
): DetachedSign1 {
  const protectedHeader = encode(
    new Map<number, unknown>([
      [HEADER_ALG, ALGORITHM[alg]],
      [HEADER_X5CHAIN, chain.length === 1 ? plain(chain[0]!) : chain.map(plain)],
    ]),
  );
  const toBeSigned = encode(["Signature1", protectedHeader, new Uint8Array(), plain(payload)]);
  const signed = plain(signature(alg, key, toBeSigned));
  return {
    encode: (unprotected) =>
      encode(new Tag(COSE_SIGN1_TAG, [protectedHeader, unprotected, null, signed])),
  };
}
