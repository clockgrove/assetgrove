/** `libheif-js`'s WebAssembly bundle, which names no types for this entry: the module its own `libheif.d.ts` describes. */
declare module "libheif-js/wasm-bundle.js" {
  import type { MainModule } from "libheif-js/libheif-wasm/libheif.js";
  const libheif: MainModule;
  export default libheif;
}
