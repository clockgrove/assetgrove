import { fileURLToPath } from "node:url";

const cli = fileURLToPath(
  new URL(import.meta.url.endsWith(".ts") ? "../cli.ts" : "../cli.js", import.meta.url),
);

function quoted(path: string): string {
  return process.platform === "win32" ? `"${path}"` : `'${path.replaceAll("'", "'\\''")}'`;
}

/**
 * The program to run. PowerShell reads a quoted first word as text, so on Windows only the folders
 * that need quotes get them, a form Command Prompt runs too.
 */
function program(path: string): string {
  if (process.platform !== "win32") return quoted(path);
  return path
    .split("\\")
    .map((part) => (/^[\w.:-]*$/.test(part) ? part : `"${part}"`))
    .join("\\");
}

/** Bind the terminal request to this installation, even when the project supplies its own bin. */
export const terminalCli = `${program(process.execPath)} ${quoted(cli)}`;

export function terminalCommand(id: string): string {
  return `${terminalCli} confirm ${id}`;
}
