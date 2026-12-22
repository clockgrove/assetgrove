import { BIBLE_PRESETS } from "../bible.ts";
import {
  BibleFieldError,
  bibleEditRequest,
  planBibleEdit,
  ROLES,
  writeBibleSwatch,
} from "../bible-edit.ts";
import type { BibleChange } from "../bible-edit.ts";
import { confirmedEdit } from "../confirmed-edit.ts";
import { LookError } from "../bible-look.ts";
import { InputError } from "../errors.ts";
import { previewBible } from "../init.ts";
import { refusal } from "./result.ts";
import { defineCommand } from "./types.ts";

interface BibleArgs {
  action?: string;
  step?: string;
  bible?: string;
  preset?: string;
  look?: string;
  stylePreset?: string;
  world?: string;
  realSubjects?: boolean;
  out?: string;
  image?: string;
  role?: string;
  subject?: string;
  view?: string;
  license?: string;
  path?: string;
  description?: string;
  mood?: string[];
  limit?: string[];
  preview?: boolean;
}

const ACTIONS = [
  "describe",
  "preset",
  "preview",
  "swatch",
  "anchor-add",
  "anchor-remove",
  "add-subject",
  "perspective",
  "subject",
  "moods",
  "content-limits",
];

function need(args: BibleArgs, key: keyof BibleArgs, allowed?: readonly string[]): string {
  const value = args[key];
  if (typeof value !== "string" || value.trim() === "")
    throw new BibleFieldError(key, `bible ${args.action} needs --${key}`, {
      ...(allowed !== undefined && { allowed }),
    });
  return value;
}

/** A refused field, with the values it takes when they are a fixed set. */
const refused = (error: BibleFieldError | LookError) => ({
  field: error.field,
  ...(error.allowed !== undefined && { allowed: error.allowed }),
});

const PRESET_IDS = Object.keys(BIBLE_PRESETS).join(", ");

export const bibleCommand = defineCommand<BibleArgs>({
  name: "bible",
  tool: "bible",
  summary:
    "describe a world's art constitution, switch it to a preset, render its swatch or edit its anchors",
  details: `Actions (the bible tool takes the action as its action argument):
  describe       needs --bible
  preset         needs --bible and --preset: sets preset, axes, tone, adjustable and the preset's
                 tokens (palette kept); returns the change and writes after a person confirms
  preview        needs --look and --style-preset; --world and --real-subjects optional, as for
                 init. Prints the BIBLE.md that init --look would write, which fields the look
                 set (fromLook) and which the preset did (fromPreset), and realism {field,
                 value, from}. Writes nothing.
  swatch         needs --bible and --out: the palette swatch stage sends, as a PNG; also writes
                 <out stem>.preview.png, phone-sized, listed in previews
  anchor add     needs --bible, --image (<file>[#xywh=...]) and --role positive|negative;
                 takes --subject, --look, --view, --license (the tool's action: anchor-add);
                 returns the change, then copies the image and writes after a person confirms
  anchor remove  needs --bible and --path; the file stays (the tool's action: anchor-remove);
                 returns the change and writes after a person confirms

  add-subject    needs --bible, a new --subject and its --description
  perspective    needs --bible and --path: use a positive anchor as the camera sample
  subject        needs --bible, --subject and --description: sets subjects.<subject>.description (and
                 the first signature feature of the subject's identity lock, when it has one)
  moods          needs --bible and --mood (repeat it): sets tone.moodRange; moods it drops leave
                 adjustable.mood too
  content-limits needs --bible and --limit (repeat it): sets tone.contentLimits
  preset, anchor add|remove, add-subject, perspective, subject, moods and content-limits change only the lines they edit, keeping comments and quoting.
  They return the exact change (changes, diff) and write it only after a person confirms it (exit 8
  confirmation_required, then assetgrove confirm <id>; settings and delegations never answer it).
  --preview returns the change and writes nothing, asking no one.

Presets: cozy-storybook, flat-cartoon-kids, dark-gritty-isometric.
No action calls a model. anchor add and remove leave version alone: bump it when the look changed.
init writes the bible, its presets, the Agent Skill and the prompt template.`,
  input: {
    type: "object",
    properties: {
      action: {
        type: "string",
        description:
          "describe, preset, preview, swatch, anchor-add, anchor-remove, add-subject, perspective, subject, moods or content-limits (on the command line: anchor add|remove)",
        placeholder:
          "<describe|preset|preview|swatch|anchor|add-subject|perspective|subject|moods|content-limits>",
      },
      step: {
        type: "string",
        description: "add or remove, after the anchor action",
        placeholder: "[add|remove]",
        cliOnly: true,
      },
      bible: { type: "string", description: "the art bible", placeholder: "<BIBLE.md>" },
      preset: { type: "string", description: "the preset to apply", placeholder: "<preset>" },
      look: {
        type: "string",
        description:
          "preview: a JSON file with the bible's look, as for init --look; anchor add: the bible look the anchor is for",
      },
      stylePreset: {
        type: "string",
        description: `preview: the style bible preset: ${PRESET_IDS}`,
        placeholder: "<id>",
      },
      world: { type: "string", description: "preview: the world's name", placeholder: "<name>" },
      realSubjects: {
        type: "boolean",
        description: "preview: the subjects are real, as for init --real-subjects",
      },
      out: { type: "string", description: "swatch: the PNG to write", placeholder: "<file.png>" },
      image: {
        type: "string",
        description:
          "anchor add: the image, optionally with a region (<file>#xywh=<x>,<y>,<w>,<h>)",
        placeholder: "<file>",
      },
      role: {
        type: "string",
        description: "anchor add: positive or negative",
        placeholder: "<positive|negative>",
      },
      subject: {
        type: "string",
        description:
          "anchor add: the bible subject the image shows; add-subject or subject: the subject to add or edit",
      },
      description: {
        type: "string",
        description: "add-subject or subject: the subject's new description",
      },
      mood: {
        type: "array",
        items: { type: "string" },
        description: "moods: each mood of tone.moodRange (repeat the option)",
      },
      limit: {
        type: "array",
        items: { type: "string" },
        description: "content-limits: each content limit of tone.contentLimits (repeat the option)",
      },
      preview: {
        type: "boolean",
        description:
          "preset, anchor add|remove, add-subject, perspective, subject, moods, content-limits: return the change and write nothing",
      },
      view: {
        type: "string",
        description: "anchor add: front, left, right, back, three-quarter, sheet or detail",
      },
      license: {
        type: "string",
        description: "anchor add: the image's terms (an SPDX ID, LicenseRef-* or NOASSERTION)",
      },
      path: {
        type: "string",
        description: "anchor remove or perspective: the anchor's path in the bible",
        placeholder: "<path>",
      },
    },
    additionalProperties: false,
  },
  positionals: [{ name: "action" }, { name: "step" }],
  effect: { readOnly: false, spends: "never", writes: "target" },
  personOnly: [
    "preset",
    "anchor-add",
    "anchor-remove",
    "add-subject",
    "perspective",
    "subject",
    "moods",
    "content-limits",
  ],
  async run(args, ctx) {
    const action =
      args.action === "anchor" && args.step !== undefined ? `anchor-${args.step}` : args.action;
    if (args.step !== undefined && args.action !== "anchor")
      throw new InputError(`unexpected argument "${args.step}"`);
    if (!action || !ACTIONS.includes(action))
      throw new InputError(
        "bible requires describe, preset, preview, swatch, anchor add, anchor remove, add-subject, perspective, subject, moods or content-limits; init sets up a project",
      );
    if (action === "preview") {
      if (!args.look) throw new InputError("bible preview requires --look");
      if (!args.stylePreset || !Object.hasOwn(BIBLE_PRESETS, args.stylePreset)) {
        const message = args.stylePreset
          ? `unknown style preset ${args.stylePreset}; use one of ${PRESET_IDS}`
          : `bible preview requires --style-preset; use one of ${PRESET_IDS}`;
        const fields = { field: "stylePreset", allowed: Object.keys(BIBLE_PRESETS) };
        return refusal("invalid_input", message, fields, message);
      }
      try {
        const preview = await previewBible({
          stylePreset: args.stylePreset,
          look: args.look,
          ...(args.world !== undefined && { world: args.world }),
          ...(args.realSubjects === true && { realSubjects: true }),
        });
        return { exitCode: 0, fields: { ...preview }, human: preview.bible.replace(/\n$/, "") };
      } catch (error) {
        if (!(error instanceof LookError)) throw error;
        return refusal("invalid_input", error.message, refused(error), error.message);
      }
    }
    if (action === "describe") {
      // The MCP server module is imported here, so start-up never loads the MCP SDK.
      const { generationTool } = await import("../mcp.ts");
      const result = await generationTool("bible_describe", { bible: args.bible });
      return { exitCode: 0, fields: { ...result }, human: JSON.stringify(result, null, 2) };
    }
    try {
      args.action = action;
      if (action === "swatch") {
        const result = await writeBibleSwatch({
          biblePath: need(args, "bible"),
          out: need(args, "out"),
        });
        return {
          exitCode: 0,
          fields: result,
          human: `Wrote the palette swatch (${result.palette.join(", ")}) to ${result.out} and a phone preview to ${result.previews[0]?.path}.`,
        };
      }
      const biblePath = need(args, "bible");
      const cwd = process.cwd();
      const change: BibleChange =
        action === "subject" || action === "add-subject"
          ? { action, subject: need(args, "subject"), description: need(args, "description") }
          : action === "perspective"
            ? { action, path: need(args, "path") }
            : action === "moods"
              ? { action, moods: args.mood ?? [] }
              : action === "content-limits"
                ? { action, limits: args.limit ?? [] }
                : action === "preset"
                  ? { action, preset: need(args, "preset") }
                  : action === "anchor-add"
                    ? {
                        action,
                        image: need(args, "image"),
                        role: need(args, "role", ROLES),
                        ...(args.subject !== undefined && { subject: args.subject }),
                        ...(args.look !== undefined && { look: args.look }),
                        ...(args.view !== undefined && { view: args.view }),
                        ...(args.license !== undefined && { license: args.license }),
                        cwd,
                      }
                    : { action: "anchor-remove", path: need(args, "path"), cwd };
      const plan = await planBibleEdit(biblePath, change);
      return await confirmedEdit({
        plan,
        request: bibleEditRequest(plan, change),
        key: "bible",
        ctx,
        preview: args.preview === true,
      });
    } catch (error) {
      if (error instanceof BibleFieldError)
        return refusal("invalid_input", error.message, refused(error), error.message);
      throw error;
    }
  },
});
