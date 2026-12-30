// Internal modules used by pngjs 7's synchronous writer.
declare module "pngjs/lib/packer.js" {
  export default class Packer {
    constructor(options: { filterType?: number });
    filterData(data: Uint8Array, width: number, height: number): Buffer;
    packIHDR(width: number, height: number): Buffer;
    packIDAT(data: Buffer): Buffer;
    packIEND(): Buffer;
  }
}
declare module "pngjs/lib/constants.js" {
  const constants: { PNG_SIGNATURE: number[] };
  export default constants;
}
