import { BIBLE_PRESETS } from "../bible.ts";
import {
  addBibleAnchor,
  BibleFieldError,
  ROLES,
  removeBibleAnchor,
  writeBibleSwatch,
} from "../bible-edit.ts";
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
}

const ACTIONS = ["describe", "preset", "preview", "swatch", "anchor-add", "anchor-remove"];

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
  preset         needs --bible and --preset
  preview        needs --look and --style-preset; --world and --real-subjects optional, as for
                 init. Prints the BIBLE.md that init --look would write, which fields the look
                 set (fromLook) and which the preset did (fromPreset), and realism {field,
                 value, from}. Writes nothing.
  swatch         needs --bible and --out: the palette swatch stage sends, as a PNG; also writes
                 <out stem>.preview-<hash>.png, phone-sized, listed in previews
  anchor add     needs --bible, --image (<file>[#xywh=...]) and --role positive|negative;
                 takes --subject, --look, --view, --license (the tool's action: anchor-add)
  anchor remove  needs --bible and --path; the file stays (the tool's action: anchor-remove)

Presets: cozy-storybook, flat-cartoon-kids, dark-gritty-isometric.
No action calls a model. anchor add and remove leave version alone: bump it when the look changed.
init writes the bible, its presets, the Agent Skill and the prompt template.`,
  input: {
    type: "object",
    properties: {
      action: {
        type: "string",
        description:
          "describe, preset, preview, swatch, anchor-add or anchor-remove (on the command line: anchor add|remove)",
        placeholder: "<describe|preset|preview|swatch|anchor>",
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
      subject: { type: "string", description: "anchor add: the bible subject the image shows" },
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
        description: "anchor remove: the anchor's path",
        placeholder: "<path>",
      },
    },
    additionalProperties: false,
  },
  positionals: [{ name: "action" }, { name: "step" }],
  effect: { readOnly: false, spends: "never", writes: "target" },
  async run(args) {
    const action =
      args.action === "anchor" && args.step !== undefined ? `anchor-${args.step}` : args.action;
    if (args.step !== undefined && args.action !== "anchor")
      throw new InputError(`unexpected argument "${args.step}"`);
    if (!action || !ACTIONS.includes(action))
      throw new InputError(
        "bible requires describe, preset, preview, swatch, anchor add or anchor remove; init sets up a project",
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
    if (action === "describe" || action === "preset") {
      // The MCP server module is imported here, so start-up never loads the MCP SDK.
      const { generationTool } = await import("../mcp.ts");
      const result = await generationTool(`bible_${action}`, {
        bible: args.bible,
        preset: args.preset,
      });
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
      const result =
        action === "anchor-add"
          ? await addBibleAnchor({
              biblePath: need(args, "bible"),
              image: need(args, "image"),
              role: need(args, "role", ROLES),
              ...(args.subject !== undefined && { subject: args.subject }),
              ...(args.look !== undefined && { look: args.look }),
              ...(args.view !== undefined && { view: args.view }),
              ...(args.license !== undefined && { license: args.license }),
            })
          : await removeBibleAnchor({ biblePath: need(args, "bible"), path: need(args, "path") });
      const what =
        "anchor" in result
          ? `${result.changed ? "Listed" : "Already listed"} ${result.anchor.path} as a ${result.anchor.role} anchor.`
          : `Removed the anchor ${result.removed.map((a) => a.path).join(", ")}; the file stays.`;
      return { exitCode: 0, fields: { ...result }, human: `${what}\n${result.notice}` };
    } catch (error) {
      if (error instanceof BibleFieldError)
        return refusal("invalid_input", error.message, refused(error), error.message);
      throw error;
    }
  },
});
