/**
 * Which way an animation family faces (#690): one of a named set of directions, so a game asks for
 * "walk, facing north" whatever the character's sheet looked like. The four cardinal directions come
 * first; the eight-direction set adds the diagonals. A faced family also names its action, and its
 * engine animation is named `<action>_<facing>` (docs/animation.md#facing), by the engine pack's
 * hand-off (the Godot pack's `animationName`).
 */
import { InputError } from "../errors.ts";
import type { TargetProfile } from "../types.ts";

/** Every facing, the four cardinal directions first. Single words, so `<action>_<facing>` splits at its last `_`. */
export const FACINGS = [
  "north",
  "east",
  "south",
  "west",
  "northeast",
  "southeast",
  "southwest",
  "northwest",
] as const;

export type Facing = (typeof FACINGS)[number];

/** The named facing sets a target profile requires. */
export const FACING_SETS: Record<string, readonly Facing[]> = {
  four: FACINGS.slice(0, 4),
  eight: FACINGS,
};

export function isFacing(value: unknown): value is Facing {
  return typeof value === "string" && (FACINGS as readonly string[]).includes(value);
}

const MIRRORED: Record<Facing, Facing> = {
  north: "north",
  south: "south",
  east: "west",
  west: "east",
  northeast: "northwest",
  northwest: "northeast",
  southeast: "southwest",
  southwest: "southeast",
};

/** The facing of a family's horizontal mirror: east and west swap, north and south stay. */
export function mirrorFacing(facing: Facing): Facing {
  return MIRRORED[facing];
}

/**
 * Refuses a spec or family whose `action` and `facing` do not go together: both or neither, the
 * facing one of FACINGS and the action a non-empty name.
 */
export function checkFacing(where: string, value: { action?: unknown; facing?: unknown }): void {
  const { action, facing } = value;
  if (action === undefined && facing === undefined) return;
  if (!isFacing(facing))
    throw new InputError(`${where}: facing must be one of ${FACINGS.join(", ")}`);
  if (typeof action !== "string" || !/^[a-z0-9][a-z0-9_-]*$/.test(action))
    throw new InputError(
      `${where}: a family with a facing names its action, in lowercase words joined by - or _`,
    );
}

/** What the target profile's `animation.facings` requires of every character. */
export interface FacingRequirement {
  /** The facing set every required action has. */
  set: keyof typeof FACING_SETS;
  /** The actions that need every facing of the set; unset, every action a character has a facing of. */
  actions?: string[];
  /** The facings to generate rather than mirror when a family is filled (`animation.facings.generate`). */
  generate?: Facing[];
}

/** Refuses a generate list with a facing the set does not have; returns it typed. */
export function checkGenerate(
  where: string,
  set: keyof typeof FACING_SETS,
  value: unknown,
): Facing[] {
  const facings = FACING_SETS[set] as readonly Facing[];
  if (!Array.isArray(value) || value.some((f) => !facings.includes(f as Facing)))
    throw new InputError(
      `${where} must be a list of facings of the ${set} set: ${facings.join(", ")}`,
    );
  return value as Facing[];
}

/** The profile's facing requirement, validated; undefined when it sets none. */
export function facingRequirement(
  profile: Pick<TargetProfile, "animation">,
): FacingRequirement | undefined {
  const raw = profile.animation?.facings as unknown;
  if (raw === undefined) return undefined;
  const r = raw as { set?: unknown; actions?: unknown; generate?: unknown } | null;
  if (
    !r ||
    typeof r !== "object" ||
    typeof r.set !== "string" ||
    !Object.hasOwn(FACING_SETS, r.set)
  )
    throw new InputError(
      `animation.facings.set must be one of ${Object.keys(FACING_SETS).join(", ")}`,
    );
  if (
    r.actions !== undefined &&
    (!Array.isArray(r.actions) || r.actions.some((a) => typeof a !== "string" || a === ""))
  )
    throw new InputError("animation.facings.actions must be a list of action names");
  return {
    set: r.set,
    ...(r.actions !== undefined && { actions: r.actions as string[] }),
    ...(r.generate !== undefined && {
      generate: checkGenerate("animation.facings.generate", r.set, r.generate),
    }),
  };
}

/** One animation family a character has, as a card records it. */
export interface CharacterFamily {
  subject: string;
  action?: string;
  facing?: string;
}

/** A facing a character lacks: the subject, the action and the facing its profile requires. */
export interface MissingFacing {
  subject: string;
  action: string;
  facing: Facing;
}

/**
 * The facings each character lacks under `requirement`. A character is a subject with at least one
 * animation family; it needs, for each required action (unset: each action it has a facing of),
 * every facing of the set.
 */
export function missingFacings(
  families: readonly CharacterFamily[],
  requirement: FacingRequirement,
): MissingFacing[] {
  const set = FACING_SETS[requirement.set] as readonly Facing[];
  const bySubject = new Map<string, Map<string, Set<string>>>();
  for (const f of families) {
    const actions = bySubject.get(f.subject) ?? new Map<string, Set<string>>();
    bySubject.set(f.subject, actions);
    if (f.action !== undefined && f.facing !== undefined) {
      const facings = actions.get(f.action) ?? new Set<string>();
      facings.add(f.facing);
      actions.set(f.action, facings);
    }
  }
  const missing: MissingFacing[] = [];
  for (const subject of [...bySubject.keys()].sort()) {
    const actions = bySubject.get(subject) as Map<string, Set<string>>;
    const required = requirement.actions ?? [...actions.keys()].sort();
    for (const action of required) {
      const has = actions.get(action);
      for (const facing of set) if (!has?.has(facing)) missing.push({ subject, action, facing });
    }
  }
  return missing;
}
