/**
 * Loaded into a CLI child with `node --import`: the primary model host answers 503 and the mirror
 * answers bytes no pinned hash matches. Every URL asked for is appended to the file its
 * import URL's `log` parameter names.
 */
import { appendFileSync } from "node:fs";

const log = new URL(import.meta.url).searchParams.get("log") as string;

globalThis.fetch = (async (input: Request | URL | string) => {
  const url = String(input);
  appendFileSync(log, `${url}\n`);
  return url.includes("huggingface.co")
    ? new Response("down", { status: 503 })
    : new Response("bytes no pin matches");
}) as typeof fetch;
