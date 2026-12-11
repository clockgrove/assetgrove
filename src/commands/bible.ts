import { BIBLE_PRESETS } from "../bible.ts";
import { LookError } from "../bible-look.ts";
import { InputError } from "../errors.ts";
import { previewBible } from "../init.ts";
import { refusal } from "./result.ts";
import { defineCommand } from "./types.ts";

interface BibleArgs {
  action?: string;
  bible?: string;
  preset?: string;
  look?: string;
  stylePreset?: string;
  world?: string;
}

const PRESET_IDS = Object.keys(BIBLE_PRESETS).join(", ");

export const bibleCommand = defineCommand<BibleArgs>({
  name: "bible",
  tool: "bible",
  summary: "describe a world's art constitution or switch it to a preset",
  details: `Actions (the bible tool takes the action as its action argument):
  describe  needs --bible
  preset    needs --bible and --preset
  preview   needs --look and --style-preset; --world optional. Prints the BIBLE.md that
            init --look would write, and which fields the look set (fromLook) and which the preset
            did (fromPreset). Writes nothing.

Presets: cozy-storybook, flat-cartoon-kids, dark-gritty-isometric.
init writes the bible, its presets, the Agent Skill and the prompt template.`,
  input: {
    type: "object",
    properties: {
      action: {
        type: "string",
        description: "describe, preset or preview",
        placeholder: "<describe|preset|preview>",
      },
      bible: { type: "string", description: "the art bible", placeholder: "<BIBLE.md>" },
      preset: { type: "string", description: "the preset to apply", placeholder: "<preset>" },
      look: {
        type: "string",
        description: "preview: a JSON file with the bible's look, as for init --look",
        placeholder: "<file.json>",
      },
      stylePreset: {
        type: "string",
        description: `preview: the style bible preset: ${PRESET_IDS}`,
        placeholder: "<id>",
      },
      world: { type: "string", description: "preview: the world's name", placeholder: "<name>" },
    },
    additionalProperties: false,
  },
  positionals: [{ name: "action" }],
  effect: { readOnly: false, spends: "never", writes: "target" },
  async run(args) {
    if (args.action === "preview") {
      if (!args.look) throw new InputError("bible preview requires --look");
      if (!args.stylePreset) throw new InputError("bible preview requires --style-preset");
      if (!Object.hasOwn(BIBLE_PRESETS, args.stylePreset)) {
        const message = `unknown style preset ${args.stylePreset}; use one of ${PRESET_IDS}`;
        return refusal("invalid_input", message, { field: "stylePreset" }, message);
      }
      try {
        const preview = await previewBible({
          stylePreset: args.stylePreset,
          look: args.look,
          ...(args.world !== undefined && { world: args.world }),
        });
        return { exitCode: 0, fields: { ...preview }, human: preview.bible.replace(/\n$/, "") };
      } catch (error) {
        if (!(error instanceof LookError)) throw error;
        return refusal("invalid_input", error.message, { field: error.field }, error.message);
      }
    }
    if (!args.action || !["describe", "preset"].includes(args.action))
      throw new InputError("bible requires describe, preset or preview; init sets up a project");
    // The MCP server module is imported here, so start-up never loads the MCP SDK.
    const { generationTool } = await import("../mcp.ts");
    const result = await generationTool(`bible_${args.action}`, {
      bible: args.bible,
      preset: args.preset,
    });
    return { exitCode: 0, fields: { ...result }, human: JSON.stringify(result, null, 2) };
  },
});
