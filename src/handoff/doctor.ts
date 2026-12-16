/**
 * The doctor report (issue #483): what each hand-off preset's `doctor` hook finds wrong in the
 * target. Read-only: the target is listed and read, Git is only asked, and nothing is written.
 */
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, posix, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { gitReadOnlyEnv } from "../env.ts";
import { LFS_EXTENSIONS, lfsFilters } from "../gitlfs.ts";
import { readLibrary } from "../library/maintain.ts";
import { libraryOriginSchema } from "../origin.ts";
import {
  assetFiles,
  cardFiles,
  isPublicRepository,
  isRestricted,
  readStorageField,
  relPosix,
  storageField,
  trackedOf,
} from "../storage.ts";
import type { StorageSettings } from "../storage.ts";
import { realOf } from "../handoff.ts";
import { libraryConfig } from "../library/write.ts";
import { inGitDir } from "../paths.ts";
import { isInside } from "../settings.ts";
import type { TargetProfile } from "../types.ts";
import { listTarget, usageRead } from "./usage.ts";
import { resolveHandoff } from "./presets/index.ts";
import type { DoctorContext, DoctorFinding, PresetRegistry } from "./presets/index.ts";

const execGit = promisify(execFile);

/** Git told not to write anything, such as a refreshed index. */
const GIT_ENV = gitReadOnlyEnv();

export interface DoctorInput {
  profile: TargetProfile;
  targetDir: string;
  registry: PresetRegistry;
  stateDir: string;
  /** The settings' directory: like the state directory, never read or listed. */
  configDir: string;
  /** The settings' `storage` block: which repositories are public (src/storage.ts). */
  storage?: StorageSettings;
}

export interface DoctorReport {
  findings: Array<DoctorFinding & { presets: string[] }>;
  errors: Array<{ preset: string; error: string }>;
}

/** The findings of every preset of the profile that has a `doctor`, merged and sorted. */
export async function projectDoctor(input: DoctorInput): Promise<DoctorReport> {
  const { profile, registry } = input;
  const presets = resolveHandoff(profile, registry).filter((p) => p.preset.doctor !== undefined);
  const root = resolve(input.targetDir);
  const realTarget = realOf(root);
  const guarded = [input.configDir, input.stateDir].map((dir) => realOf(resolve(dir)));
  const read = usageRead(root, realTarget, guarded);
  const ctx: DoctorContext = {
    profile,
    list: (dir) => listTarget(root, realTarget, dir, guarded),
    tracked: (dir) => tracked(root, realTarget, dir, guarded),
    lfs: (paths) => lfsPaths(root, realTarget, paths),
  };
  const merged = new Map<string, DoctorFinding & { presets: string[] }>();
  const errors: DoctorReport["errors"] = [];
  const core = await libraryLfsFinding(profile, root, ctx);
  if (core !== undefined) {
    merged.set(JSON.stringify([core.code, core.path, null, core.problem, core.correction]), {
      ...core,
      presets: ["core"],
    });
  }
  for (const finding of await restrictedMediaFindings(profile, root, input.storage)) {
    merged.set(JSON.stringify([finding.code, finding.path, null]), {
      ...finding,
      presets: ["core"],
    });
  }
  for (const { preset, options } of presets) {
    try {
      for (const finding of await preset.doctor!(ctx, options, read)) {
        const key = JSON.stringify([
          finding.code,
          finding.path,
          finding.line ?? null,
          finding.problem,
          finding.correction,
        ]);
        const have = merged.get(key);
        if (have === undefined) merged.set(key, { ...finding, presets: [preset.name] });
        else if (!have.presets.includes(preset.name)) have.presets.push(preset.name);
      }
    } catch (error) {
      errors.push({
        preset: preset.name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { findings: sortFindings([...merged.values()]), errors };
}

/** Sorts findings in place by path, line and code, the order the doctor report lists them in. */
export function sortFindings<T extends DoctorFinding>(findings: T[]): T[] {
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return findings.sort(
    (a, b) => order(a.path, b.path) || (a.line ?? 0) - (b.line ?? 0) || order(a.code, b.code),
  );
}

/**
 * Restricted media Git tracks in a repository the settings call public (issue #684): each file of a
 * private or local asset that `git ls-files` names. The level is derived as hand-off derives it:
 * the stricter of the origin's default and the card's recorded level, so a card handed off before
 * it recorded `storage` is checked too; its files are the recorded ones, else its media and the
 * binary files beside it.
 */
async function restrictedMediaFindings(
  profile: TargetProfile,
  root: string,
  storage: StorageSettings | undefined,
): Promise<DoctorFinding[]> {
  if (storage === undefined || !(await inWorkTree(root)) || !isPublicRepository(root, storage))
    return [];
  let state: Awaited<ReturnType<typeof readLibrary>>;
  try {
    state = await readLibrary(profile, root);
  } catch {
    return [];
  }
  const findings: DoctorFinding[] = [];
  for (const asset of state.assets) {
    const data = asset.card?.parsed.data;
    if (data === undefined || typeof data["resource"] !== "string") continue;
    const origin = libraryOriginSchema.safeParse(data["origin"]);
    const lock = data["lock"] as { sha256?: unknown } | undefined;
    const beside = () =>
      assetFiles(asset.cardPath, data["resource"] as string, String(lock?.sha256 ?? ""));
    const field = storageField(
      origin.success ? origin.data : undefined,
      readStorageField(data["storage"]),
      beside,
    );
    if (!isRestricted(field.level)) continue;
    let files: string[];
    try {
      files = cardFiles(asset.cardPath, field, state.config.root).map((file) => file.abs);
    } catch {
      // A recorded path outside the library is not followed; the media beside the card still is.
      try {
        files = cardFiles(asset.cardPath, { ...field, files: beside() }, state.config.root).map(
          (file) => file.abs,
        );
      } catch {
        continue;
      }
    }
    for (const abs of trackedOf(root, files)) {
      const rel = relPosix(root, abs);
      findings.push({
        code: "restricted-media-tracked",
        path: rel,
        problem: `${asset.id} is ${field.level}, and Git tracks its media in a repository the settings call public`,
        correction: `run git rm --cached -- ${rel} and commit; remove it from the published history too, and keep it in the store (assetgrove storage push)`,
      });
    }
  }
  return findings;
}

/**
 * The library's managed block no longer routes every LFS type to LFS (a type added since init); a
 * type `.gitattributes` keeps out of LFS explicitly (`-filter`) is not counted.
 */
async function libraryLfsFinding(
  profile: TargetProfile,
  root: string,
  ctx: DoctorContext,
): Promise<DoctorFinding | undefined> {
  let library: ReturnType<typeof libraryConfig>;
  try {
    library = libraryConfig(profile, root);
  } catch {
    return undefined;
  }
  const file = join(library.root, ".gitattributes");
  if (!existsSync(file)) return undefined;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  if (!text.split(/\r?\n/).some((line) => line.startsWith("# BEGIN assetgrove"))) return undefined;
  if (!(await inWorkTree(root))) return undefined;
  const prefix = library.rootRel === "" ? "" : `${library.rootRel}/`;
  const probes = LFS_EXTENSIONS.map((ext) => `${prefix}assetgrove-doctor-probe.${ext}`);
  const stored = new Set(await ctx.lfs(probes));
  // A type the repository keeps out of LFS on purpose (`-filter`) is its own choice, not outdated.
  const filters = lfsFilters(root, probes);
  const missing = LFS_EXTENSIONS.filter(
    (_, i) => !stored.has(probes[i]!) && filters?.get(probes[i]!) !== "other",
  );
  if (missing.length === 0) return undefined;
  const list = missing.map((ext) => `.${ext}`).join(", ");
  return {
    code: "lfs-rules-outdated",
    path: `${prefix}.gitattributes`,
    problem: `Git does not store ${list} files in the library in Git LFS`,
    correction: `run assetgrove init again to update its managed block, or add ${missing
      .map((ext) => `\`*.${ext} filter=lfs diff=lfs merge=lfs -text\``)
      .join(", ")}`,
  };
}

async function inWorkTree(root: string): Promise<boolean> {
  try {
    const { stdout } = await execGit("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: root,
      env: GIT_ENV,
    });
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

/** A target-relative path made with `/`, or undefined when it leaves the target or is in `.git`. */
function inTarget(root: string, path: string): string | undefined {
  if (isAbsolute(path)) return undefined;
  const rel = posix.normalize(path.replaceAll("\\", "/") || ".");
  if (rel === ".." || rel.startsWith("../") || rel.startsWith("/") || inGitDir(rel))
    return undefined;
  return relative(root, resolve(root, rel)) === "" && rel !== "." ? undefined : rel;
}

async function tracked(
  root: string,
  realTarget: string,
  dir: string,
  guarded: string[],
): Promise<string[]> {
  const rel = inTarget(root, dir);
  if (rel === undefined) return [];
  const start = realOf(join(root, ...rel.split("/")));
  if (!isInside(start, realTarget) || guarded.some((g) => isInside(start, g))) return [];
  let stdout: string;
  try {
    ({ stdout } = await execGit("git", ["--literal-pathspecs", "ls-files", "-z", "--", rel], {
      cwd: root,
      env: GIT_ENV,
      maxBuffer: 1 << 28,
    }));
  } catch {
    return [];
  }
  return stdout
    .split("\0")
    .filter(
      (p) =>
        p !== "" &&
        !inGitDir(p) &&
        !guarded.some((g) => isInside(realOf(join(root, ...p.split("/"))), g)),
    )
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

async function lfsPaths(
  root: string,
  realTarget: string,
  paths: readonly string[],
): Promise<string[]> {
  const asked = [
    ...new Set(
      paths.flatMap((p) => {
        const rel = inTarget(root, p);
        return rel === undefined || rel === "." ? [] : [rel];
      }),
    ),
  ];
  if (asked.length === 0 || realTarget === "") return [];
  const out = await new Promise<string>((done) => {
    const child = spawn("git", ["--literal-pathspecs", "check-attr", "-z", "--stdin", "filter"], {
      cwd: root,
      env: GIT_ENV,
    });
    let text = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (text += chunk));
    child.on("error", () => done(""));
    child.on("close", (code) => done(code === 0 ? text : ""));
    child.stdin.on("error", () => {});
    child.stdin.end(asked.join("\0") + "\0");
  });
  const fields = out.split("\0");
  const found: string[] = [];
  for (let i = 0; i + 2 < fields.length; i += 3)
    if (fields[i + 2] === "lfs") found.push(fields[i]!);
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
