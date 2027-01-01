/**
 * The `manifest` preset: the JSON manifest rendered from the profile's `manifest` template at
 * `layout.manifest`, optionally setting the review field to the profile's pending value.
 */
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { frameLayoutOf } from "../../frames.ts";
import { InputError } from "../../errors.ts";
import { lookup, render, setPath } from "../../template.ts";
import type { HandoffPreset, PresetContext } from "./index.ts";

function renderManifest(profile: PresetContext["profile"], context: PresetContext["context"]) {
  const manifest = render(profile.manifest, context, "manifest");
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new InputError("the profile's manifest template must render to a JSON object");
  }
  if (profile.review.write !== false)
    setPath(manifest as Record<string, unknown>, profile.review.path, profile.review.pending);
  if (lookup(context, "spec.kind") === "sfx" && lookup(context, "spec.voiceGroup") !== undefined) {
    const takes = lookup(context, "output.takes");
    if (!Array.isArray(takes) || !takes.length) throw new InputError("Missing voiceGroup takes");
    if (!isDeepStrictEqual(lookup(manifest, "output.takes"), takes)) {
      if ("takes" in manifest && !isDeepStrictEqual(manifest.takes, takes))
        throw new InputError("Use {{output.takes}} for the voiceGroup manifest takes field");
      setPath(manifest as Record<string, unknown>, "takes", takes);
    }
  }
  // A cropped set piece has no common frame from which to infer its foot.
  const foot = lookup(context, "output.pieceFoot");
  if (foot !== undefined && !isDeepStrictEqual(lookup(manifest, "anchor"), foot)) {
    const key = "anchor" in manifest ? "pieceFoot" : "anchor";
    if (key in manifest && !isDeepStrictEqual(lookup(manifest, key), foot))
      throw new InputError("Use {{output.anchor}} for the set piece foot point");
    setPath(manifest as Record<string, unknown>, key, foot);
  }
  const height = lookup(context, "output.drawHeight");
  if (foot !== undefined && height !== undefined) {
    if ("drawHeight" in manifest && manifest.drawHeight !== height)
      throw new InputError("Use {{output.drawHeight}} for the set piece height");
    setPath(manifest as Record<string, unknown>, "drawHeight", height);
  }
  return manifest;
}

export const manifestPreset: HandoffPreset<Record<string, never>> = {
  name: "manifest",
  optionsSchema: z.strictObject({}),
  async write({ profile, context, manifestRel }) {
    const manifest = renderManifest(profile, context);
    return [{ path: manifestRel, content: `${JSON.stringify(manifest, null, 2)}\n` }];
  },
  async warnings({ profile, context }) {
    const frames = frameLayoutOf(context["output"]);
    if (!frames?.durationsMs && !frames?.direction) return [];
    // Change only playback and compare corresponding fields after the review write.
    // An equal family name or literal stays put, while a template reference changes.
    const { direction, durationsMs } = frames;
    const probe = structuredClone(context);
    if (direction) setPath(probe, "output.frames.direction", "");
    if (durationsMs)
      setPath(
        probe,
        "output.frames.durationsMs",
        durationsMs.map((ms) => -ms),
      );
    let hasDirection = !direction;
    let hasTimes = !durationsMs;
    function compare(value: unknown, changed: unknown) {
      if (value === direction && changed === "") hasDirection = true;
      if (
        Array.isArray(value) &&
        Array.isArray(changed) &&
        value.length === durationsMs?.length &&
        value.every((ms, i) => ms === durationsMs?.[i] && changed[i] === -ms)
      )
        hasTimes = true;
      if (value && typeof value === "object" && changed && typeof changed === "object")
        for (const [key, item] of Object.entries(value))
          compare(item, (changed as Record<string, unknown>)[key]);
    }
    compare(renderManifest(profile, context), renderManifest(profile, probe));
    return !hasDirection || !hasTimes
      ? [
          "The manifest template omits animation timing or direction. Include {{output.frames}} to keep both.",
        ]
      : [];
  },
  async check({ profile }, _options, files, read) {
    const problems: string[] = [];
    for (const file of files) {
      const bytes = await read(file.path);
      if (bytes === undefined) {
        problems.push(`${file.path} is missing`);
        continue;
      }
      const text = new TextDecoder().decode(bytes);
      if (text !== file.content) problems.push(`${file.path} does not read back as written`);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        problems.push(`${file.path} is not JSON`);
        continue;
      }
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        problems.push(`${file.path} is not a JSON object`);
        continue;
      }
      if (
        profile.review.write !== false &&
        lookup(parsed, profile.review.path) !== profile.review.pending
      ) {
        problems.push(
          `${file.path} does not hold ${profile.review.path} = ${JSON.stringify(profile.review.pending)}`,
        );
      }
    }
    return problems;
  },
};
