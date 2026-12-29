import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { decodeWithFfmpeg } from "../audio/ffmpeg-decode.ts";
import { encodeAac } from "../audio/aac.ts";
import { renderScene } from "../audio/scene.ts";
import { gateOf } from "../confirm/index.ts";
import { InputError } from "../errors.ts";
import { loadProfile, readJson } from "../inputs.ts";
import { localMarkOf } from "../local-use.ts";
import type { ToolStep } from "../extension/tools.ts";
import { recordSha256 } from "../provenance-binding.ts";
import { defineCommand } from "./types.ts";

const extension = { wav: "wav", mp3: "mp3", vorbis: "ogg", opus: "opus", aac: "m4a" };
export const sceneCommand = defineCommand<{ file: string; out: string; profile: string }>({
  name: "scene",
  tool: null,
  summary: "mix speech, effects and beds into a marked stereo clip and timed transcript",
  details:
    "List parts with id, file, role (speech, effect or bed) and start (seconds or {after: id}). Optional direction (front, back, above or below) works alone or with pan, distanceM and levelDb. Supply speaker and words for speech, name for sounds. Scene formats override profile delivery. AAC requires approved FFmpeg. Writes scene audio, transcript.json and provenance.json.",
  input: {
    type: "object",
    properties: {
      file: { type: "string", description: "scene JSON with paths relative to this file" },
      profile: { type: "string", description: "target profile with audio loudness" },
      out: { type: "string", description: "new output directory" },
    },
    required: ["file", "profile", "out"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "out" },
  async run({ file, profile, out }, ctx) {
    const { dir, value } = await readJson(file);
    const audio = (await loadProfile(profile)).value.audio;
    const run = { gate: gateOf(ctx), projectDir: dir };
    const commands: ToolStep[] = [];
    const result = await renderScene(
      value,
      async (path) => {
        try {
          return await readFile(resolve(dir, path));
        } catch (cause) {
          throw new InputError("cannot read scene file " + path, { cause });
        }
      },
      audio,
      new AbortController().signal,
      {
        async encode(item) {
          const encoded = await encodeAac(item, run);
          commands.push(encoded.tool);
          return encoded.bytes;
        },
        async decode(bytes, name) {
          const decoded = await decodeWithFfmpeg(bytes, name, run);
          commands.push(decoded.tool);
          return decoded.item;
        },
      },
    );
    const { outputs, transcript, missing, provenance } = result;
    const files = outputs.map(({ format, mediaType, sha256 }) => ({
      format,
      mediaType,
      sha256,
      path: "scene." + extension[format],
    }));
    const parts = provenance.parts.map((part) => ({
      ...part,
      ...(localMarkOf(resolve(dir, part.file)) && { use: "local" as const }),
    }));
    const record = { ...provenance, parts, commands, outputs: files };
    const digest = recordSha256(record);
    const binding = Object.fromEntries(
      files.map(({ path, sha256 }) => [path, { mediaSha256: sha256, recordSha256: digest }]),
    );
    try {
      await mkdir(out);
    } catch (cause) {
      throw new InputError("scene needs a new output directory " + out, { cause });
    }
    for (const [i, output] of outputs.entries())
      await writeFile(join(out, files[i]!.path), output.bytes);
    const transcriptPath = join(out, "transcript.json"),
      provenancePath = join(out, "provenance.json");
    await writeFile(transcriptPath, JSON.stringify({ transcript, missing }, null, 2) + "\n");
    await writeFile(provenancePath, JSON.stringify({ ...record, binding }, null, 2) + "\n");
    return {
      exitCode: 0,
      fields: { outputs: files, transcriptPath, provenancePath, missing },
      human: [
        ...files.map((f) => join(out, f.path)),
        transcriptPath,
        provenancePath,
        ...missing.map((m) => m.id + " missing " + m.field),
      ].join("\n"),
    };
  },
});
