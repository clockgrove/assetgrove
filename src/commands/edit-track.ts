/**
 * `edit-track` (#1116): one picked Lyria master and exactly one edit become a music spec with
 * `edit` (docs/audio.md#edits-and-references), staged as `stage` stages any spec: the same plan,
 * journal and run directory, so a repeated request resumes from its journal and its candidates go
 * through `pick`. The parent is checked free in the plan step: a music card beside it records its hash.
 */
import { basename, dirname, extname, resolve } from "node:path";
import { clockSeconds } from "../audio/kinds.ts";
import { loadPickedMaster } from "../audio/music-inputs.ts";
import { InputError } from "../errors.ts";
import { DRY_RUN_PROPERTY, ROUND_PROPERTY } from "../runs/plan.ts";
import type { AssetSpec } from "../types.ts";
import { planStaged, runStage } from "./stage.ts";
import type { BuiltSpec, StageOptions } from "./stage.ts";
import { defineCommand } from "./types.ts";
import type { RunContext } from "./types.ts";

interface EditTrackArgs extends StageOptions {
  track: string;
  extend?: number;
  intro?: number;
  regenerate?: string;
  removeStem?: string;
  addStem?: string;
  swapStem?: string;
  with?: string;
}

/** The text sent after the edit's instruction. */
const BRIEF = "Keep the track's style, instrumentation and mood.";

/** The one edit the flags ask for, as a music spec's `edit` without its parent. */
function editOf(args: EditTrackArgs): Record<string, unknown> {
  const given = [
    args.extend !== undefined && { op: "extend", seconds: args.extend },
    args.intro !== undefined && { op: "intro", seconds: args.intro },
    args.regenerate !== undefined && { op: "regenerate", ...window(args.regenerate) },
    args.removeStem !== undefined && { op: "remove-stem", stem: args.removeStem },
    args.addStem !== undefined && { op: "add-stem", stem: args.addStem },
    args.swapStem !== undefined && {
      op: "swap-stem",
      stem: args.swapStem,
      ...(args.with !== undefined && { with: args.with }),
    },
  ].filter((e) => e !== false);
  if (given.length !== 1)
    throw new InputError(
      `edit-track takes exactly one edit (--extend, --intro, --regenerate, --remove-stem, --add-stem or --swap-stem); ${given.length} given`,
    );
  if (args.with !== undefined && args.swapStem === undefined)
    throw new InputError("--with names what a --swap-stem puts in; give it with --swap-stem");
  return given[0]!;
}

/** `M:SS-M:SS` or `M:SS to M:SS` as the window's from and to. */
function window(text: string): { from: string; to: string } {
  const match = /^\s*(\S+?)\s*(?:-|\bto\b)\s*(\S+)\s*$/.exec(text);
  if (match === null) throw new InputError(`--regenerate is a window M:SS-M:SS, not "${text}"`);
  return { from: match[1]!, to: match[2]! };
}

/** The music spec the request stages, built from the picked parent and the edit. */
async function built(args: EditTrackArgs): Promise<BuiltSpec> {
  const track = resolve(args.track);
  const dir = dirname(track);
  const edit = editOf(args);
  const parent = await loadPickedMaster(basename(track), "parent", dir);
  const end = typeof edit["to"] === "string" ? clockSeconds(edit["to"]) : undefined;
  if (end !== undefined && end > parent.durationS)
    throw new InputError(
      `the regenerate window ${String(edit["from"])}-${edit["to"]} runs past the end of ${args.track} (${parent.durationS.toFixed(2)} s)`,
    );
  const parentId = basename(track, extname(track));
  const slug = [edit["op"], edit["stem"]]
    .filter((p): p is string => typeof p === "string")
    .join("-")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const spec = {
    kind: "music",
    assetId: `${parentId}-${slug}`,
    subject: parentId,
    brief: BRIEF,
    form: "track",
    edit: { parent: basename(track), ...edit },
  } as AssetSpec;
  return {
    command: editTrackCommand,
    inputs: ["track", "bible", "profile"],
    spec: { value: spec, dir },
    promptText: [BRIEF, ...[edit["stem"], edit["with"]].filter((t) => typeof t === "string")],
  };
}

const stemProperty = (what: string) => ({
  type: "string" as const,
  description: what,
  placeholder: "<stem>",
});

export const editTrackCommand = defineCommand<EditTrackArgs>({
  name: "edit-track",
  tool: "edit_track",
  // A repeated edit flag would collapse to its last value: exactly one edit is one flag, once.
  once: ["extend", "intro", "regenerate", "removeStem", "addStem", "swapStem", "with"],
  summary: "stage edits of one picked Lyria track: extend, intro, regenerate a window or one stem",
  details: `Sends the picked master (a music card beside it records its hash) to the routed Lyria
model with exactly one edit, and stages the candidates as stage does; pick them as any candidate.
A stem edit keeps the parent's exact length. Each card records the parent's sha256 and the edit.
Repeating the request resumes its run from the journal and pays no call twice.`,
  input: {
    type: "object",
    properties: {
      track: { type: "string", description: "the picked master", placeholder: "<master.wav>" },
      bible: { type: "string", description: "the style bible", placeholder: "<BIBLE.md>" },
      profile: { type: "string", description: "the target profile", placeholder: "<profile.json>" },
      extend: { type: "number", description: "seconds to add at the end", placeholder: "<s>" },
      intro: { type: "number", description: "seconds of intro to add", placeholder: "<s>" },
      regenerate: {
        type: "string",
        description: "the window to regenerate, M:SS-M:SS",
        placeholder: "<M:SS-M:SS>",
      },
      removeStem: stemProperty("the instrument part to remove"),
      addStem: stemProperty("the instrument part to add"),
      swapStem: stemProperty("the instrument part to replace"),
      with: stemProperty("what replaces the --swap-stem part"),
      candidates: { type: "number", description: "how many candidates to generate", default: 1 },
      cap: { type: "number", description: "the run's cost cap in USD", placeholder: "<usd>" },
      runs: { type: "string", description: "where runs are staged", default: ".assetgrove/runs" },
      workItem: {
        type: "string",
        description: "the work item the spend ledger counts against",
        placeholder: "<label>",
      },
      providerScript: {
        type: "string",
        description: "answer every model call from this module instead of a provider",
        placeholder: "<module>",
      },
      round: ROUND_PROPERTY,
      dryRun: DRY_RUN_PROPERTY,
    },
    required: ["track", "bible", "profile"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "conditional", writes: "runs" },
  confirm: "spend",
  plan: async (args, ctx: RunContext) => planStaged(withCount(args), ctx, await built(args)),
  run: async (args, ctx: RunContext) => runStage(withCount(args), ctx, await built(args)),
});

/** One candidate by default: each is a paid Lyria call. */
const withCount = (args: EditTrackArgs): EditTrackArgs => ({
  ...args,
  candidates: args.candidates ?? 1,
});
