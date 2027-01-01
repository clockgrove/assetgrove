import { existsSync } from "node:fs";
import { readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";
import { digestOf } from "../confirm/index.ts";
import type { Provenance } from "../types.ts";
import {
  DIGITAL_SOURCE_TYPES,
  readDigitalSourceType,
  type DigitalSourceType,
} from "../metadata.ts";
import { InputError, ProviderError } from "../errors.ts";
import { decodeImage, encodePng, type Raster } from "../image/raster.ts";
import { readJson } from "../json.ts";
import { partReference, sha256 } from "../request.ts";
import { settledAlpha, despill, liftKey } from "../sheet/key.ts";
import { hasTransparency } from "../sheet/slice.ts";
import {
  adapt,
  correct,
  delta,
  fit,
  differences,
  fitting,
  partPictures,
  pictureIds,
  secondReference,
} from "./cast.ts";
import { combine, numbered, shapes } from "./cut.ts";
import { isPuppetRun, readPuppet } from "./store.ts";
import { corrected, correction } from "./correction.ts";
import { review, silhouette } from "./review.ts";
import { finished } from "./finish.ts";
import { pose, validate, type Rig, type Parts } from "./runtime.ts";

export const facing = {
  type: "choice" as const,
  instructions: "Toward which edge of this picture does the figure face?",
  options: { left: "The left edge", right: "The right edge" },
};
const id = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((s) => !Object.hasOwn(Object.prototype, s));
const sentence = z.string().trim().min(1);
const descriptions = z.record(id, sentence);
const list = z.array(z.object({ name: id, pictures: descriptions })).min(1);
function checkList(value: unknown) {
  const parsed = list.safeParse(value).data;
  if (
    !parsed ||
    parsed.some((p) => !Object.keys(p.pictures).length) ||
    new Set(parsed.map((p) => p.name)).size !== parsed.length
  )
    throw new InputError("Expected distinct parts with named pictures");
  const names = parsed.flatMap((p) => Object.keys(p.pictures));
  if (new Set(names.map((n) => n.toLowerCase())).size !== names.length)
    throw new InputError("Use distinct picture IDs across all parts");
  return parsed;
}

type Bundle = Rig & {
  confirmation?: { kind: string; digest: string };
  provenance?: Provenance & {
    subject?: string;
    pictureSources?: Record<string, DigitalSourceType>;
    answers?: unknown[];
  };
};

async function stagedSource(dir: string | undefined) {
  if (!dir || !existsSync(dir)) return;
  const folder = await realpath(dir);
  const run = dirname(folder);
  if (basename(folder) === "parts" && isPuppetRun(run)) return (await readPuppet(run)).provenance;
}

async function pictureHistory(dir: string | undefined) {
  if (!dir) return;
  const staged = await stagedSource(dir);
  if (staged) return staged;
  const bundle = join(dir, "rig.json");
  if (existsSync(bundle)) return (await readJson<Bundle>(bundle)).value?.provenance;
}

export async function project(args: {
  cycles?: string;
  parts?: string;
  pictures?: string;
  rig?: string;
}) {
  const source = args.rig ? await readJson<Bundle>(args.rig) : undefined;
  const rig = source?.value;
  if (source && (!rig || !rig.images || !rig.cycles))
    throw new InputError("Expected a complete puppet rig");
  const confirmation = rig?.confirmation;
  const [stagedRig, pictureProvenance] = await Promise.all([
    stagedSource(source?.dir),
    pictureHistory(args.pictures),
  ]);
  const provenance = stagedRig ?? rig?.provenance;
  const pictureSource = args.pictures ? pictureProvenance : provenance;
  const sources = [provenance, pictureProvenance].filter((s) => s !== undefined);
  // Explicit --rig and --pictures can refer to the same bundle.
  if (sources.length === 2 && digestOf(sources[0]) === digestOf(sources[1])) sources.pop();
  if (rig) {
    delete rig.provenance;
    delete rig.confirmation;
  }
  const supplied: Record<string, DigitalSourceType> = {};
  const names = args.cycles?.split(",").map((s) => s.trim());
  const cycles = args.cycles?.endsWith(".json")
    ? (await readJson(args.cycles)).value
    : args.cycles?.trim().startsWith("{")
      ? inline(args.cycles)
      : names
        ? Object.fromEntries(names.map((n) => [n, n]))
        : rig
          ? Object.fromEntries(Object.keys(rig.cycles ?? {}).map((n) => [n, n]))
          : { walk: "walk" };
  if (
    !descriptions.safeParse(cycles).success ||
    ((!rig || args.cycles) && !Object.keys(cycles as object).length)
  )
    throw new InputError(cyclesWanted);
  const dir = args.pictures ?? source?.dir;
  const fromRig = rig && Object.keys(rig.images ?? {});
  const files =
    fromRig ??
    (dir && !args.parts
      ? (await readdir(dir))
          .sort()
          .filter((n) => n.endsWith(".png"))
          .map((n) => n.slice(0, -4))
      : []);
  const specs = args.parts
    ? checkList((await readJson(args.parts)).value)
    : files.length
      ? checkList(files.map((name) => ({ name, pictures: { [name]: name } })))
      : undefined;
  const ids = specs?.flatMap((p) => Object.keys(p.pictures)) ?? [];
  if (
    rig &&
    (!ids.length || ids.length !== fromRig?.length || ids.some((k) => rig.images[k] !== k + ".png"))
  )
    throw new InputError("Rig and picture IDs must match");
  const parts: Parts<Raster> = {};
  const hashes: Record<string, string> = {};
  const sends: { path: string; option: string }[] = [];
  if (dir)
    await Promise.all(
      ids.map(async (k) => {
        const path = resolve(dir, k + ".png");
        if (!existsSync(path)) return;
        const bytes = await readFile(path);
        parts[k] = decodeImage(bytes);
        supplied[k] =
          readDigitalSourceType(bytes, "image/png") ??
          pictureSource?.pictureSources?.[k] ??
          pictureSource?.digitalSourceType ??
          DIGITAL_SOURCE_TYPES.undeclared;
        hashes[k] = sha256(bytes);
        sends.push({ path, option: args.pictures ? "--pictures" : "--rig" });
      }),
    );
  if (rig)
    checkRig(
      rig,
      Object.fromEntries(ids.map((k) => [k, parts[k] ?? { width: 1, height: 1 }])),
      ids.some((k) => !parts[k]),
    );
  const requested = Object.fromEntries(
    Object.entries(cycles as Record<string, string>).filter(
      // A name keeps the movement the rig has. A description asks for a new one in its place.
      ([k, wanted]) => !rig || !Object.hasOwn(rig.cycles, k) || wanted !== k,
    ),
  );
  return {
    rig,
    confirmation,
    sources,
    supplied,
    requested,
    specs,
    parts,
    hashes,
    sends,
    paint: !specs || ids.some((k) => !parts[k]),
    joint: !rig || !!Object.keys(requested).length,
  };
}

export async function picked(folder: string, subject: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(subject)) throw new InputError("Expected a cast subject ID");
  const input = await project({ rig: resolve(folder, subject, "rig.json") });
  const {
    rig,
    confirmation,
    sources: [provenance],
  } = input;
  if (
    !rig ||
    input.paint ||
    confirmation?.kind !== "pick" ||
    !confirmation.digest ||
    provenance?.subject !== subject
  )
    throw new InputError("Expected a complete picked puppet for " + subject);
  return { ...input, rig, provenance, confirmation };
}

export function castSheet(source: Awaited<ReturnType<typeof picked>>) {
  return image(numbered(pictureIds(source.rig).map((k) => source.parts[k]!)), "cast");
}

const cyclesWanted =
  'Expected cycle names, or descriptions as JSON or a .json file, such as {"walk":"A slow shuffle."}';
function inline(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new InputError(cyclesWanted);
  }
}

function checkRig(rig: Rig, parts: Parts<Pick<Raster, "width" | "height">>, pending = false) {
  try {
    validate(pending ? { ...rig, cycles: {} } : rig, parts);
  } catch (e) {
    throw new InputError(String(e));
  }
}
export const planParts = `This figure becomes a jointed cut-out puppet for a game: flat painted parts, pinned together, seen from the side, facing right, that stands, talks and does the requested movements. Look at its real build and clothes and decide which parts it needs, for those movements to look right: a limb is cut wherever its outline shows a bend in them, as at a trousered knee, an elbow or an animal's heel, and only there. A joint that only clothes hide still bends. So a walking person's leg is always a thigh, a lower leg and a foot, under a long skirt, gown or coat too, or the boot that shows can only slide. A joint buried in one thick mass of the body's own, like an animal's knee inside its furry thigh, shows no bend: that mass is one part with its own taper, from its top down to the bend that does show. A limb begins where its own mass begins: an animal's haunch or shoulder, with the fur on it, is the top of its leg and turns with it, so say so in that part's description, and say in the body's that the body is painted without it. No parts beyond that: what hangs loose over the legs (a coat, a gown, hair long enough to cover them) belongs to the body and hides where the legs turn. Only a long skirt whose top a shawl, apron, belt or jacket covers is a part of its own, in front of the legs, hung at the waist under that cover, so that it sways. And a part that never moves alone is not a part of its own. What the figure carries (a pole, a sack, a basket) is a part of its own, never painted into the body, because it has its own weight and sways. Think like a cinematographer with one camera locked in place, level with the figure and square to its side. For every part ask what that camera sees: which of its faces, what lies in front of it, and what it hides. The two sides of a figure mirror each other: of a near part the camera sees the outer face, of a far part the inner face, the one turned to the middle. And flat parts can only lie over each other, never wrap. So where one thing closes around another (a hand, claw or tail round what it holds, a strap round a load, a rider's legs round a mount), make them one part if they always move together and the request does not separate them. If not, make a part of what passes behind and another of what passes in front. Limbs that come in pairs are listed once; the game draws the far one behind. Only where the far one does something else, as a hand that grips a pole while the near hand hangs, or where its inner face looks different and is seen, list that piece as well, its name starting with far_. Say in each such part's description which face the camera sees and what comes round in front. If it has a mouth, include the head twice, with the mouth closed and open. Return {"warnings":[],"parts":[{"name":"id","pictures":[{"name":"unique_id","value":"one sentence saying what it shows, where it begins and ends and what to leave out"}]}]}. Group alternatives under the same part, default first. Use unique ASCII letters, digits, underscores or hyphens for IDs.`;
export const paintPrompt = `The separate parts of ONE jointed cut-out puppet on a fully transparent background: no ground, shadow, words or frame. Wide gaps, nothing touching. The puppet is exactly the figure in the picture: same face, proportions, colours, clothes or coat, and the same way of painting, line and light. Everything in side view facing RIGHT. Every part is drawn once, all to ONE scale, so that laid over each other they give the figure back. Each limb part hangs straight down and ends in a full round end at each joint, longer than what shows, so two parts can overlap there. The round end is exactly as wide as the limb is just there, so that no lump shows at a bent knee or elbow. Where a limb runs into the body with no edge of its own in the picture, as a haunch into a flank, its top thins out softly to nothing, hair by hair, so it melts into the body it lies on. No pins, holes, strings or discs. Paint what other parts hid. One locked camera and one light for all parts, those of the picture: each part shows the face that the camera sees there, a near part its outer face and a far part its inner face, never the other face or its mirror image. What closes around a thing in the picture closes around it here the same way, with the same parts of it in front and behind. Against the body, every part is exactly as thick and as long as in the picture, with the same taper, and the body's lower edge runs where the picture's belly or hem runs, no lower. Alternatives of one part have identical joint ends. Left to right in two rows:`;
export const labelPrompt = `Name every numbered shape on the second image using the requested picture IDs. Several shapes can make one picture. Report missing pictures, shapes joining different pictures and extra shapes as faults. Return {"labels":[{"name":"picture_id","value":[1,2]}],"faults":[],"warnings":[]} with faults and appearance warnings as strings.`;
export const jointPrompt = `The first image is the approved figure. The second shows its numbered pictures. Use the supplied pixel dimensions, not thumbnail sizes. Return {"height":100,"parts":[{"name":"id","parent":null,"pin":[0.5,0.5],"attach":[0,0],"rest":0,"size":1,"offsets":null,"far":false,"soft":false,"bends":false}],"cycles":[{"name":"cycle_id","value":{"travels":true,"moments":[{"angles":[{"name":"id","value":0}],"height":null,"rise":null,"contact":{"part":"id","pin":[0.5,1]}}]}}],"warnings":[]}. Order parts back to front. A coat, gown or hair that hangs loose over a limb in the approved figure goes in front of that limb, near side too, so it hides the limb's top. A near limb whose own top can be seen on the body, like a sleeve on a coat or an animal's haunch, goes in front of the body, so that the whole limb is seen to turn. Set soft true on a limb that grows out of its parent with no edge of its own in the approved figure, as a furry haunch grows out of a flank, and on its far copy: the program then fades its top into the parent. A sleeve, a trouser leg or any part whose own edge shows is not soft. Set bends true on a lower limb where it turns against the limb above it, at a knee, elbow, heel, ankle or wrist, and on its far copy: the program then cuts both pictures to a round end at that joint, so put the pin and attach exactly where the joint bends, even if the paint runs on past it. Only for a part whose picture hangs down from that joint. A head, a tail or a thing carried does not. If fixedParts are supplied, return only requested cycles with warnings, retaining those names and pins. Otherwise use each listed part name exactly once. Keep the exact name of a separately listed far limb. Only for an unlisted far copy of a paired limb prefix its name with far_ and set far true. The program supplies pictures from the list. One root with null parent, other parents by name. Pin and attach are fractions from top left in the first picture of the part and parent respectively. Align every alternative at the same joint ends: set offsets on the part, e.g. [{"name":"open","value":[-10,0]}], giving each alternative crop's top left in pixels relative to the first (negative for extra paint on the left or above). Leave size at 1 unless a part was painted at the wrong size. This positive multiplier scales its picture and attachment points, never its children. Rest and all moment angles are local clockwise degrees relative to parent. Height is pixels above ground to root pin at rest. Make each requested cycle at evenly spaced moments (one moment for a pose), every angle keyed by part name. For locomotion use a travelling cycle, with alternating contacts if applicable. Ground contact holds until next moment, moving backwards relative to root for net forward travel. Use null for absent offsets. A cycle that never touches the ground gives every moment a null contact and its height. In any other cycle leave height null: the program works it out from the foot that stands. Where both feet are in the air, set contact to null from the moment the last foot leaves until the next one lands. The angles of that first moment still have the foot on the ground, for the contact before it holds until then. Give that moment the rise of the flight in pixels: how far its arc goes above a straight line from leaving to landing. A knee can only bend the lower leg backward, an elbow only forward. Its head's pin is the base of its neck, drawn behind a collar or hood that should cover the neck's end. If the figure does not walk as people do, say in warnings how you made it move. The walk suits this figure's own build, clothes, load and character: a body that carries weight keeps the lean that balances it, with shorter steps and softer knees, and the load sways a little behind the step.`;
export const correctPrompt = `The third image shows your assembly at rest and in each cycle. Look hard for what a viewer would see at once: a limb pinned in the wrong place, a gap or a stump, a part at the wrong size, a limb in front that belongs behind, a knee or elbow bent the wrong way, a stride that does not suit this figure. Keep the top of a limb hidden wherever a coat, gown or hair hangs loose over it in the approved figure, even on the near side, and flag its outline showing on top of that covering as a fault. If too little of such a limb shows, move its attachment point and keep the drawing order. A near limb whose own top shows on the approved figure's body, such as a haunch, is a fault when it is hidden behind the body, or when the body keeps still a shape that should turn with the limb. At rest every limb is as thick, as long and as bent as the approved figure's. Wide stretches a painted picture across only, for a limb of the right length that is too thin or too thick. Set it on the near part, as its far copy shares the picture. It does nothing for a part with several pictures. Return only {"faults":[],"change":{}}. Give short visible faults for the picker, no explanations. If none, leave both empty. Correct only differing values, nested as in the supplied rig, with parts keyed by name and moments by zero-based index, e.g. {"parts":{"shin":{"size":0.9,"wide":1.2}},"cycles":{"walk":{"moments":{"1":{"angles":{"shin":10}}}}}}. Replace pins as pairs. Only to change drawing order give order as all part names back to front. Leave size at 1 unless painted at the wrong size. Never change supplied fixed parts or cycles outside requested.`;

/**
 * Leg angles of 42 adults on level ground (doi 10.7717/peerj.4640) and the tilt of the trunk of 20
 * (doi 10.1186/1743-0003-7-9), as local clockwise degrees. Then the legs and hips of 25 runners
 * (doi 10.6084/m9.figshare.4543435), and the thighs and trunk in a sprint
 * (doi 10.3389/fspor.2025.1535798, PMC13690675).
 */
export const gaitNote = `How people walk, measured on 42 adults: eight even moments from the landing of a foot, in local clockwise degrees, facing right. Thigh -21, -18, -4, 9, 18, 12, -13, -22. Lower leg 1, 16, 11, 4, 8, 36, 63, 29. Foot -1, -1, -8, -12, -13, 9, -1, -6. The other leg does the same four moments later. These are the legs' numbers only. The body keeps the lean it has on the approved figure all through the walk, and leans a little further under a load: it never straightens up to walk. Nor does it hang still: around that lean it tips 1, 2, 0, -2 degrees and then the same again, most forward just after each foot lands, while the head turns back by most of that and stays nearly level. Arms swing against the legs, the elbow bending more as the arm comes forward. Subtract the body's angle of that moment from the thighs, not a lean already painted into its picture, and add to a foot what its painted angle needs to stand flat. So the heel lands ahead of the body, the thigh trails well behind it until the toes push off, the knee folds deeply as the foot leaves the ground, and only then does the thigh come forward. Any figure on two legs like a person's walks like this, a child too, also where clothes hide the thigh. Start from these numbers and keep their order. For someone old, tired, heavily loaded or in a tight skirt make all joints smaller together, seldom below two thirds, never the thigh or the knee alone. But the foot that swings forward clears the ground at every moment: for that the knee keeps more of its bend at the sixth, seventh and eighth. A skirt that is its own part turns a few degrees with the steps, its hem trailing as a foot lands and coming through as the legs pass, so it does not hang like a bell. What the request says about a movement comes before all of this, however far it is from these numbers. Leave them too for a build or a character that plainly moves another way.
Pace changes these numbers step by step. Those above are a comfortable walk, 1.25 metres a second. The same people in a slow walk, 0.9 metres a second: thigh -18, -13, -2, 7, 15, 11, -11, -20, lower leg 1, 9, 6, 4, 7, 31, 58, 28. In a fast walk, 1.6 metres a second: thigh -23, -21, -5, 11, 21, 13, -12, -23, lower leg 2, 20, 13, 3, 7, 41, 63, 31. So a faster walk takes longer steps and gives more at the knee as a foot lands, and the rest of its speed is how fast the game plays it. Place the pace a request asks for between the nearest two, here and for the runs below.
How people run, measured in the same way on 25 runners at 4.5 metres a second. Thigh -25, -19, 13, 30, 17, -13, -39, -35. Lower leg 16, 46, 27, 22, 74, 115, 97, 40. Foot -1, -22, -9, 27, 24, 8, -1, -4. Each foot stands for two moments only and then both are in the air for two: contact at the ball of the near foot on the first and second moments, null on the third and fourth, the far foot on the fifth and sixth, null on the last two. A run is flat: the hips go up and down by only about 4 percent of the figure's height, lowest as the knee gives just after a foot lands, highest in the air, and the rise of a flight is about 2 percent. Jogging at 2.5 metres a second, they bounce more, by about 5 percent, and stay on the ground longer: each foot stands for three moments and only one is in the air, null on the fourth and the eighth. Thigh -17, -19, 1, 19, 13, -7, -26, -23. Lower leg 14, 44, 33, 17, 47, 87, 83, 34. Foot -3, -22, -22, 12, 17, 6, -5, -5. In a sprint the thigh reaches about 65 ahead and 34 behind, and the body leans 14 to 20 degrees, more only while it speeds up. The elbows stay bent near a right angle. The rules for the body's angle, the foot, small steps and what the request says hold for a run too.`;

/** How high the root pin is through each requested cycle, so that a hop or a drop shows as numbers. */
function bodyHeights(rig: Rig, parts: Parts<Pick<Raster, "width" | "height">>, names: string[]) {
  const top = Math.min(
    ...pose(rig, parts, null, 0).map(({ y, top, size }) => y + Math.min(0, top * size)),
  );
  const heights = names.map((name) => [
    name,
    Array.from({ length: 16 }, (_, i) => {
      const root = pose(rig, parts, name, i / 16).find(
        (layer) => rig.parts.find((p) => p.name === layer.name)!.parent === null,
      )!;
      return Math.round((root.y / top) * 1000) / 10;
    }),
  ]);
  return (
    "Measured on your assembly, the root pin above ground at sixteen even times through each cycle, in percent of the figure's height. Correct a drop, a jump or a hop that the movement does not ask for: " +
    JSON.stringify(Object.fromEntries(heights))
  );
}

export const outlineNote = `The last panel of the top row lays the approved figure's outline in red over the standing puppet, both at one scale. Follow it limb by limb: each is as thick, as long and as bent as the approved one, and narrows at the same height, so that a thick thigh is not cut short by a heavy lower leg and does not become a thin column. Correct with size, wide, pins and rest whatever stands inside or outside the outline. Every part still grows from the place it grows from on the approved figure: where a part's own paint falls short of the outline, resize that part or name the fault, and never move a neighbour, such as a tail or a head, to fill the gap. If the outline itself is plainly wrong, compare with the approved figure instead.`;

export function image(raster: Raster, path: string) {
  return partReference({ role: path, path: path + ".png", bytes: encodePng(raster) }, {});
}
export class InvalidReading extends InputError {}
type Vision = <T>(
  prompt: string,
  images: ReturnType<typeof image>[],
  schema: z.ZodType<T>,
  kind: "short" | "joints" | "correction",
  replayRejected?: boolean,
) => Promise<T>;

// Native structured output needs closed objects. Keep arbitrary names in
// arrays on the wire, then restore the maps used by the project and player.
function named<T>(value: z.ZodType<T>) {
  return z
    .array(z.strictObject({ name: id, value }))
    .refine((entries) => new Set(entries.map((e) => e.name)).size === entries.length)
    .transform((entries) => Object.fromEntries(entries.map((e) => [e.name, e.value])));
}
function nullable<T>(value: z.ZodType<T>) {
  return value.nullable().transform((v) => v ?? undefined);
}
const notes = z.array(sentence);
const planning = z.strictObject({
  warnings: notes,
  parts: z.array(z.strictObject({ name: id, pictures: named(sentence) })).transform(checkList),
});
const labels = z.strictObject({
  labels: named(z.array(z.number().int())),
  faults: notes,
  warnings: notes,
});
const pair = z
  .array(z.number())
  .length(2)
  .transform(([x, y]): [number, number] => [x!, y!]);
const jointParts = z.array(
  z.strictObject({
    name: id,
    parent: id.nullable(),
    pin: pair,
    attach: pair,
    rest: z.number(),
    size: nullable(z.number()),
    offsets: nullable(named(pair)),
    far: z.boolean(),
    soft: z.boolean(),
    bends: z.boolean(),
  }),
);
const motion = z.strictObject({
  warnings: notes,
  cycles: named(
    z.strictObject({
      travels: z.boolean(),
      moments: z.array(
        z.strictObject({
          angles: named(z.number()),
          contact: nullable(z.strictObject({ part: id, pin: pair })),
          height: nullable(z.number()),
          rise: nullable(z.number()),
        }),
      ),
    }),
  ),
});
const joints = motion.extend({ height: z.number(), parts: jointParts });
// Sheet labels also have numbers. Require evidence of a printed mark before
// changing the reference, splitting a limb or spending the repaint.
function writing(description: string) {
  const text = description.replace(
    /\b(?:shapes?|pictures?|parts?|labels?) (?:numbers? )?#?\d+(?: (?:and |to )?#?\d+)*/gi,
    "",
  );
  return (
    /\b(?:writing|lettering|numerals?|monogram|inscription|wordmark|slogan|printed digits?)\b/i.test(
      text,
    ) ||
    /\b(?:jersey|shirt|chest|sleeve|uniform|printed|embroidered|painted|stitched) (?:numbers?|letters?|digits?|text)\b/i.test(
      text,
    ) ||
    /\b(?:numbers?|letters?|digits?|text|\d+) (?:printed |embroidered |painted )?(?:on|across) (?:the |its |his |her )?(?:jersey|shirt|chest|sleeve|uniform|back|arm|torso)\b/i.test(
      text,
    ) ||
    /\b(?:numbered (?:jersey|shirt|uniform)|(?:jersey|shirt|chest|sleeve) (?:with |bearing )?(?:a )?(?:large |bold |white |black )*["'“#]?\d+\b(?!\s*(?:°|%|px|cm|degrees?|pixels?|buttons?|stripes?)))/i.test(
      text,
    )
  );
}
const emblem =
  /\b(?:badge|logo|emblem|tattoo|insignia|one-sided mark|(?:sleeve|embroidered) patch)\b/i;
const limb = /arm|sleeve|hand|glove|leg|thigh|shin|boot|foot|shoe/i;

function marked(text: string) {
  return writing(text) || emblem.test(text);
}

// The usual far copy shares its paint. Give a marked limb two pictures so the
// painter can put the badge on just the anatomical side that wears it.
function separateMarks(specs: ReturnType<typeof checkList>, cast?: Rig) {
  const result = [...specs];
  for (const spec of specs) {
    const descriptions = Object.entries(spec.pictures);
    if (!descriptions.some(([, text]) => marked(text))) continue;
    // A cast lists one spec per picture under the first part in drawing
    // order, often the far arm. Find both owners before splitting it.
    const owners = cast?.parts.filter((p) => p.pictures.includes(descriptions[0]![0]));
    const near = owners?.find((p) => !p.far);
    const far = owners?.find((p) => p.far);
    if (cast && (!near || !far)) continue;
    const paired = near?.name ?? spec.name;
    if (paired.startsWith("far_") || !limb.test(paired)) continue;
    const name = far?.name ?? "far_" + paired;
    if (!cast && specs.some((p) => p.name === name)) continue;
    spec.name = paired;
    const pictures: Record<string, string> = {};
    for (const [id, text] of descriptions) {
      let key = "far_" + id;
      while (
        result.some((p) =>
          Object.keys(p.pictures).some((k) => k.toLowerCase() === key.toLowerCase()),
        )
      )
        key = "far_" + key;
      spec.pictures[id] = "Near (right) limb. Source description: " + text;
      pictures[key] = "Far (left) limb. Source description: " + text;
      if (far && cast) {
        far.pictures = far.pictures.map((k) => (k === id ? key : k));
        cast.images[key] = key + ".png";
        if (far.offsets?.[id]) {
          far.offsets[key] = far.offsets[id];
          delete far.offsets[id];
        }
      }
    }
    result.push({ name, pictures });
  }
  return result;
}

export async function makePuppet(
  input: Awaited<ReturnType<typeof project>>,
  side: Raster,
  dir: string,
  vision: Vision,
  paint: (prompt: string, reference: ReturnType<typeof image>) => Promise<Uint8Array>,
  nativeAlpha: boolean,
  template: Rig | undefined,
  source: Raster,
) {
  const aligned = image(side, "approved");
  const outline = silhouette(side) ? [outlineNote] : [];
  const warnings: string[] = [];
  const reviewNotes: string[] = [];
  const { parts, hashes, requested } = input;
  const replaced = Object.keys(requested).filter((k) => input.rig?.cycles?.[k]);
  if (replaced.length) warnings.push("Replaced the rig's own " + replaced.join(", "));
  const inherited = template
    ? await vision(
        differences + "\n" + JSON.stringify(template.parts),
        [aligned],
        delta.transform((value) => adapt(template, value)),
        "short",
      )
    : undefined;
  if (inherited) warnings.push(...inherited.changes);
  const planned =
    input.specs || inherited
      ? undefined
      : await vision(
          planParts + "\n" + JSON.stringify({ requested }),
          [aligned],
          planning,
          "short",
        );
  if (planned) reviewNotes.push(...planned.warnings);
  warnings.push(...reviewNotes);
  const specs = input.specs ?? separateMarks(inherited?.specs ?? planned!.parts, inherited?.rig);
  const ids = specs.flatMap((p) => Object.keys(p.pictures));
  const missing = ids.filter((k) => !parts[k]);
  function finish(rig: Rig) {
    for (const [key, raster] of Object.entries(finished(rig, parts, missing))) {
      if (raster === parts[key]) continue;
      parts[key] = raster;
      hashes[key] = sha256(encodePng(raster));
    }
    // It corrected this painting alone. The next one, here or in a cast, must start at its own width.
    for (const part of rig.parts) delete part.wide;
  }
  const lines = specs
    .flatMap((p) =>
      Object.entries(p.pictures)
        .filter(([key]) => missing.includes(key))
        .map(([key, text]) => p.name + " / " + key + ": " + text),
    )
    .map((line, i) => i + 1 + ". " + line)
    .join("\n");
  const detail =
    "Turn the figure to face RIGHT. Copy lettering and digits left to right from the approved image, never mirrored. Trust that image over any transcription in the right-facing plan. For one-sided designs the near limb is the figure's right and the far limb its left. A mark visible only on the source-facing side belongs on the " +
    (source === side ? "near" : "far") +
    " limb alone. Omit it from the opposite side and from shared pictures. This takes precedence over repeated descriptions.";
  let preserve =
    specs.some((p) => Object.values(p.pictures).some(marked)) || reviewNotes.some(marked);
  const original = () => (source === side ? aligned : image(source, "approved"));
  let reference = preserve ? original() : aligned;
  const key = nativeAlpha ? undefined : liftKey(side);
  const background = key
    ? paintPrompt.replace(
        "fully transparent background",
        "solid flat " + key.colour + " background",
      )
    : paintPrompt;
  let faults: string[] = [];
  for (let attempt = 1; missing.length && attempt <= 2; attempt++) {
    const bytes = await paint(
      [
        ...(template ? [secondReference] : []),
        ...(preserve ? [detail, background.replace("words", "added captions")] : [background]),
        lines,
        ...faults.map((f) => "Correct this fault: " + f),
      ].join("\n"),
      reference,
    );
    await writeFile(join(dir, "sheet-" + attempt + ".png"), bytes);
    const sheet = decodeImage(bytes);
    for (let i = 3; i < sheet.data.length; i += 4) sheet.data[i] = settledAlpha(sheet.data[i]!);
    // Transparency is cached by raster identity. Probe a separate view before mutating alpha.
    if (key && !hasTransparency({ ...sheet })) despill(sheet, key);
    const cuts = shapes(sheet);
    const answer = await vision(
      labelPrompt +
        (preserve
          ? "\n" +
            detail +
            " Flag reversed or missing writing and misplaced designs as faults. Check each separate limb even if hidden in assembly. Expect a plain opposite limb or shared picture."
          : "") +
        "\n" +
        lines,
      [reference, image(numbered(cuts.map((c) => c.image)), "shapes")],
      labels,
      "short",
    );
    warnings.push(...answer.warnings);
    faults = answer.faults;
    for (const warning of answer.warnings) {
      if (
        writing(warning) &&
        !/\b(no|not|never|without)\b/i.test(warning) &&
        /\b(mirrored|backwards?|reversed|missing|omitted|illegible)\b/i.test(warning)
      )
        faults.push(warning);
    }
    if (!preserve && faults.some(marked)) {
      preserve = true;
      reference = original();
    }
    if (!hasTransparency(sheet)) faults.push("Separate all pictures from the background");
    const used = new Set<number>();
    for (const [key, indices] of Object.entries(answer.labels)) {
      if (!missing.includes(key)) faults.push("Extra picture " + key);
      for (const i of indices) {
        if (i < 1 || i > cuts.length || used.has(i))
          faults.push("Joined or invalid shape " + i + " for " + key);
        used.add(i);
      }
    }
    for (const key of missing) if (!answer.labels[key]?.length) faults.push("Missing " + key);
    cuts.forEach((_, i) => {
      if (!used.has(i + 1)) faults.push("Extra shape " + (i + 1));
    });
    if (faults.length) {
      if (attempt === 2)
        throw new InputError("Puppet sheet failed twice in " + dir + ": " + faults.join(", "));
      warnings.push("Repaint: " + faults.join(", "));
      continue;
    }
    reviewNotes.push(...answer.warnings);
    for (const key of missing) {
      parts[key] = combine(answer.labels[key]!.map((i) => cuts[i - 1]!));
      hashes[key] = sha256(encodePng(parts[key]!));
    }
    break;
  }
  const raster = preserve ? source : side;
  if (!input.joint && input.rig) {
    checkRig(input.rig, parts);
    finish(input.rig);
    return { raster, rig: input.rig, warnings, reviewNotes };
  }
  const pictures = image(numbered(ids.map((k) => parts[k]!)), "pictures");
  const images = Object.fromEntries(ids.map((k) => [k, k + ".png"]));
  if (inherited) {
    let rig = inherited.rig;
    let faults: string[] = [];
    const dimensions = ids.map((k, i) => [i + 1, k, parts[k]!.width, parts[k]!.height]);
    for (let look = 0; look < 2; look++) {
      const assembly = partReference(
        {
          role: "assembly",
          path: "review.png",
          bytes: review(rig, finished(rig, parts, missing), raster, [], side),
        },
        {},
      );
      const result = await vision(
        [fitting, ...outline].join("\n") + "\n" + JSON.stringify({ rig, dimensions, faults }),
        [reference, pictures, assembly],
        fit.transform((value) => correct(rig, parts, value)),
        "correction",
        look > 0,
      ).catch((error: unknown) => {
        if (
          !look ||
          !(
            error instanceof InvalidReading ||
            (error instanceof ProviderError && error.providerCode === "length")
          )
        )
          throw error;
        warnings.push("Rejected second fit: " + error.message);
      });
      if (!result) break;
      rig = result.rig;
      if (result.reason) warnings.push(result.reason);
      faults = result.faults;
      if (!faults.length) break;
      warnings.push(...faults);
    }
    finish(rig);
    return { raster, rig, warnings, reviewNotes: [...faults, ...reviewNotes] };
  }
  const context = JSON.stringify({
    specs,
    requested,
    pictures: ids.map((k, i) => [i + 1, k, parts[k]!.width, parts[k]!.height]),
    ...(input.rig && { fixedParts: input.rig.parts, height: input.rig.height }),
  });
  const prompt = [jointPrompt, gaitNote, context].join("\n");
  const fixed = input.rig;
  const reply = fixed
    ? motion.transform((info) => ({ ...info, height: fixed.height, parts: fixed.parts }))
    : joints.transform((info) => {
        const lists = new Map(specs.map((spec) => [spec.name, Object.keys(spec.pictures)]));
        const missing = new Set(lists.keys());
        const parts = info.parts.map((part) => {
          const pictures = partPictures(lists, part);
          missing.delete(part.name);
          return { ...part, pictures };
        });
        if (missing.size) throw new InputError("Missing parts " + [...missing].join(", "));
        return { ...info, parts };
      });
  const readingSchema = reply.transform((info) => {
    const cycles = Object.fromEntries(Object.keys(requested).map((k) => [k, info.cycles[k]!]));
    const next: Rig = {
      images,
      height: info.height,
      parts: info.parts,
      cycles: { ...input.rig?.cycles, ...cycles },
    };
    checkRig(next, parts);
    return { next, notes: info.warnings, report: info.warnings, clean: false };
  });
  let rig: Rig | undefined;
  let retry = "";
  let concerns: string[] = [];
  for (let round = 0; round < 3; round++) {
    const current: Rig | undefined = rig;
    const schema = current
      ? correction.transform(({ faults, change }) => {
          const next = corrected(current, change, Object.keys(requested), !!fixed);
          checkRig(next, parts);
          const report =
            faults.length || Object.keys(change).length
              ? [`Correction ${round}: ${faults.join(", ")} ${JSON.stringify(change)}`]
              : [];
          return { next, notes: faults, report, clean: !faults.length };
        })
      : readingSchema;
    const reading = await vision(
      (current
        ? [
            correctPrompt,
            gaitNote,
            ...(fixed ? [] : outline),
            "Review " + round,
            context,
            bodyHeights(current, parts, Object.keys(requested)),
            JSON.stringify(current),
          ].join("\n")
        : prompt) + retry,
      current
        ? [
            reference,
            pictures,
            partReference(
              {
                role: "assembly",
                path: "review.png",
                bytes: review(current, finished(current, parts, missing), raster, [], side),
              },
              {},
            ),
          ]
        : [reference, pictures],
      schema,
      current ? "correction" : "joints",
      // A rejection determines the next prompt. Only replace it if no rig
      // survived and this is the final opportunity to produce one.
      round < 2 || !!current,
    ).catch((error: unknown) => {
      if (
        !(
          error instanceof InvalidReading ||
          (error instanceof ProviderError && error.providerCode === "length")
        )
      )
        throw error;
      if (!current && round === 2) throw error;
      warnings.push("Rejected joint reading " + (round + 1) + ": " + error.message);
      retry = "\nRetry " + (round + 1) + ". Previous error: " + error.message;
    });
    if (!reading) continue;
    retry = "";
    warnings.push(...reading.report);
    concerns = reading.notes;
    rig = reading.next;
    if (reading.clean) break;
  }
  finish(rig!);
  return { raster, rig: rig!, warnings, reviewNotes: [...concerns, ...reviewNotes] };
}
