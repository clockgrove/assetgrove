import { HARNESSES } from "../keys.ts";
import {
  DEFAULT_PROFILE_PRESET,
  DEFAULT_STYLE_PRESET,
  InitConflictError,
  InitRefusedError,
  initProject,
  PROFILE_PRESETS,
} from "../init.ts";
import { BIBLE_PRESETS } from "../bible.ts";
import { LookError } from "../bible-look.ts";
import { refusal } from "./result.ts";
import { defineCommand } from "./types.ts";
import { delegationLine } from "../confirm/delegation.ts";

interface InitArgs {
  directory: string;
  profilePreset?: string;
  stylePreset?: string;
  world?: string;
  harness?: string;
  providers?: string;
  overwrite?: boolean;
  look?: string;
  realSubjects?: boolean;
}

export const initCommand = defineCommand<InitArgs>({
  name: "init",
  tool: "init",
  summary: "set up a project and list the steps a person takes next",
  details: `Writes into --directory the target profile (.assetgrove/profile.json), the style bible
(.assetgrove/art-direction/BIBLE.md, referenceLicense NOASSERTION) and its presets, the prompt
template (.assetgrove/prompts/default.md), the art-direction skill in .claude/skills and
.agents/skills, and .gitignore rules for the output folders. Never interactive and idempotent: an
identical file is left alone, and a differing one exits 2 invalid_input, writing nothing, unless
--overwrite. --look <file.json> sets the bible's look (axes, tone, colorRule, tokens.palette,
tokens.light, tokens.rim, tokens.fog {colour, density}, tokens.valueRange {min, max},
tokens.saturation {min, max}, tokens.outline, perspectiveDescription, subjects, adjustable) from the
caller; each key it sets replaces the preset's. A subject is subjects.<id>.description, with an
optional subjects.<id>.kind and its size in metres: subjects.<id>.bounds.widthM,
subjects.<id>.bounds.depthM and subjects.<id>.bounds.heightM, all three. A value the bible format
refuses exits 2 invalid_input naming the field, writing nothing. --real-subjects says the subjects
are real (pets, objects the developer owns): the bible and its presets get an axes.realism that
keeps each subject's own shape, colours and markings in place of the presets' original fictional
forms; a look's axes.realism still wins. Never writes a key, the settings file or a project-scope
harness config.

--profile-preset defaults to ${DEFAULT_PROFILE_PRESET}, --style-preset to ${DEFAULT_STYLE_PRESET} and --world to the
target directory's name; defaults lists each option init filled and the value it used.

Returns defaults, steps [{id, status, detail}]: guard (refused exits 2 key_tracked before anything is
written), files, the key recipe's steps for --harness (needs-person), settings (needs-person: the
agent calls settings_change once with the caps and a limit for each provider of the step's
providerIds, which are the settings' provider entries, else the adapter whose entry a confirmed
limit creates), spend-check (to-run)
and two notices; realism {field, value, from}, the bible's axes.realism and whether the look,
realSubjects or the stylePreset set it; with --look, fromLook and fromPreset; bibleQuestions to
draft the bible with the developer; audioQuestions, the audio.loudness block to ask for (no default; offered
values and their source); adapters, each adapter of a listed extension pack with its hosts and key
variable; packSettings, each listed pack's settings (its extensionSettings block with the pack's
defaults filled, never written by init); providers, each route's data flow; and files [{path, role, status}].

Profile presets: sprite-32 (pixel sprites, 32x32 frames, crisp binary alpha), sprite-64 (smooth
sprites, 64x64 frames, soft alpha), painted (painted stills and scenes: no frame size, a still keeps
its own size, soft alpha; a scene sets "fullFrame": true on its still spec), model-3d (3D characters
and props: character-3d and prop-3d specs as .glb, a model3d section with its budgets, no frame
size; a model and its manifest sit in one folder named by the spec's assetId, inside the library
root, and neither needs animationFamily; the manifest holds source.path, bounds {min, max}, the
measured counts and, for a character, clips [{name, durationMs, loop}] and any missingClips, the
names docs/threejs.md reads).
Style presets: ${Object.keys(BIBLE_PRESETS).join(", ")}.
Harnesses: ${HARNESSES.join(", ")} (default claude-code).`,
  input: {
    type: "object",
    properties: {
      directory: {
        type: "string",
        description: "the target repository to set up",
        placeholder: "<target>",
      },
      profilePreset: {
        type: "string",
        description: `the target profile preset: ${Object.keys(PROFILE_PRESETS).join(", ")} (default ${DEFAULT_PROFILE_PRESET})`,
        placeholder: "<id>",
      },
      stylePreset: {
        type: "string",
        description: `the style bible preset: ${Object.keys(BIBLE_PRESETS).join(", ")} (default ${DEFAULT_STYLE_PRESET})`,
        placeholder: "<id>",
      },
      world: {
        type: "string",
        description: "the world's name (default: the target directory's name)",
        placeholder: "<name>",
      },
      harness: {
        type: "string",
        description: `the harness whose key recipe the steps give: ${HARNESSES.join(", ")}`,
        default: "claude-code",
      },
      providers: {
        type: "string",
        description:
          "comma-separated adapter ids (core's or a listed pack's) whose roles the settings step suggests",
        placeholder: "<adapterId,...>",
      },
      look: {
        type: "string",
        description:
          "a JSON file with the bible's look (axes, tone, colorRule, tokens.palette, tokens.light, tokens.rim, tokens.fog, tokens.valueRange, tokens.saturation, tokens.outline, perspectiveDescription, subjects, adjustable); what it leaves out comes from the style preset. A subject's size in metres is subjects.<id>.bounds.widthM, subjects.<id>.bounds.depthM and subjects.<id>.bounds.heightM",
        placeholder: "<file.json>",
      },
      realSubjects: {
        type: "boolean",
        description:
          "the subjects are real (pets, objects the developer owns): the bible's axes.realism keeps each one's own shape, colours and markings",
      },
      overwrite: {
        type: "boolean",
        description: "replace project files that differ from what init writes",
      },
    },
    required: ["directory"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "target" },
  async run(args, ctx) {
    try {
      const result = await initProject(
        {
          directory: args.directory,
          ...(args.profilePreset !== undefined && { profilePreset: args.profilePreset }),
          ...(args.stylePreset !== undefined && { stylePreset: args.stylePreset }),
          ...(args.world !== undefined && { world: args.world }),
          ...(args.harness !== undefined && { harness: args.harness }),
          ...(args.providers !== undefined && {
            providers: args.providers
              .split(",")
              .map((id) => id.trim())
              .filter(Boolean),
          }),
          ...(args.look !== undefined && { look: args.look }),
          ...(args.realSubjects === true && { realSubjects: true }),
          ...(args.overwrite === true && { overwrite: true }),
        },
        {
          settings: ctx.settings,
          ...(ctx.env && { env: ctx.env }),
          ...(ctx.extensions && { extensions: ctx.extensions }),
        },
      );
      const delegation = ctx.settings.delegation;
      const human = [
        ...Object.entries(result.defaults).map(
          ([option, value]) => `[default] ${option}: ${value}`,
        ),
        `[bible] ${result.realism.field}: ${result.realism.value} (from ${result.realism.from})`,
        ...result.steps.map((step) => `[${step.status}] ${step.id}: ${step.detail}`),
        "",
        "Bible questions:",
        ...result.bibleQuestions.map((q) => `- ${q.question}`),
        "",
        "Audio questions:",
        ...result.audioQuestions.map(
          (q) => `- ${q.field}: ${q.question} Offered: ${JSON.stringify(q.offered)} (${q.source})`,
        ),
        "",
        "Data flows:",
        ...result.providers.map(
          (flow) =>
            `- ${flow.operation}: ${flow.providerId} (${flow.host ?? "no host"}${flow.upstream ? `, upstream ${flow.upstream}` : ""})`,
        ),
        ...result.adapters.map(
          (a) =>
            `- pack adapter ${a.adapter} (${a.package}): ${
              a.hosts.length > 0 ? `hosts ${a.hosts.join(", ")}` : "no fixed host"
            }${a.endpointFromSettings ? " or the settings baseURL" : ""}; ${a.keyEnv ? `key ${a.keyEnv}` : "no key"}`,
        ),
        ...result.packSettings.map(
          (p) => `- pack settings ${p.package} (${p.extension}): ${JSON.stringify(p.settings)}`,
        ),
        "",
        "Default route prices:",
        ...result.prices.map(
          (p) =>
            `- ${p.route}: ${p.provider} ${p.model}, $${p.usd} per ${p.unit} (reserves $${p.reservationUsd}, listed ${p.listedOn})`,
        ),
        ...(delegation ? ["", delegationLine(delegation)] : []),
      ].join("\n");
      return {
        exitCode: 0,
        fields: { ...result, ...(delegation && { delegation }) },
        human,
      };
    } catch (error) {
      if (error instanceof InitRefusedError)
        return refusal(
          "key_tracked",
          error.message,
          { steps: error.steps, files: [], trackedFiles: error.files },
          error.message,
        );
      if (error instanceof InitConflictError)
        return refusal(
          "invalid_input",
          error.message,
          { files: [], conflicts: error.conflicts },
          error.message,
        );
      if (error instanceof LookError)
        return refusal(
          "invalid_input",
          error.message,
          { files: [], field: error.field },
          error.message,
        );
      throw error;
    }
  },
});
