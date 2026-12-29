import { InputError, ProviderError } from "../errors.ts";
import { FACINGS, checkFacing, isFacing, mirrorFacing } from "../animation/facing.ts";
import { type Caller, collectCalls } from "../calls.ts";
import type { PlannedCall } from "../generators/generator.ts";
import type { ImageSend } from "../local-use.ts";
import { routesOf, type PlanJob } from "../runs/plan.ts";
import { visionForecastUsd } from "../routes.ts";
import type { Routes } from "../routes.ts";
import type { CallRecord, LoadedReference, Size } from "../types.ts";
import type { FamilyGroup, Grouping } from "./types.ts";

export interface GroupingPromptInput {
  frameIds: number[];
  subject?: string;
  subjectDescription?: string;
  /** Suggested family names, from the caller. */
  hints?: string[];
  /** Roles of the reference images, in the order attached after the contact sheet. */
  referenceRoles?: string[];
}

const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

function normaliseName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function buildGroupingPrompt(input: GroupingPromptInput): string {
  const lines = [
    `You are grouping the frames of a sprite sheet${input.subject ? ` of "${input.subject}"` : ""} into animation families.`,
    ...(input.subjectDescription ? [`Subject: ${input.subjectDescription}`] : []),
    `Image 1 is a contact sheet of the cleaned, registered frames, each numbered below it. The frame numbers are: ${input.frameIds.join(", ")}.`,
    ...(input.referenceRoles ?? []).map(
      (role, i) => `Image ${i + 2} is a reference with role "${role}".`,
    ),
    "Propose animation families: each lists its frames in play order.",
    "If one family is a horizontal mirror of another (for example a left walk that is the right walk flipped), set mirrorOf to the other family's name and give no frames; do this only when it fits, otherwise list the family's own frames.",
    `For each family that shows the subject facing one way, give its action (lowercase, for example walk) and its facing, one of ${FACINGS.join(", ")}; a mirror faces the opposite side.`,
    ...(input.hints && input.hints.length > 0
      ? [`Suggested family names, to use where they fit: ${input.hints.join(", ")}.`]
      : []),
    "Name families in lowercase-hyphenated form. Give a short reason for each family. List frames that belong to no family in unassigned.",
    'Reply with ONLY a JSON object, no other text: {"families":[{"name":"...","frames":[1,2],"mirrorOf":"...","action":"...","facing":"...","reason":"..."}],"unassigned":[...],"notes":"..."}',
  ];
  return lines.join("\n");
}

export function parseGrouping(text: string, frameIds: number[]): Grouping {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  } catch {
    parsed = undefined;
  }
  const rawFamilies = (parsed as { families?: unknown } | null | undefined)?.families;
  if (!Array.isArray(rawFamilies)) {
    throw new ProviderError("the vision reply contained no JSON object with a families array");
  }
  const known = new Set(frameIds);
  const notes: string[] = [];
  const raw = parsed as { notes?: unknown };
  if (typeof raw.notes === "string" && raw.notes) notes.push(raw.notes);

  const families: FamilyGroup[] = [];
  const mirrors = new Map<FamilyGroup, string>();
  for (const item of rawFamilies) {
    const f = item as Record<string, unknown> | null;
    if (!f || typeof f.name !== "string") continue;
    const name = normaliseName(f.name);
    if (!name || families.some((g) => g.name === name)) {
      notes.push(`dropped family "${f.name}": empty or duplicate name`);
      continue;
    }
    const reason = typeof f.reason === "string" && f.reason.trim() ? f.reason : "no reason given";
    const family: FamilyGroup = { name, reason };
    if (Array.isArray(f.frames)) {
      const seen = new Set<number>();
      const frames: number[] = [];
      for (const id of f.frames) {
        if (typeof id !== "number" || !known.has(id)) {
          notes.push(`family "${name}": dropped unknown frame ${String(id)}`);
        } else if (seen.has(id)) {
          notes.push(`family "${name}": dropped duplicate frame ${id}`);
        } else {
          seen.add(id);
          frames.push(id);
        }
      }
      family.frames = frames;
    }
    const action = typeof f.action === "string" ? normaliseName(f.action) : "";
    if (action && isFacing(f.facing)) {
      family.action = action;
      family.facing = f.facing;
    } else if (f.action !== undefined || f.facing !== undefined) {
      notes.push(
        `family "${name}": dropped action and facing, which need both a name and a valid facing`,
      );
    }
    if (typeof f.mirrorOf === "string" && f.mirrorOf.trim()) mirrors.set(family, f.mirrorOf);
    families.push(family);
  }
  for (const [family, target] of mirrors) {
    const targetName = normaliseName(target);
    if (targetName !== family.name && families.some((g) => g.name === targetName)) {
      family.mirrorOf = targetName;
    } else {
      notes.push(
        `family "${family.name}": dropped mirrorOf "${target}", which names no other family`,
      );
    }
  }

  fillMirrorFacings(families);

  const used = new Set(families.flatMap((f) => f.frames ?? []));
  const unassigned = frameIds.filter((id) => !used.has(id));
  return {
    status: "proposed",
    families,
    unassigned,
    ...(notes.length > 0 && { notes: notes.join("; ") }),
  };
}

/**
 * The most output tokens, thinking included, a grouping proposal may return: about 1.5
 * times the largest measured, 15,910 on a 16-frame sheet (the most frames a built-in template
 * takes) at the model's default thinking. With the gateway's `vision` prices it is at most $0.0737.
 */
export const GROUPING_MAX_OUTPUT_TOKENS = 24_576;
/** The plan's allowance for the grouping prompt, which the plan cannot write before the sheet. */
export const GROUPING_PLAN_PROMPT_BYTES = 4096;
/** The plan's allowance for the images the grouping call sends: the contact sheet and 3 references. */
export const GROUPING_PLAN_IMAGES = 4;

/**
 * The grouping proposal as a plan forecasts it: on a route with token prices, the most a call
 * within the plan's allowance can cost (the call itself reserves the bound for what it sends);
 * on any other route, the route's estimate.
 */
export function planGroupingCall(routes: Routes): PlannedCall {
  const route = routes.vision as Routes["vision"] | undefined;
  if (!route) throw new InputError('no model route for operation "vision"');
  return {
    operation: "vision",
    model: route.model,
    estimatedCostUsd:
      visionForecastUsd(route, {
        promptBytes: GROUPING_PLAN_PROMPT_BYTES,
        images: GROUPING_PLAN_IMAGES,
        maxOutputTokens: GROUPING_MAX_OUTPUT_TOKENS,
      }) ?? route.estimatedCostUsd,
  };
}

/** The contact sheet is made during import. Only the subject references come from the bible. */
export function groupingSends(
  references: readonly { path: string }[],
  baseDir: string,
  jobs: readonly PlanJob[],
): ImageSend[] {
  const routes = routesOf(jobs.filter((job) => job.operation === "vision"));
  return references.map(({ path }) => ({ path, baseDir, routes }));
}

export async function proposeGrouping(
  call: Caller,
  contact: LoadedReference,
  references: LoadedReference[],
  input: GroupingPromptInput,
): Promise<Grouping> {
  const prompt = buildGroupingPrompt(input);
  const calls: CallRecord[] = [];
  const text = await collectCalls(calls, () =>
    call.vision("vision", prompt, [contact, ...references], {
      maxOutputTokens: GROUPING_MAX_OUTPUT_TOKENS,
    }),
  );
  const grouping = parseGrouping(text, input.frameIds);
  const record = calls.at(-1);
  if (record) grouping.proposedBy = { model: record.model, requestId: record.requestId };
  return grouping;
}

export function checkConfirmed(grouping: unknown, frameIds: number[]): Grouping {
  const g = grouping as Partial<Grouping> | null;
  if (!g || typeof g !== "object") throw new InputError("the grouping file is not an object");
  if (g.status !== "confirmed") {
    throw new InputError(
      'the grouping is not confirmed: review the proposal, edit it as needed, and set status to "confirmed"',
    );
  }
  if (!Array.isArray(g.families) || g.families.length === 0) {
    throw new InputError("the grouping has no families");
  }
  const known = new Set(frameIds);
  const byName = new Map<string, FamilyGroup>();
  for (const f of g.families) {
    if (!f || typeof f.name !== "string" || !NAME_PATTERN.test(f.name)) {
      throw new InputError(
        `family name ${JSON.stringify(f?.name)} must be lowercase letters, digits and hyphens`,
      );
    }
    if (byName.has(f.name)) throw new InputError(`duplicate family name "${f.name}"`);
    byName.set(f.name, f);
  }
  for (const f of g.families) {
    const hasFrames = Array.isArray(f.frames) && f.frames.length > 0;
    const hasMirror = f.mirrorOf !== undefined;
    if (f.template !== undefined && typeof f.template !== "string") {
      throw new InputError(
        `family "${f.name}": template must be a motion template's name, or "none"`,
      );
    }
    if (hasFrames && hasMirror) {
      throw new InputError(`family "${f.name}" has both frames and mirrorOf; use one`);
    }
    if (!hasFrames && !hasMirror) {
      throw new InputError(`family "${f.name}" has neither frames nor mirrorOf`);
    }
    checkFacing(`family "${f.name}"`, f);
    checkLayout(f);
    if (hasFrames) {
      for (const id of f.frames ?? []) {
        if (!known.has(id))
          throw new InputError(`family "${f.name}" names unknown frame ${String(id)}`);
      }
    } else {
      const target = typeof f.mirrorOf === "string" ? byName.get(f.mirrorOf) : undefined;
      if (!target || target === f) {
        throw new InputError(
          `family "${f.name}" mirrors "${String(f.mirrorOf)}", which is not another family`,
        );
      }
      if (target.mirrorOf !== undefined || !target.frames || target.frames.length === 0) {
        throw new InputError(
          `family "${f.name}" mirrors "${target.name}", which has no frames of its own (no mirror chains)`,
        );
      }
      if (f.facing && target.facing && f.facing !== mirrorFacing(target.facing)) {
        throw new InputError(
          `family "${f.name}" faces ${f.facing}, but a mirror of "${target.name}" (${target.facing}) faces ${mirrorFacing(target.facing)}`,
        );
      }
    }
  }
  fillMirrorFacings(g.families as FamilyGroup[]);
  fillMirrorFields(g.families as FamilyGroup[]);
  return g as Grouping;
}

function checkLayout(f: FamilyGroup): void {
  const { frame, durationMs, fields } = f as {
    frame?: unknown;
    durationMs?: unknown;
    fields?: unknown;
  };
  if (
    fields !== undefined &&
    (fields === null || typeof fields !== "object" || Array.isArray(fields))
  ) {
    throw new InputError(`family "${f.name}": fields must be an object`);
  }
  if (frame !== undefined) {
    const { width, height } = (frame ?? {}) as { width?: unknown; height?: unknown };
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      (width as number) <= 0 ||
      (height as number) <= 0
    ) {
      throw new InputError(
        `family "${f.name}": frame must be {"width": n, "height": n}, positive whole pixels`,
      );
    }
  }
  const { anchor } = f as { anchor?: unknown };
  if (anchor !== undefined) {
    const { x, y } = (anchor ?? {}) as { x?: unknown; y?: unknown };
    const sized = frame as Size | undefined;
    if (
      sized === undefined ||
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      (x as number) < 0 ||
      (y as number) < 0 ||
      (x as number) >= sized.width ||
      (y as number) >= sized.height
    ) {
      throw new InputError(
        `family "${f.name}": anchor must be {"x": n, "y": n}, a pixel of the family's own frame (set frame too)`,
      );
    }
  }
  if (durationMs !== undefined && !(typeof durationMs === "number" && durationMs > 0)) {
    throw new InputError(`family "${f.name}": durationMs must be a positive number`);
  }
}

/** Gives each mirror with no facing of its own its source's action and the mirrored facing. */
function fillMirrorFacings(families: FamilyGroup[]): void {
  for (const family of families) {
    const source = families.find((g) => g.name === family.mirrorOf);
    if (family.facing === undefined && source?.action && source.facing) {
      family.action = source.action;
      family.facing = mirrorFacing(source.facing);
    }
  }
}

/**
 * Gives each mirror its source's `fields` under its own, merged key by key, so both sides of one
 * animation hand off with the same target fields (footprint, semantic) except where the mirror
 * states its own.
 */
function fillMirrorFields(families: FamilyGroup[]): void {
  for (const family of families) {
    if (family.mirrorOf === undefined) continue;
    const source = families.find((g) => g.name === family.mirrorOf);
    if (source?.fields !== undefined) family.fields = { ...source.fields, ...family.fields };
  }
}

export function familyFrames(
  grouping: Grouping,
  name: string,
): { frames: number[]; mirrored: boolean } {
  const family = grouping.families.find((f) => f.name === name);
  if (!family) throw new InputError(`no family named "${name}"`);
  if (family.mirrorOf !== undefined) {
    const target = grouping.families.find((f) => f.name === family.mirrorOf);
    if (!target?.frames)
      throw new InputError(`family "${name}" mirrors "${family.mirrorOf}", which has no frames`);
    return { frames: [...target.frames], mirrored: true };
  }
  return { frames: [...(family.frames ?? [])], mirrored: false };
}
