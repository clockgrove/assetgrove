// The package exports dist/lib.js but its declarations are under dist/index.d.ts
// and use browser ImageData. The engine only reads width, height and RGBA data.
declare module "tesseract-wasm" {
  export function createOCREngine(options: { wasmBinary: Uint8Array }): Promise<{
    loadModel(bytes: Uint8Array): void;
    setVariable(key: string, value: string): void;
    loadImage(image: import("./image/raster.ts").Raster): void;
    getTextBoxes(unit: "word"): { text: string; confidence: number }[];
    destroy(): void;
  }>;
}
