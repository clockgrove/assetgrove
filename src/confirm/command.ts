import { fileURLToPath } from "node:url";

const cli = fileURLToPath(
  new URL(import.meta.url.endsWith(".ts") ? "../cli.ts" : "../cli.js", import.meta.url),
);

function quoted(path: string): string {
  return process.platform === "win32" ? `"${path}"` : `'${path.replaceAll("'", "'\\''")}'`;
}

/** Bind the terminal request to this installation, even when the project supplies its own bin. */
export const terminalCli = `${quoted(process.execPath)} ${quoted(cli)}`;

export function terminalCommand(id: string): string {
  return `${terminalCli} confirm ${id}`;
}
