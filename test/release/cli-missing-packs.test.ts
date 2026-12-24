import { writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { promisify } from "node:util";
import { encodePng } from "../../src/image/raster.ts";
import { drawSubject } from "../fixtures/synthetic.ts";

const root = join(import.meta.dirname, "../..");
const dir = realpathSync(await mkdtemp(join(tmpdir(), "missing-packs-")));
const cwd = join(dir, "project");
const pkg = "@clockgrove/assetgrove-switch";
const exec = promisify(execFile);

before(async () => {
  await mkdir(cwd);
  await cp(join(root, "package.json"), join(dir, "package.json"));
  await cp(join(root, "policy"), join(dir, "policy"), { recursive: true });
  await symlink(join(root, "node_modules"), join(dir, "node_modules"), "junction");
  await exec(process.execPath, [
    join(root, "node_modules/typescript/bin/tsc"),
    "-p",
    join(root, "tsconfig.build.json"),
    "--outDir",
    join(dir, "dist"),
    "--declaration",
    "false",
    "--noCheck",
  ]);
});
after(() => rm(dir, { recursive: true, force: true }));
beforeEach(() => {
  writeSettings({ extensions: [pkg] });
});

async function run(args: string[], status = 0, preload: string[] = []) {
  const result = await exec(
    process.execPath,
    [...preload, join(dir, "dist/cli.js"), ...args, "--json"],
    { cwd },
  ).then(
    (r) => ({ ...r, code: 0 }),
    (e: { code: number; stdout: string; stderr: string }) => e,
  );
  assert.equal(result.code, status, result.stderr);
  const warnings = result.stderr.split(/\r?\n/).filter((line) => line.includes(pkg));
  assert.equal(warnings.length, 1, result.stderr);
  assert.ok(warnings[0]?.includes("assetgrove extensions add switch"));
  return JSON.parse(result.stdout);
}

test("look sample extracts a palette with a missing pack", async () => {
  await writeFile(join(cwd, "ref.png"), encodePng(drawSubject(96)));
  const doc = await run(["look", "sample", "--image", "ref.png", "--segment", "none"]);
  assert.ok(Object.keys(doc.look.tokens.palette).length > 0);
});

test("bible preview renders the supplied look with a missing pack", async () => {
  await writeFile(join(cwd, "look.json"), JSON.stringify({ axes: { rendering: "pixel" } }));
  const doc = await run([
    "bible",
    "preview",
    "--look",
    "look.json",
    "--style-preset",
    "cozy-storybook",
  ]);
  assert.ok(doc.fromLook.includes("axes.rendering"));
  assert.ok(doc.bible.length > 0);
});

test("extensions setup fails and identifies the missing pack and remedy", async () => {
  const doc = await run(["extensions", "setup", "switch"], 2);
  assert.equal(doc.error.code, "extension_unavailable");
  assert.ok(doc.error.message.includes(pkg));
  assert.ok(doc.error.message.includes("assetgrove extensions add switch"));
});

test("extensions add installs a listed missing pack while another is absent", async (t) => {
  writeSettings({ extensions: [pkg, "other-pack"] });
  const pack = join(dir, "pack");
  await mkdir(pack);
  const manifest = {
    name: pkg,
    version: "1.0.0",
    type: "module",
    peerDependencies: { "@clockgrove/assetgrove": "*" },
    assetgrove: { api: 3, entry: "./index.js" },
  };
  await writeFile(join(pack, "package.json"), JSON.stringify(manifest));
  await writeFile(
    join(pack, "index.js"),
    'export default { api: 3, name: "switch", async setup() { return {ready: true}; } };',
  );
  const file = execFileSync("npm", ["pack", "--offline", "--silent"], {
    cwd: pack,
    encoding: "utf8",
    shell: process.platform === "win32",
  }).trim();
  const bytes = await readFile(join(pack, file));
  // Both the CLI metadata lookup and npm use the same local registry.
  const server = createServer((req, res) => {
    if (req.url === "/pack.tgz") return res.end(bytes);
    const dist = { tarball: `${url}/pack.tgz` };
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        name: pkg,
        "dist-tags": { latest: manifest.version },
        versions: { [manifest.version]: { ...manifest, dist } },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}`;
  await writeFile(join(cwd, "package.json"), "{}");
  await writeFile(join(cwd, "package-lock.json"), "{}");
  await writeFile(
    join(cwd, ".npmrc"),
    `registry=${url}/\nlegacy-peer-deps=true\naudit=false\nfetch-retries=0\n`,
  );
  const redirect = `const real = fetch; globalThis.fetch = (url, opts) => real(url.replace("https://registry.npmjs.org", "${url}"), opts);`;
  const doc = await run(["extensions", "add", "switch"], 0, [
    "--import",
    `data:text/javascript,${encodeURIComponent(redirect)}`,
  ]);
  assert.equal(doc.installed, true);
  assert.deepEqual(doc.settings.written, []);
  assert.equal(doc.steps.at(-1).outcome, "done");
  const installed = JSON.parse(
    await readFile(join(cwd, "node_modules", pkg, "package.json"), "utf8"),
  );
  assert.equal(installed.version, manifest.version);
});
