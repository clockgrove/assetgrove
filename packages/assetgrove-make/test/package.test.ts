/** The release's tarball, or a fresh pack: installed with npm in an empty project and run there. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import manifest from "../package.json" with { type: "json" };

const root = fileURLToPath(new URL("..", import.meta.url));
const out = join(root, "out");
const shell = process.platform === "win32"; // npm is a .cmd file there.
const npm = (args: string[], cwd: string) =>
  execFileSync("npm", args, { cwd, shell, encoding: "utf8" });

test("the tarball installs in an empty project and makes a picture through a given provider", () => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-make-")));
  try {
    const released = existsSync(out) && readdirSync(out).some((file) => file.endsWith(".tgz"));
    const from = released ? out : project;
    if (!released) npm(["pack", "--pack-destination", project], root);
    const [tarball, ...others] = readdirSync(from).filter((file) => file.endsWith(".tgz"));
    assert.ok(tarball && others.length === 0);
    writeFileSync(join(project, "package.json"), '{ "private": true, "type": "module" }\n');
    npm(["install", "--ignore-scripts", "--no-audit", "--no-fund", join(from, tarball)], project);
    writeFileSync(
      join(project, "run.js"),
      `import { make } from "${manifest.name}";
import manifest from "${manifest.name}/package.json" with { type: "json" };
const result = await make(
  { kind: "sound-effect", prompt: "rain", route: { gateway: "vercel", model: "m", maxCostUsd: 1 } },
  {
    capUsd: 1,
    now: () => new Date(0),
    signal: new AbortController().signal,
    provider: async () => ({ requestId: "a", costUsd: 0.1, media: { mediaType: "audio/mpeg", bytes: Uint8Array.of(1) } }),
  },
);
console.log(manifest.version, result.ok, result.costUsd);
`,
    );
    const ran = execFileSync(process.execPath, ["--no-experimental-strip-types", "run.js"], {
      cwd: project,
      encoding: "utf8",
    });
    assert.equal(ran.trim(), `${manifest.version} true 0.1`);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
