/**
 * Optional peer dependencies: packages too large for every install (#1122), imported on first use.
 * Not installed, the import is a `NotReadyError` naming the install line at the peer's version.
 */
import { readFileSync } from "node:fs";
import { NotReadyError } from "./errors.ts";

/** How to install `name` next to this core, in a project and through npx, at its peer version. */
export function peerInstall(name: string): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    name: string;
    version: string;
    peerDependencies: Record<string, string>;
  };
  const peer = `${name}@${pkg.peerDependencies[name]}`;
  return `npm install -D ${peer} in the project, or through npx: npx -y -p ${pkg.name}@${pkg.version} -p ${peer} assetgrove <command>`;
}

/** `load()`, the peer `name`'s import; not installed, a `NotReadyError`: "<what> <name> is not installed". */
export async function importPeer<T>(
  name: string,
  what: string,
  load: () => Promise<T>,
): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    const fix = peerInstall(name);
    throw new NotReadyError(`${what} ${name} is not installed; install it: ${fix}`, fix, {
      cause: error,
    });
  }
}
