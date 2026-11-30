/**
 * The target's current profile at pick (issue #659). A run hands off from the profile snapshot
 * taken at stage time; pick compares it, field by field, with the target's profile as it is now
 * (`--profile`, else `<target>/.assetgrove/profile.json`). When they differ only in hand-off fields
 * (the `manifest` and `layout` templates, a kind's `layout` override and the `validator`), pick
 * hands off with the current profile; any other difference exits 2 `plan_changed`, naming every
 * differing field. The comparison is exact: canonical JSON, never a judgement.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { withSettingsLoudness } from "../audio/profile.ts";
import { InputError } from "../errors.ts";
import { PROFILE_PATH } from "../init.ts";
import { loadProfile } from "../inputs.ts";
import { canonicalJson } from "../library/canonical.ts";
import { sha256 } from "../request.ts";
import type { AudioLoudness } from "../audio/profile.ts";
import type { TargetProfile } from "../types.ts";

/** The target's profile file as it is now: its real path, the sha256 of its bytes and its value. */
export interface CurrentProfile {
  path: string;
  sha256: string;
  value: TargetProfile;
}

/** What a pick records of the current profile it used: the file, its hash and the fields taken. */
export interface CurrentProfileRecord {
  path: string;
  sha256: string;
  fields: string[];
}

/** A current profile that differs from the run's snapshot outside the hand-off fields. */
export class ProfileChangedError extends InputError {
  readonly code = "plan_changed";
  readonly fields: string[];
  constructor(path: string, runId: string, fields: string[]) {
    super(
      `the target profile ${path} differs from run ${runId}'s snapshot outside the hand-off fields ` +
        `(manifest, layout, validator): ${fields.join(", ")}; stage again, or restore these fields`,
    );
    this.name = "ProfileChangedError";
    this.fields = fields;
  }
}

/**
 * The target's current profile: `profile` when named (it must load), else the target's
 * `.assetgrove/profile.json` when it exists, else undefined (pick uses the snapshot alone). The
 * developer settings' loudness is merged as stage merged it into the snapshot.
 */
export async function readCurrentProfile(
  profile: string | undefined,
  targetDir: string,
  loudness: AudioLoudness | undefined,
): Promise<CurrentProfile | undefined> {
  const path = resolve(profile ?? join(targetDir, PROFILE_PATH));
  if (profile === undefined && !existsSync(path)) return undefined;
  const { value } = await loadProfile(path);
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(path));
  } catch (error) {
    throw new InputError(`cannot read the target profile ${path}`, { cause: error });
  }
  return { path, sha256: sha256(bytes), value: withSettingsLoudness(value, loudness) };
}

/** The hand-off field a dotted path belongs to, or undefined when it is not one. */
function handoffField(path: string): string | undefined {
  const [head, kind, field] = path.split(".");
  if (head === "manifest" || head === "layout" || head === "validator") return head;
  if (head === "kinds" && kind !== undefined && field === "layout") return `kinds.${kind}.layout`;
  return undefined;
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** Every dotted path where `a` and `b` differ: plain objects field by field, anything else whole. */
export function profileDifferences(a: unknown, b: unknown, at = ""): string[] {
  if (isPlain(a) && isPlain(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    return keys.flatMap((key) => {
      const path = at === "" ? key : `${at}.${key}`;
      // A whole hand-off field is one difference, however deep inside it the change is.
      if (handoffField(path) === path) return canonical(a[key]) === canonical(b[key]) ? [] : [path];
      return profileDifferences(a[key], b[key], path);
    });
  }
  return canonical(a) === canonical(b) ? [] : [at];
}

const canonical = (v: unknown): string => (v === undefined ? "" : canonicalJson(v));

/**
 * The profile a pick hands off with: the snapshot when there is no current profile or it is the
 * same; the current one, with the record of the hand-off fields it changed, when it differs only
 * in those; else a ProfileChangedError naming every other differing field.
 */
export function pickProfile(
  snapshot: TargetProfile,
  current: CurrentProfile | undefined,
  runId: string,
): { profile: TargetProfile; record?: CurrentProfileRecord } {
  if (current === undefined) return { profile: snapshot };
  const differences = profileDifferences(snapshot, current.value);
  const other = differences.filter((path) => handoffField(path) === undefined);
  if (other.length > 0) throw new ProfileChangedError(current.path, runId, other);
  if (differences.length === 0) return { profile: snapshot };
  return {
    profile: current.value,
    record: { path: current.path, sha256: current.sha256, fields: differences },
  };
}
