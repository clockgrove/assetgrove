import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { targetCommand } from "../../src/material/engine.ts";

test("a material command runs without any key variable, and its output and failure are redacted", async () => {
  const gateway = ["VERCEL", "AI", "GATEWAY", "API", "KEY"].join("_");
  const value = `vck-${"0123456789abcdef".split("").reverse().join("")}-synthetic`;
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-material-env-"));
  await writeFile(join(dir, "leak.txt"), value);
  const print = `process.stdout.write("gateway=" + process.env.${gateway} + " file=" + require("fs").readFileSync("leak.txt", "utf8"))`;
  const saved = process.env[gateway];
  process.env[gateway] = value;
  try {
    const ran = await targetCommand([process.execPath, "-e", print], {}, dir);
    assert.equal(ran.stdout, `gateway=undefined file=[redacted:${gateway}]`);
    const fail = `process.stderr.write(require("fs").readFileSync("leak.txt", "utf8")); process.exit(3)`;
    const error = await targetCommand([process.execPath, "-e", fail], {}, dir).then(
      () => assert.fail("the command should fail"),
      (e: Error & { commandRecord: { stderr: string } }) => e,
    );
    assert.equal(error.commandRecord.stderr, `[redacted:${gateway}]`);
    assert.ok(!error.message.includes(value), "the failure message holds the key value");
  } finally {
    if (saved === undefined) delete process.env[gateway];
    else process.env[gateway] = saved;
  }
});
