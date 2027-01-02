import { posix } from "node:path";
import { BudgetExceededError } from "./budget.ts";
import { CandidateStepError } from "./candidate-error.ts";
import { ProviderError } from "./errors.ts";
import { PromptRefusedError } from "./policy/text.ts";
import type { Raster } from "./image/raster.ts";
import { lightingInks } from "./relight-inks.ts";
import { redact } from "./redact.ts";
import type { ImageInput } from "./gateway/provider.ts";
import type { GeneratedCandidate, GeneratorContext } from "./generators/generator.ts";
import { collectOutputMismatches, outputSettingsReason } from "./image-output.ts";
import { applyStability } from "./qa/stability.ts";
import { sha256, styleText, subjectLine, withNote } from "./request.ts";
import type { LoadedReference, Reason, Size } from "./types.ts";

export const RELIGHT_ROUNDS = 2;

function lightingPrompt({ spec, bible, note }: GeneratorContext) {
  const look = styleText(spec, bible);
  const scene = withNote(subjectLine(spec, bible), note);
  const inks = bible.inkNames?.map((name, i) => `${name} ${bible.palette[i]}`).join(", ");
  const limit = inks
    ? `
Use only these inks for light and shadow: ${inks}. For shadow use a darker ink from this set, never a darker tint. On lit sides use a lighter ink from this set.`
    : "";
  const falloff = inks
    ? "step from a lighter ink near the source to a darker ink from the set farther away, in corners, hollows and under things. Do not mix intermediate tones."
    : "brightest near the source, darkest far from it, in corners, hollows and under things.";
  return `Image 1 is a finished picture whose light is flat. Paint the same picture again and change only its light and shadow.
<look>${look}</look>
<scene>${scene}</scene>
Where the look and scene disagree, the scene description wins, including any colours or light sources it rules out. The author's note overrides conflicting details in the description.
Work the light out from the scene like a cinematographer, then paint it:
- Sources: every light the scene gives, inside the picture or out of it, where it stands and which way it shines. Add none.
- Lit and dark sides: each person and thing is bright on the side that faces a source and dark on the side away from it.
- Cast shadows: each one in the light throws a shadow away from the source, along the ground and up what it meets. The shadow starts where the thing touches the ground.
- Shaped light: bars, frames, leaves and doorways break the light that comes through them.
- Falloff: ${falloff}
- Edges: light against dark parts a figure from what is behind it, with no pale outline drawn round it.
Draw light and shadow only with the shading, colours and marks the look allows. Where it rules out greys, blends or soft edges, every shadow is a hard shape.${limit}
Keep everything in the picture, its place, size, pose, face and line work, the camera, the border, and the picture's own colours and way of shading. What the scene rules out stays out.`;
}

function faults(reasons: Reason[]) {
  return reasons.filter((r) => !r.passed && !r.shadow).map((r) => `${r.check}: ${r.reason}`);
}

interface Attempt {
  picture: GeneratedCandidate;
  reasons: Reason[];
  painted?: ImageInput;
}

export async function relight(
  ctx: GeneratorContext,
  first: GeneratedCandidate,
  frame: Size,
  review: (
    image: ImageInput,
    prompt: string,
    original: LoadedReference,
    beforeStyle?: (frame: Raster, mapToPalette: boolean) => void,
  ) => Promise<GeneratedCandidate>,
): Promise<GeneratedCandidate> {
  // Apply the same advisory rules the staging loop uses to select the final picture.
  const verdict = (picture: GeneratedCandidate) =>
    applyStability(
      picture.qa.reasons,
      { vision: ctx.call.route("vision") },
      { entries: ctx.stability },
    );
  const initial = verdict(first);
  if (!initial.passed) return first;
  const bytes = first.output.bytes;
  const original = {
    role: "original scene before lighting",
    path: "original.png",
    bytes,
    mediaType: first.output.mediaType,
    sha256: sha256(bytes),
  };
  const base = lightingPrompt(ctx);
  let prompt = base;
  const pictures: Attempt[] = [{ picture: first, reasons: initial.reasons }];
  const inks = ctx.bible.inkNames && lightingInks(bytes, ctx.bible.palette);
  let selected = 0;
  for (let round = 1; round <= RELIGHT_ROUNDS; round++) {
    try {
      const { value, mismatches } = await collectOutputMismatches(() =>
        ctx.call.imageSent("edit", prompt, [original], ctx.seed + round, {
          frame,
          opaque: true,
          omitStyleReferences: true,
        }),
      );
      const source: Pick<Attempt, "painted"> = {};
      const picture = await review(
        value.image,
        value.prompt,
        original,
        inks &&
          ((frame, mapToPalette) => {
            if (inks.convert(frame, mapToPalette)) source.painted = value.image;
          }),
      );
      const failed = outputSettingsReason(mismatches);
      if (failed) picture.qa.reasons.push(failed);
      const { passed, reasons } = verdict(picture);
      // Keep the comparison on the attempt. It must never reject the fallback at staging.
      const comparison = inks?.compare(picture.output.bytes);
      if (comparison) reasons.push(comparison);
      pictures.push({ picture, reasons, ...source });
      if (reasons.some((reason) => reason.notMade)) break;
      if (passed && (!comparison || comparison.passed)) {
        selected = round;
        break;
      }
      prompt = `${base}\nCorrect these faults from the previous lighting attempt:\n${faults(reasons).join("\n")}`;
    } catch (error) {
      if (
        !(
          error instanceof ProviderError ||
          error instanceof CandidateStepError ||
          error instanceof PromptRefusedError ||
          error instanceof BudgetExceededError
        )
      )
        throw error;
      const message = redact(error.message);
      const saved = recordLighting(ctx.index, pictures, 0, message);
      return error instanceof BudgetExceededError ? { ...saved, stopped: message } : saved;
    }
  }
  return recordLighting(ctx.index, pictures, selected);
}

function recordLighting(
  index: number,
  pictures: Attempt[],
  selected: number,
  interruption?: string,
) {
  const kept = pictures[selected]!.picture;
  const artifacts: NonNullable<GeneratedCandidate["artifacts"]> = [];
  const id = `c${index + 1}`;
  const directory = `${id}-still`;
  const steps = pictures.map(({ picture, reasons, painted }, i) => {
    const source = `lighting-${i}-painted.${painted?.mediaType === "image/jpeg" ? "jpg" : "png"}`;
    if (painted) artifacts.push({ name: source, bytes: painted.bytes });
    const name = i === 0 ? "original.png" : `lighting-${i}.png`;
    if (i !== selected) artifacts.push({ name, bytes: picture.output.bytes });
    return {
      file: i === selected ? `${id}.png` : `${directory}/${name}`,
      ...(painted && { painted: `${directory}/${source}` }),
      prompt: picture.prompt,
      parameters: picture.parameters,
      steps: picture.steps,
      reasons,
    };
  });
  const failures = steps.slice(1).map((s, i) => `${i + 1}: ${faults(s.reasons).join(", ")}`);
  if (interruption) failures.push(`${steps.length}: ${interruption}`);
  const converted = steps.flatMap((step, i) => (step.painted ? [i] : []));
  const reason =
    (selected
      ? `Kept lighting attempt ${selected}.`
      : `Kept the original. Lighting failed. ${failures.join(". ")}`) +
    (converted.length
      ? ` Converted shades to palette inks in lighting ${converted.join(", ")}.`
      : "");
  const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  const page = `<!doctype html><meta charset="utf-8"><title>Lighting review</title>
<style>body{font:1rem system-ui}main{display:flex;gap:1rem}figure{flex:1;margin:0}img{width:100%}</style>
<h1>Lighting review</h1><p>${escape(reason)}</p><main>${steps
    .map(
      ({ file, reasons, painted }, i) =>
        (painted
          ? `<figure><h2>Lighting ${i} as painted</h2><img src="${posix.relative(directory, painted)}" alt="Before ink conversion"></figure>`
          : "") +
        `<figure><h2>${i ? `Lighting ${i}` : "Original"}${i === selected ? " (candidate)" : ""}</h2><img src="${posix.relative(directory, file)}" alt="Scene"><figcaption>${escape(faults(reasons).join(" • "))}</figcaption></figure>`,
    )
    .join("")}</main>`;
  artifacts.push({ name: "review.html", bytes: new TextEncoder().encode(page) });
  return {
    ...kept,
    artifacts,
    parameters: {
      ...kept.parameters,
      relight: { selected, steps, interruption, review: `${directory}/review.html` },
    },
    qa: {
      ...kept.qa,
      reasons: [
        ...kept.qa.reasons,
        { check: "relight", passed: true, source: "deterministic" as const, reason },
      ],
    },
  };
}
