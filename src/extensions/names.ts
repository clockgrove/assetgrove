import { InputError } from "../errors.ts";

/** The scope core's own packs are published under: `godot` is `@clockgrove/assetgrove-godot`. */
const PACK_PREFIX = "@clockgrove/assetgrove-";
const EXTENSION_NAME = /^[a-z][a-z0-9-]*$/;

/** Only core packs can be installed by short name. */
export function corePackName(pkg: string): string | undefined {
  const short = pkg.slice(PACK_PREFIX.length);
  return pkg.startsWith(PACK_PREFIX) && EXTENSION_NAME.test(short) ? short : undefined;
}

export function packInstallCommand(pkg: string): string {
  const short = corePackName(pkg);
  return short ? `assetgrove extensions add ${short}` : `npm install -D ${pkg}`;
}

/**
 * The package an `extensions add` name means: `godot` or `@clockgrove/assetgrove-godot` is
 * `@clockgrove/assetgrove-godot`. Any other package name exits 2 before the registry is read,
 * since the install runs before a person confirms anything: a package outside core's own packs is
 * installed by hand and listed with settings change.
 */
export function packageOf(name: string): string {
  const bare = name.startsWith(PACK_PREFIX) ? name.slice(PACK_PREFIX.length) : name;
  if (!EXTENSION_NAME.test(bare))
    throw new InputError(
      `"${name}" is not one of core's packs: extensions add takes an extension name such as godot (${PACK_PREFIX}<name>); install any other package by hand and list it with settings change`,
    );
  return `${PACK_PREFIX}${bare}`;
}
