/**
 * These files run commands against temporary inputs. Keep the repository-wide key check on
 * the test project, so a paid command or MCP startup doesn't scan the Assetgrove checkout.
 * Node runs each test file in its own process. Cases with their own cwd can still use inProject.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before } from "node:test";

const original = process.cwd();
const directory = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-commands-")));
before(() => process.chdir(directory));
after(() => {
  process.chdir(original);
  rmSync(directory, { recursive: true, force: true });
});
