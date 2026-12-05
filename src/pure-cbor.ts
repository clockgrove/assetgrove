/**
 * Keeps cbor-x (which `@auth0/cose` uses) on its JavaScript decoder. cbor-x otherwise loads the
 * optional `cbor-extract` native addon when installed; this repository runs no native binary
 * (docs/decisions.md, "C2PA content credentials on the CAI's WebAssembly SDK"). Imported before
 * `@auth0/cose`, because cbor-x reads the variable once, when it loads.
 */
import { disableNativeCbor } from "./env.ts";

disableNativeCbor();
