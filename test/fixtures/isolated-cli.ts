import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before } from "node:test";

// Paid commands scan the working tree for tracked keys. Keep that scan local to
// the fixture, just as when invoking the CLI from a separate project.
export function isolatedCli() {
  const cwd = process.cwd();
  const key = process.env.VERCEL_AI_GATEWAY_API_KEY;
  let work: string;
  before(async () => {
    work = await mkdtemp(join(tmpdir(), "assetgrove-cli-"));
    process.chdir(work);
    delete process.env.VERCEL_AI_GATEWAY_API_KEY;
  });
  after(async () => {
    process.chdir(cwd);
    if (key !== undefined) process.env.VERCEL_AI_GATEWAY_API_KEY = key;
    if (work) await rm(work, { recursive: true, force: true });
  });
}
