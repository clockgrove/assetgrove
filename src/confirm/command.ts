import { existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

/** Use the project's installed bin even outside a package script, where it isn't on PATH. */
export function terminalCommand(id: string): string {
  const cwd = process.cwd();
  const bin = process.platform === "win32" ? "assetgrove.cmd" : "assetgrove";
  for (let dir = cwd; ; dir = dirname(dir)) {
    const path = join(dir, "node_modules", ".bin", bin);
    if (existsSync(path)) return `.${sep}${relative(cwd, path)} confirm ${id}`;
    if (dirname(dir) === dir) return `assetgrove confirm ${id}`;
  }
}
