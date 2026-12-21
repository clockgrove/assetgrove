/**
 * Loaded into a CLI child with `node --import`: the primary model host answers 503 and the mirror
 * answers bytes no pinned hash matches. Every URL asked for is appended to $FETCH_LOG.
 */
import { appendFileSync } from "node:fs";

globalThis.fetch = (async (input: Request | URL | string) => {
  const url = String(input);
  appendFileSync(process.env["FETCH_LOG"] as string, `${url}\n`);
  return url.includes("huggingface.co")
    ? new Response("down", { status: 503 })
    : new Response("bytes no pin matches");
}) as typeof fetch;
