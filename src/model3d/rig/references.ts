import { readdir } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import type { AssetSpec, TargetProfile } from "../../types.ts";
import { CHARACTER_3D_KIND, characterSpec } from "../profile.ts";
import { declaresRig } from "./template.ts";

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg"]);

/** Planning and rendering must agree on both membership and frame order. */
export async function referenceFiles(dir: string): Promise<{ names: string[]; problem?: string }> {
  try {
    const names = (await readdir(dir, { withFileTypes: true }))
      .filter(
        (entry) => !entry.isDirectory() && IMAGE_EXTENSIONS.has(extname(entry.name).toLowerCase()),
      )
      .map((entry) => entry.name)
      .sort();
    return names.length ? { names } : { names, problem: "holds no PNG or JPEG frame" };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return { names: [], problem: `cannot be read (${code ?? "unreadable"})` };
  }
}

/** Only character generation renders gait comparisons. Keep the name in the digest even
 * when a rename leaves the bytes and their order unchanged. */
export async function gaitReferenceReads(
  spec: AssetSpec,
  profile: TargetProfile,
  baseDir: string,
): Promise<Record<string, string>> {
  const reads: Record<string, string> = {};
  if (spec.kind !== CHARACTER_3D_KIND || !declaresRig(profile)) return reads;
  for (const family of characterSpec(spec).clips) {
    const gait = profile.model3d?.gaits?.[family];
    if (typeof gait === "string" || typeof gait?.reference !== "string") continue;
    const dir = resolve(baseDir, gait.reference);
    for (const name of (await referenceFiles(dir)).names) {
      reads[`profile/model3d.gaits.${family}.reference/${name}`] = join(dir, name);
    }
  }
  return reads;
}
