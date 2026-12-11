/**
 * Pins the model: resolves the Hugging Face commit of `main`, downloads each manifest file at
 * that commit and writes its sha256 into src/model-manifest.json, and its size in bytes into
 * package.json's `assetgrove.downloads`, which `assetgrove extensions` lists before setup runs.
 * Run where Hugging Face is reachable; review the diff before committing.
 */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const path = new URL("../src/model-manifest.json", import.meta.url);
const manifest = JSON.parse(await readFile(path, "utf8"));
const info = (await (
  await fetch(`${manifest.primaryBase}/api/models/${manifest.repo}`)
).json()) as { sha: string };
manifest.revision = info.sha;
const downloads: Array<{ path: string; bytes: number }> = [];
for (const f of manifest.files) {
  const res = await fetch(`${manifest.primaryBase}/${manifest.repo}/resolve/${info.sha}/${f.path}`);
  if (!res.ok) throw new Error(`${f.path}: ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  f.sha256 = createHash("sha256").update(bytes).digest("hex");
  downloads.push({ path: `${manifest.id}/${f.path}`, bytes: bytes.length });
  console.log(f.path, f.sha256, bytes.length);
}
await writeFile(path, JSON.stringify(manifest, null, 2) + "\n");
const pkgPath = new URL("../package.json", import.meta.url);
const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
pkg.assetgrove.downloads = downloads;
await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
