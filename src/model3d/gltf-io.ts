/**
 * glTF-Transform's reader and writer over bytes in memory: a model and its external resources by
 * uri, with no file system. Core's model checks read through it (#542), and the hand-off's
 * compression rewrites a `.glb` through it (#732).
 */
import { Logger, PlatformIO } from "@gltf-transform/core";

export class MemoryIO extends PlatformIO {
  readonly #files: Map<string, Uint8Array>;

  constructor(files: Map<string, Uint8Array>) {
    super();
    this.#files = files;
    this.setLogger(new Logger(Logger.Verbosity.SILENT));
    // An image that was not given is left unread (and fails the texture budget), not an error.
    this.setStrictResources(false);
  }

  protected readURI(uri: string, type: "view"): Promise<Uint8Array<ArrayBuffer>>;
  protected readURI(uri: string, type: "text"): Promise<string>;
  protected readURI(uri: string, type: "view" | "text"): Promise<Uint8Array | string> {
    const bytes = this.#files.get(uri);
    if (bytes === undefined) return Promise.reject(new Error(`${uri} was not provided`));
    // A fresh, aligned copy: the reader views the GLB header as 32-bit words.
    const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
    copy.set(bytes);
    return Promise.resolve(type === "text" ? Buffer.from(copy).toString("utf8") : copy);
  }

  protected resolve(_base: string, path: string): string {
    try {
      return decodeURIComponent(path);
    } catch {
      return path;
    }
  }

  protected dirname(): string {
    return "";
  }
}
