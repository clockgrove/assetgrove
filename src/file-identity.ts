import { stat } from "node:fs/promises";
import { InputError } from "./errors.ts";
import { realPathOf } from "./real-path.ts";

/** Follow links and let the volume decide which spellings refer to one file. */
export async function fileIdentity(file: string): Promise<string> {
  try {
    const { dev, ino } = await stat(file, { bigint: true });
    return `inode:${dev}:${ino}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return `path:${realPathOf(file)}`;
    throw new InputError(`cannot check ${file}: ${(error as Error).message}`, { cause: error });
  }
}

/** Check the complete write plan before the first write, including sidecars. */
export async function protectInputs(
  inputs: readonly string[],
  outputs: readonly string[],
): Promise<void> {
  const sources = new Set(await Promise.all(inputs.map(fileIdentity)));
  for (const path of outputs) {
    if (sources.has(await fileIdentity(path))) {
      throw new InputError(`refused: ${path} is an input; sources are never overwritten`);
    }
  }
}
