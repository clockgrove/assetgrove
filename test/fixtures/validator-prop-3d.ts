/**
 * A synthetic target validator for static 3D props (#543), standing in for a target repository's
 * own. It checks only what the game owns: core has already checked the model itself, and a prop
 * carries no clips or rig.
 * Usage: node validator-3d.ts <manifest path relative to the cwd>. Exit 0 accepts; 1 lists failures.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const manifestPath = process.argv[2] ?? "";
// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
const m = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, any>;
const failures: string[] = [];
const fail = (rule: string, detail: string) => failures.push(`${rule}: ${detail}`);

const glb = readFileSync(m["source"].path);
if (glb.subarray(0, 4).toString("latin1") !== "glTF") fail("format", "not a binary glTF");
if (m["source"].mediaType !== "model/gltf-binary") fail("mediaType", m["source"].mediaType);
const hash = createHash("sha256").update(glb).digest("hex");
if (m["contentHash"] !== hash) fail("contentHash", `${m["contentHash"]} is not ${hash}`);
if (m["review"]?.status !== "pending") fail("review", "must be pending");
if (!["MIT", "CC-BY-4.0"].includes(m["license"])) fail("license", m["license"]);
if (m["license"] === "CC-BY-4.0" && !m["credit"]) fail("credit", "CC BY needs a credit line");
// The container, budgets, bounds, rig and clips are core's model checks (docs/props-3d.md);
// a target's validator keeps only what its game owns: the manifest, licence, credit and ground.
if (m["model"]?.clips !== undefined || m["model"]?.rig !== undefined)
  fail("static", "a prop has no clips or rig");
if (!(m["model"]?.bounds?.min?.[1] >= -1e-6)) fail("ground", "the model is below the ground");

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log(`ok ${m["assetId"]}`);
