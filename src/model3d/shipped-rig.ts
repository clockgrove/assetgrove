/**
 * The skeleton templates and gaits the package ships in `rig/` (assetgrove#1083). A target profile
 * names one as `assetgrove:<name>`, so a project installed from npm holds no copy of the file.
 * This module sits two levels below the package root, as the readers of `policy/` do, so a CLI
 * bundled into one file under `dist/<dir>/` finds `rig/` beside `dist/` as well.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** A `model3d.rig.template` or `model3d.gaits.<family>` starting with this names a shipped file. */
export const SHIPPED_PREFIX = "assetgrove:";

const SHIPPED_DIR = fileURLToPath(new URL("../../rig/", import.meta.url));

export type ShippedRigKind = "templates" | "gaits";

/** The names the package ships under `rig/<kind>/`: `assetgrove:<name>` for each `<name>.json`. */
export function shippedNames(kind: ShippedRigKind): string[] {
  return readdirSync(join(SHIPPED_DIR, kind))
    .filter((file) => file.endsWith(".json"))
    .map((file) => `${SHIPPED_PREFIX}${file.slice(0, -".json".length)}`)
    .sort();
}

/**
 * The shipped file `name` (`assetgrove:<name>`) stands for under `rig/<kind>/`; none when the
 * package ships no such name. A name is matched against the shipped ones, never joined to a path
 * as given, so it cannot reach a file outside that directory.
 */
export function shippedFile(kind: ShippedRigKind, name: string): string | undefined {
  return shippedNames(kind).includes(name)
    ? join(SHIPPED_DIR, kind, `${name.slice(SHIPPED_PREFIX.length)}.json`)
    : undefined;
}
