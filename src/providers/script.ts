import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { requireApproval, scriptIdentity } from "../approvals.ts";
import type { ApprovalGate } from "../approvals.ts";
import { InputError } from "../errors.ts";
import type { Script } from "../gateway/scripted.ts";

const loaded = new Map<string, Script>();
let loads = 0;

function realOrResolved(path: string): string {
  try {
    return realpathSync(resolve(path));
  } catch {
    return resolve(path);
  }
}

/**
 * Loads a --provider-script module, whose default export must be { image, vision } functions. The
 * module is code a developer wrote, so it loads only with an approval tied to its hash
 * (src/approvals.ts, kind `provider-script`); otherwise this exits 8 before importing it.
 *
 * The code that runs is the approved bytes: each approved hash is imported under its own URL, so a
 * long-lived process runs an edited, re-approved module's new code. The file is hashed again after
 * approval returns, right before the import, so bytes written while approval waited are never
 * imported; a module whose bytes change while it loads is rejected and not cached.
 */
export async function loadScript(path: string, gate: ApprovalGate): Promise<Script> {
  const identity = scriptIdentity(path);
  await requireApproval(identity, gate);
  // Approval can wait on a person (an MCP form); bytes written meanwhile must not be imported, since
  // importing runs the module's top-level code before any post-import check could refuse it.
  if (scriptIdentity(path).hash !== identity.hash) {
    throw new InputError(
      `provider script ${path} changed while it was being approved and must be approved again`,
    );
  }
  const key = `${realOrResolved(path)}\0${identity.hash}`;
  const cached = loaded.get(key);
  if (cached) return cached;
  let mod: { default?: Partial<Script> };
  try {
    const url = `${pathToFileURL(resolve(path)).href}?sha256=${identity.hash}&load=${++loads}`;
    mod = (await import(url)) as typeof mod;
  } catch (error) {
    throw new InputError(`cannot load provider script ${path}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  if (scriptIdentity(path).hash !== identity.hash) {
    throw new InputError(
      `provider script ${path} changed while it was loading and must be approved again`,
    );
  }
  const script = mod.default;
  if (typeof script?.image !== "function" || typeof script.vision !== "function") {
    throw new InputError(`provider script ${path} must default-export { image, vision } functions`);
  }
  loaded.set(key, script as Script);
  return script as Script;
}
