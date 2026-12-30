/**
 * These files run commands against temporary inputs. Keep the repository-wide key check on
 * the test project, so a paid command or MCP startup doesn't scan the Assetgrove checkout.
 * Node runs each test file in its own process. Cases with their own cwd can still use inProject.
 * The run removes its temp folder at the end, when no command holds this one open: Windows can't
 * remove a folder that is still some process's cwd.
 */
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before } from "node:test";

const directory = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-commands-")));
before(() => process.chdir(directory));
