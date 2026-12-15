/**
 * Which library clip a requested animation family is (#378). A family that is exactly a key of the
 * clip route's library for the gait is planned with no call. Any other family is put to one typed
 * choice decision: the family, the gait and the gait's library clips, answering which clip it is or
 * none. A clip chosen with a reported probability of at least `CLIP_MAP_MIN_PROBABILITY` is
 * planned under the requested family's name; none, a lower probability or no reported probability
 * leaves the family reported missing. A run decides each family once, whatever its candidate count.
 * `clipDeliveries` says the same of each family before the run, from the routes and the profile, and
 * a missing family names the decision that was paid for it (#1090).
 */
import type { Caller } from "../calls.ts";
import type { AskOrder } from "../concurrent.ts";
import { ProviderError } from "../errors.ts";
import { CLIP_MAP_OPERATION } from "../routes.ts";
import type { Route } from "../routes.ts";
import type { TargetProfile } from "../types.ts";
import type { ClipPlan } from "./qa.ts";
import type { CharacterSpec } from "./profile.ts";

export const CLIP_MAP_MIN_PROBABILITY = 0.5;
export const CLIP_MAP_NONE = "none";

type Library = NonNullable<Route["library"]>[string];

export interface MappedClip {
  family: string;
  key: string;
  clip: string;
  probability: number;
  model: string;
}

/** A requested family no clip was delivered for. */
export interface MissingClip {
  family: string;
  why: string;
  /**
   * The `clip-map` decision the run paid for the family (#1090): its call, and what it cost. A run
   * decides a family once, so every candidate that lists the family names the same call. Absent
   * when no call was made for it. Recorded in the candidate's provenance
   * (`parameters.missingClips`), not in its output fields.
   */
  decision?: { operation: string; model: string; requestId: string; costUsd: number };
}

export interface ClipPlans {
  planned: Array<ClipPlan & { clip: string }>;
  missing: MissingClip[];
  mapped: MappedClip[];
}

interface Decided {
  choice: string;
  probability?: number;
  model: string;
  /** The decision's call, as its record names it, and what it cost. */
  requestId: string;
  costUsd: number;
}

/** Decisions of a run by family, gait and clip route model; shared by the run's candidates. */
export class ClipMapCache {
  readonly #memory = new Map<string, Decided>();
  readonly #pending = new Map<string, Promise<Decided>>();
  readonly #order: AskOrder | undefined;

  /** With an `order`, the lowest-indexed candidate that asks makes each decision (#878). */
  constructor(order?: AskOrder) {
    this.#order = order;
  }

  get(family: string, gait: string, routeModel: string): Decided | undefined {
    return this.#memory.get(JSON.stringify([family, gait, routeModel]));
  }

  /**
   * The cached decision, else the one `decide` makes for the asker at `index`. Concurrent askers
   * share one decision, made by the lowest-indexed that asks; a failure is not kept.
   */
  async resolve(
    family: string,
    gait: string,
    routeModel: string,
    decide: () => Promise<Decided>,
    index?: number,
  ): Promise<Decided> {
    const key = JSON.stringify([family, gait, routeModel]);
    for (;;) {
      const held = this.#memory.get(key);
      if (held) return held;
      const waiting = this.#pending.get(key);
      if (waiting) {
        try {
          return await waiting;
        } catch {
          continue;
        }
      }
      const blocked = this.#order?.blocked(index);
      if (blocked === undefined) break;
      await blocked;
    }
    const deciding = decide().then((decided) => {
      this.#memory.set(key, decided);
      return decided;
    });
    this.#pending.set(key, deciding);
    const done = () => this.#pending.delete(key);
    deciding.then(done, done);
    this.#order?.started();
    return deciding;
  }

  set(family: string, gait: string, routeModel: string, decided: Decided): void {
    this.#memory.set(JSON.stringify([family, gait, routeModel]), decided);
  }
}

function libraryOf(route: Route | undefined, gait: string): Library {
  return route?.library?.[gait] ?? {};
}

function isClip(entry: Library[string] | undefined): entry is Library[string] {
  return entry !== undefined && typeof entry.clip === "string";
}

/** The requested families that need a clip-map decision: not a library key, in a gait with clips. */
export function familiesToMap(character: CharacterSpec, route: Route | undefined): string[] {
  const library = libraryOf(route, character.gait);
  if (Object.keys(library).length === 0) return [];
  return character.clips.filter(
    (family) => !(Object.hasOwn(library, family) && isClip(library[family])),
  );
}

/** Which requested families the library has by exact key; every other family is missing. */
export function clipPlan(
  character: CharacterSpec,
  route: Route | undefined,
): Pick<ClipPlans, "planned" | "missing"> {
  const library = libraryOf(route, character.gait);
  const planned: ClipPlans["planned"] = [];
  const missing: ClipPlans["missing"] = [];
  for (const family of character.clips) {
    const entry = Object.hasOwn(library, family) ? library[family] : undefined;
    if (isClip(entry)) planned.push({ family, clip: entry.clip, loop: entry.loop === true });
    else missing.push({ family, why: noClip(route, character.gait, family) });
  }
  return { planned, missing };
}

function noClip(route: Route | undefined, gait: string, family: string): string {
  return `the ${route?.model ?? "clip route"} library has no close ${gait} clip for "${family}"`;
}

/** Why a shared rig makes no clip for a family: the target declares neither a gait nor a motion. */
export function noGaitOrMotion(family: string): string {
  return (
    `the target declares no gait profile or motion for "${family}" ` +
    `(model3d.gaits.${family} or model3d.motions.${family})`
  );
}

/** Where a run lists a family it did not deliver, in its result and in `run.json`. */
export const MISSING_CLIPS_FIELD = "candidates[].fields.missingClips";

/**
 * What `stage --dry-run` says of one requested clip family before anything is paid (#1090):
 * whether it is delivered, may be missing or will be, and what it adds to the forecast.
 */
export interface ClipDelivery {
  family: string;
  /**
   * `direct`: delivered with no decision. `map`: one `clip-map` decision tries a library clip, and
   * the family is listed in `missingClips` when it chooses none or is under `minProbability`.
   * `cannot`: listed in `missingClips` for certain.
   */
  delivery: "direct" | "map" | "cannot";
  /** What delivers or decides it: the clip route's library, a decision, or the target's own rig. */
  by: "library" | "clip-map" | "gait" | "motion" | "none";
  why: string;
  /** A `direct` library family: the provider's clip, and whether it loops. */
  clip?: string;
  loop?: boolean;
  /** `map`: the least reported probability a chosen clip is delivered at. */
  minProbability?: number;
  /** `map` and `cannot`: the families that are `direct` here, as the spec's `clips` names them. */
  directFamilies?: string[];
  /** What the family adds to the forecast: its decision once, and its clip call per candidate. */
  forecastUsd: number;
  /** `map` and `cannot`: what of `forecastUsd` is charged when the family comes back missing. */
  ifMissingUsd?: number;
  /** `map` and `cannot`: where the run lists the family when it is missing. */
  missingField?: string;
}

/**
 * Each requested family's delivery, in the spec's order, from the routes and the profile alone: no
 * call is made. A profile with a shared rig generates the families it declares a gait or a motion
 * for; otherwise the clip route's library for the gait delivers its keys, and a `clip-map`
 * decision tries every other family when the gait has clips at all.
 */
export function clipDeliveries(options: {
  character: CharacterSpec;
  profile: TargetProfile;
  /** The `clips3d` route and the `clip-map` decision's. */
  clipsRoute: Route | undefined;
  mapRoute: Route | undefined;
  candidates: number;
}): ClipDelivery[] {
  const { character, clipsRoute, mapRoute, candidates } = options;
  const model3d = options.profile.model3d;
  if (model3d?.rig !== undefined) {
    const keys = (value: unknown) =>
      value !== null && typeof value === "object" ? Object.keys(value) : [];
    const gaits = keys(model3d.gaits);
    const motions = keys(model3d.motions);
    return character.clips.map((family): ClipDelivery => {
      const by = gaits.includes(family) ? "gait" : motions.includes(family) ? "motion" : "none";
      if (by !== "none")
        return {
          family,
          delivery: "direct",
          by,
          why: `generated on the shared rig from model3d.${by}s.${family}, with no call`,
          forecastUsd: 0,
        };
      return {
        family,
        delivery: "cannot",
        by,
        why: noGaitOrMotion(family),
        directFamilies: [...gaits, ...motions],
        forecastUsd: 0,
        ifMissingUsd: 0,
        missingField: MISSING_CLIPS_FIELD,
      };
    });
  }
  const clips = libraryOf(clipsRoute, character.gait);
  const directFamilies = Object.keys(clips).filter((key) => isClip(clips[key]));
  const clipUsd = (clipsRoute?.estimatedCostUsd ?? 0) * candidates;
  const toMap = new Set(familiesToMap(character, clipsRoute));
  return character.clips.map((family): ClipDelivery => {
    const entry = Object.hasOwn(clips, family) ? clips[family] : undefined;
    if (isClip(entry))
      return {
        family,
        delivery: "direct",
        by: "library",
        why: `the ${clipsRoute?.model ?? "clip route"} library has the ${character.gait} clip "${family}"`,
        clip: entry.clip,
        loop: entry.loop === true,
        forecastUsd: clipUsd,
      };
    const library = `the ${clipsRoute?.model ?? "clip route"} library`;
    if (!toMap.has(family))
      return {
        family,
        delivery: "cannot",
        by: "none",
        why: `${library} has no ${character.gait} clip, so "${family}" has none to be mapped to`,
        directFamilies,
        forecastUsd: 0,
        ifMissingUsd: 0,
        missingField: MISSING_CLIPS_FIELD,
      };
    const decisionUsd = mapRoute?.estimatedCostUsd ?? 0;
    return {
      family,
      delivery: "map",
      by: "clip-map",
      why:
        `${library} has no ${character.gait} clip named "${family}"; one ${CLIP_MAP_OPERATION} decision per run ` +
        `chooses a library clip for it or none, and none, or a clip chosen with a probability under ` +
        `${CLIP_MAP_MIN_PROBABILITY}, leaves it missing`,
      minProbability: CLIP_MAP_MIN_PROBABILITY,
      directFamilies,
      forecastUsd: decisionUsd + clipUsd,
      ifMissingUsd: decisionUsd,
      missingField: MISSING_CLIPS_FIELD,
    };
  });
}

function prompt(family: string, gait: string, library: Library): string {
  const clips = Object.entries(library)
    .map(([key, entry]) => `- ${key} (${entry.loop ? "loops" : "plays once"})`)
    .join("\n");
  return [
    `A 3D character game asset needs an animation of the requested family. Requested animation: "${family}". Gait: ${gait}.`,
    `The provider's ${gait} animation library has these clips:`,
    clips,
    `Which of these library clips is the requested animation, or none? Answer none when no clip is the same kind of motion.`,
  ].join("\n");
}

function options(library: Library): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(library)) {
    out[key] = `the library clip ${key}, which ${entry.loop ? "loops" : "plays once"}`;
  }
  out[CLIP_MAP_NONE] = "no library clip is the requested animation";
  return out;
}

/** The clips a request plans: exact keys as they are, every other family by a decision, cached per run. */
export async function resolveClipPlan(
  call: Caller,
  character: CharacterSpec,
  clipsOperation: string,
  cache: ClipMapCache,
): Promise<ClipPlans> {
  const route = call.route(clipsOperation);
  const library = libraryOf(route, character.gait);
  const planned: ClipPlans["planned"] = [];
  const missing: ClipPlans["missing"] = [];
  const mapped: MappedClip[] = [];
  for (const family of character.clips) {
    const exact = Object.hasOwn(library, family) ? library[family] : undefined;
    if (isClip(exact)) {
      planned.push({ family, clip: exact.clip, loop: exact.loop === true });
      continue;
    }
    const why = noClip(route, character.gait, family);
    if (Object.keys(library).length === 0) {
      missing.push({ family, why });
      continue;
    }
    const decided = await cache.resolve(
      family,
      character.gait,
      route.model,
      async () => {
        const { result, record } = await call.decide(
          CLIP_MAP_OPERATION,
          prompt(family, character.gait, library),
          [],
          {
            type: "choice",
            instructions: "Choose the library clip that is the requested animation, or none.",
            options: options(library),
          },
        );
        const choice = result.answer.type === "choice" ? result.answer.choice : undefined;
        if (choice === undefined || (choice !== CLIP_MAP_NONE && !Object.hasOwn(library, choice))) {
          throw new ProviderError(
            `the ${CLIP_MAP_OPERATION} decision gave no library clip or none`,
          );
        }
        const probability = record.decision?.value;
        return {
          choice,
          ...(probability !== undefined && { probability }),
          model: record.model,
          requestId: record.requestId,
          costUsd: record.costUsd,
        };
      },
      call.index,
    );
    const entry = decided.choice === CLIP_MAP_NONE ? undefined : library[decided.choice];
    // The decision was paid for whatever it answered: a missing family names its call and cost.
    const decision = {
      operation: CLIP_MAP_OPERATION,
      model: decided.model,
      requestId: decided.requestId,
      costUsd: decided.costUsd,
    };
    if (decided.choice === CLIP_MAP_NONE || !isClip(entry)) {
      missing.push({
        family,
        why: `${why}; the ${CLIP_MAP_OPERATION} decision answered none`,
        decision,
      });
    } else if (decided.probability === undefined) {
      missing.push({
        family,
        why: `${why}; the ${CLIP_MAP_OPERATION} decision chose ${decided.choice} with no probability reported`,
        decision,
      });
    } else if (decided.probability < CLIP_MAP_MIN_PROBABILITY) {
      missing.push({
        family,
        why: `${why}; the ${CLIP_MAP_OPERATION} decision chose ${decided.choice} with probability ${decided.probability.toFixed(2)}, under ${CLIP_MAP_MIN_PROBABILITY}`,
        decision,
      });
    } else {
      planned.push({ family, clip: entry.clip, loop: entry.loop === true });
      mapped.push({
        family,
        key: decided.choice,
        clip: entry.clip,
        probability: decided.probability,
        model: decided.model,
      });
    }
  }
  return { planned, missing, mapped };
}
