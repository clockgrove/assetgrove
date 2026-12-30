import { join, resolve } from "node:path";
import { protectInputs } from "../file-identity.ts";
import { recordLocalSources } from "../local-use.ts";
import { encodePng } from "../image/raster.ts";
import { writeAtomic } from "../library/write.ts";
import { lineup } from "../lineup.ts";
import { defineCommand } from "./types.ts";

interface LineupArgs {
  input: string[];
  size?: string[];
  on?: string[];
  out?: string;
}

export const lineupCommand = defineCommand<LineupArgs>({
  name: "lineup",
  tool: "lineup",
  summary: "compare subjects, models and candidates at display sizes on one free sheet",
  details: `Repeat --input for run directories, candidate files, picked cards or media and local images.
Rows show subject, model and candidate. Columns show size and background. Defaults to
256 and 32 px on light and dark. Through 64 px a hard-pixel enlargement sits beside
the actual size. Each cell reports its file and rectangle in lineup.png. No provider calls.`,
  input: {
    type: "object",
    properties: {
      input: {
        type: "array",
        items: { type: "string" },
        description: "run, candidate file, picked asset or local image",
      },
      size: {
        type: "array",
        items: { type: "string" },
        description: "long edge in pixels",
        placeholder: "<px>",
      },
      on: { type: "array", items: { type: "string" }, description: "light, dark or both" },
      out: {
        type: "string",
        description: "directory for lineup.png",
        default: ".assetgrove/lineup",
      },
    },
    required: ["input"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "out" },
  async run(args) {
    const { sheet, cells, rows } = await lineup(args.input, args.size, args.on);
    const runDir = resolve(args.out ?? ".assetgrove/lineup");
    const contactSheet = "lineup.png";
    const file = join(runDir, contactSheet);
    await protectInputs(
      rows.map((row) => row.file),
      [file],
    );
    await writeAtomic(file, encodePng(sheet));
    recordLocalSources(
      file,
      rows.map((row) => row.file),
    );
    return {
      exitCode: 0,
      fields: { runDir, contactSheet, cells },
      human: [
        `wrote ${file}`,
        ...rows.map((r, i) => `${i + 1}. ${r.subject} ${r.model} ${r.candidate} ${r.file}`),
      ].join("\n"),
    };
  },
});
