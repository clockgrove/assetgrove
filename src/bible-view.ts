/**
 * The style view of a BIBLE.md: the palette, subject references, perspective sample, subject
 * descriptions, mood and style notes that `stage`, `generate-sheet`, `import`, `look-dev`,
 * `request-change` and `fix-frame` read. BIBLE.md is the one style bible; this view is derived from
 * it on every load and never written, so the constitution and these commands cannot drift apart.
 */
import { resolve } from "node:path";
import type { ArtBible, BibleDocument } from "./bible.ts";
import { LOOK_QUALIFIER } from "./proportions.ts";
import { bibleInkNames, biblePalette, ownProportions } from "./bible.ts";
import { realIfExists } from "./real-path.ts";
import type { BibleReference, StyleBible, StyleReference, StyleSubject } from "./types.ts";

type Axes = ArtBible["axes"];
type AxisKey = keyof Axes;

const AXES: [AxisKey, string][] = [
  ["rendering", "rendering"],
  ["realism", "realism"],
  ["proportions", "proportions"],
  ["outline", "outline"],
  ["shading", "shading"],
  ["detailDensity", "detail"],
  ["texture", "texture"],
  ["lightingKey", "lighting"],
];

function axisText(key: AxisKey, axes: Partial<Axes>): string | undefined {
  const value = axes[key];
  if (value === undefined) return undefined;
  return key === "outline" ? (value as Axes["outline"]).weight : String(value);
}

/**
 * The notes every asset gets, then each look's. An axis that a look overrides is written for every
 * asset with "unless the asset's look sets it", and the look adds its own value, so an asset with
 * no look keeps the world's whole style and one with a look gets its look's.
 */
function styleNotesOf(bible: ArtBible): {
  notes: string[];
  characterNotes: string[];
  looks: StyleBible["looks"];
} {
  const looks = bible.looks ?? {};
  const overridden = new Set(
    Object.values(looks).flatMap((look) => Object.keys(look) as AxisKey[]),
  );
  const notes: string[] = [];
  const characterNotes: string[] = [];
  for (const [key, label] of AXES) {
    const text = axisText(key, bible.axes);
    if (text === undefined) continue;
    const note = overridden.has(key) ? `${label}: ${text}${LOOK_QUALIFIER}` : `${label}: ${text}`;
    notes.push(note);
    // The proportions axis describes figures (heads, limbs), so it is the characters' alone.
    if (key === "proportions") characterNotes.push(note);
  }
  notes.push(`audience: ${bible.tone.audience}`, ...bible.tone.contentLimits);
  return {
    notes,
    characterNotes,
    looks: Object.fromEntries(
      Object.entries(looks).map(([name, look]) => [
        name,
        {
          notes: AXES.flatMap(([key, label]) => {
            const text = axisText(key, look);
            return text === undefined ? [] : [`${label} for this look: ${text}`];
          }),
        },
      ]),
    ),
  };
}

/**
 * The references: the positive anchors, less the perspective sample when it names no subject (one
 * that names a subject is that subject's reference too), then each identity lock's approved
 * turnaround and references not already listed for that subject. Negative anchors are planning's
 * alone and are not sent here.
 */
function referencesOf({
  data: bible,
  dir,
}: BibleDocument): Pick<StyleBible, "references" | "perspectiveAnchors"> {
  const real = (path: string) => realIfExists(resolve(dir, path));
  const perspective = bible.perspective === undefined ? undefined : real(bible.perspective);
  const { subjects = [], perspectiveAnchors } = Object.groupBy(bible.anchors.positive, (anchor) =>
    anchor.subject === undefined && perspective !== undefined && real(anchor.path) === perspective
      ? "perspectiveAnchors"
      : "subjects",
  );
  const anchors = subjects.map(({ path, role, subject, look, view, license, use }) => ({
    path,
    role,
    ...(subject !== undefined && { subject }),
    ...(look !== undefined && { look }),
    ...(view !== undefined && { view }),
    ...(license !== undefined && { license }),
    ...(use !== undefined && { use }),
  }));
  const listed = new Set(anchors.map((r) => `${r.subject ?? ""}\0${r.path}`));
  const locked: BibleReference[] = Object.entries(bible.identities).flatMap(([subject, lock]) =>
    [
      { path: lock.turnaround, role: "approved turnaround", subject },
      ...(lock.references ?? []).map((path) => ({ path, role: "identity reference", subject })),
    ]
      .map((r) => (lock.use !== undefined ? { ...r, use: lock.use } : r))
      .filter((r) => !listed.has(`${subject}\0${r.path}`)),
  );
  return {
    references: [...anchors, ...locked],
    ...(perspectiveAnchors && { perspectiveAnchors }),
  };
}

/**
 * Each subject's description: `subjects`, else what its identity lock says of it; its kind and
 * bounds from `subjects`, else from its lock.
 */
function subjectsOf(bible: ArtBible): StyleBible["subjects"] {
  const subjects: Record<string, StyleSubject> = {};
  for (const [name, lock] of Object.entries(bible.identities))
    subjects[name] = {
      description: [ownProportions(bible, name).proportions, ...lock.signatureFeatures]
        .filter(Boolean)
        .join("; "),
      ...(lock.kind !== undefined && { kind: lock.kind }),
      ...(lock.bounds !== undefined && { bounds: { ...lock.bounds } }),
    };
  for (const [name, subject] of Object.entries(bible.subjects ?? {})) {
    const kind = subject.kind ?? subjects[name]?.kind;
    const bounds = subject.bounds ?? subjects[name]?.bounds;
    subjects[name] = {
      description: subject.description,
      ...(kind !== undefined && { kind }),
      ...(bounds !== undefined && { bounds: { ...bounds } }),
    };
  }
  return subjects;
}

/** The bible's style references; an anchor's look and licence default to its anchor's. */
function styleReferencesOf(bible: ArtBible): StyleReference[] {
  return (bible.styleReferences ?? []).map((entry) => {
    const anchorUse =
      entry.anchor !== undefined
        ? bible.anchors.positive.find((a) => a.path === entry.anchor)?.use
        : undefined;
    const use = entry.use ?? anchorUse;
    const common = {
      rights: entry.rights,
      ...(entry.kind !== undefined && { kind: entry.kind }),
      ...(use !== undefined && { use }),
    };
    if (entry.asset !== undefined) {
      return {
        source: "asset" as const,
        ref: entry.asset,
        ...common,
        ...(entry.look !== undefined && { look: entry.look }),
      };
    }
    const anchor = bible.anchors.positive.find((a) => a.path === entry.anchor);
    const look = entry.look ?? anchor?.look;
    const license = anchor?.license ?? bible.referenceLicense;
    return {
      source: "anchor" as const,
      ref: entry.anchor as string,
      ...common,
      ...(look !== undefined && { look }),
      ...(license !== undefined && { license }),
    };
  });
}

/** The style view of a loaded BIBLE.md (see the module comment). */
export function styleBibleOf(doc: BibleDocument): StyleBible {
  const bible = doc.data;
  const { notes, characterNotes, looks } = styleNotesOf(bible);
  return {
    ...(bible.format !== undefined && { format: bible.format }),
    version: bible.version,
    ...(bible.referenceLicense !== undefined && { referenceLicense: bible.referenceLicense }),
    palette: biblePalette(bible),
    colorRule: bible.colorRule,
    ...(bible.colorRule === "palette" && { inkNames: bibleInkNames(bible) }),
    ...referencesOf(doc),
    ...(bible.perspective !== undefined && { perspective: bible.perspective }),
    ...(bible.perspectiveDescription !== undefined && {
      perspectiveDescription: bible.perspectiveDescription,
    }),
    subjects: subjectsOf(bible),
    ...(Object.keys(bible.identities).length && { lockedSubjects: Object.keys(bible.identities) }),
    ...((bible.styleReferences?.length ?? 0) > 0 && { styleReferences: styleReferencesOf(bible) }),
    mood: bible.tone.moodRange,
    notes,
    ...(characterNotes.length > 0 && { characterNotes }),
    looks,
  };
}
