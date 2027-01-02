import type { Raster } from "../image/raster.ts";
import { attachmentWarnings, covered, paintedPixel } from "./attachments.ts";
import { finished } from "./finish.ts";
import type { Picture } from "./paint.ts";
import { isFar } from "./pairs.ts";
import { silhouette } from "./review.ts";
import { joint, pose, type Part, type Parts, type Rig } from "./runtime.ts";
import { type AuthoredPose, carryStance, paintBounds } from "./stance.ts";

export type Match = { before: number; after: number; overlap: number } | { skipped: "ground" };

// One assembly shares registration and accepted placements across rounds.
// Neither belongs to the advisory score saved for an individual round.
interface FitState {
  ratio?: number;
  fitted?: Set<string>;
  placed?: Set<string>;
  feet?: Map<string, Record<string, number>[]>;
}

type Sizes = Parts<Pick<Raster, "width" | "height">>;
function layers(rig: Rig, sizes: Sizes) {
  return pose(rig, sizes, null, 0).map((layer) => {
    const { width, height } = sizes[layer.picture]!;
    const a = (layer.angle * Math.PI) / 180;
    const c = Math.cos(a) * layer.size,
      s = Math.sin(a) * layer.size;
    const x = layer.x + c * layer.left - s * layer.top;
    const y = layer.y + rig.height + s * layer.left + c * layer.top;
    return {
      layer,
      x,
      y,
      c,
      s,
      left: x + Math.min(0, c * width) + Math.min(0, -s * height),
      right: x + Math.max(0, c * width) + Math.max(0, -s * height),
      top: y + Math.min(0, s * width) + Math.min(0, c * height),
      bottom: y + Math.max(0, s * width) + Math.max(0, c * height),
    };
  });
}

export type PartEdges = Record<string, Picture["box"]>;

// When the ground obscures the outline, estimate the figure from its planned parts.
function plannedExtent(side: Raster, pictures: Picture[]) {
  const x = Math.min(...pictures.map((p) => p.box.left)) * side.width;
  const y = Math.min(...pictures.map((p) => p.box.top)) * side.height;
  return {
    x,
    y,
    width: Math.max(...pictures.map((p) => p.box.right)) * side.width - x,
    height: Math.max(...pictures.map((p) => p.box.bottom)) * side.height - y,
  };
}

export function partEdges(
  rig: Rig,
  images: Parts<Raster>,
  pictures: Picture[],
  side: Raster,
  figure: ReturnType<typeof silhouette>,
  ratio?: number,
): PartEdges | undefined {
  const near = pictures.filter((p) => p.side !== "far");
  if (!near.length) return;
  const planned = new Map(near.map((p) => [p.id, p]));
  const far = new Set(rig.parts.filter(isFar).map((p) => p.name));
  const bounds = paintBounds(rig, images);
  if (!(bounds.bottom > bounds.top)) return;
  const target = figure?.box ?? plannedExtent(side, near);
  // Register like the silhouette score, before its downsampling to a pixel grid.
  const scale = ratio ?? target.height / (bounds.bottom - bounds.top);
  const x = target.x + target.width / 2 - (scale * (bounds.left + bounds.right)) / 2;
  const y = target.y + target.height - scale * bounds.bottom;
  const delta = (pixels: number) => Math.round((1000 * pixels) / target.height) / 1000;
  const result: PartEdges = Object.create(null);
  for (const { layer, top, bottom, left, right } of bounds.layers) {
    const picture = planned.get(layer.picture);
    if (picture?.part !== layer.name || far.has(layer.name)) continue;
    const { box } = picture;
    result[layer.name] = {
      top: delta(y + scale * top - box.top * side.height),
      bottom: delta(y + scale * bottom - box.bottom * side.height),
      left: delta(x + scale * left - box.left * side.width),
      right: delta(x + scale * right - box.right * side.width),
    };
  }
  return Object.keys(result).length ? result : undefined;
}

// Draw only the area each picture covers. Reuse the buffers and visit only
// occupied samples when moving the feet and horizontal centre into register.
function measure(
  side: Raster,
  { shape, box }: NonNullable<ReturnType<typeof silhouette>>,
  ratio: number,
) {
  const scale = Math.min(1, 128 / Math.max(box.width, box.height));
  const w = Math.max(1, Math.round(scale * box.width)),
    h = Math.max(1, Math.round(scale * box.height));
  const target = new Int32Array(w * h);
  let area = 0;
  const rgb = (image: Raster, i: number, shade: number) =>
    (Math.round(image.data[i]! * shade) << 16) |
    (Math.round(image.data[i + 1]! * shade) << 8) |
    Math.round(image.data[i + 2]! * shade);
  target.fill(-1);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i =
        4 *
        ((box.y + Math.floor((y + 0.5) / scale)) * side.width +
          box.x +
          Math.floor((x + 0.5) / scale));
      if (x + 0.5 < scale * box.width && y + 0.5 < scale * box.height && shape.data[i + 3]) {
        target[y * w + x] = rgb(side, i, 1);
        area++;
      }
    }
  const pitch = 384;
  const pixels = new Int32Array(pitch * pitch);
  const owner = new Int32Array(pixels.length);
  const touched = new Int32Array(pixels.length);
  const zoom = scale * ratio;
  return (rig: Rig, images: Parts<Raster>, sizes: Sizes, visible?: Set<string>) => {
    const draw = layers(rig, sizes);
    const ox = Math.min(...draw.map((p) => p.left)) * zoom;
    const oy = Math.min(...draw.map((p) => p.top)) * zoom;
    const placed = draw.map((p) => p.layer);
    let count = 0,
      left = pitch,
      right = 0,
      bottom = 0;
    owner.fill(-1);
    for (const [
      index,
      { layer, x, y, c, s, left: l, right: r, top: t, bottom: b },
    ] of draw.entries()) {
      const image = images[layer.picture]!;
      const stretch = image.width / sizes[layer.picture]!.width;
      const inv = 1 / (zoom * layer.size ** 2);
      const fade = sizes === images ? joint(rig, images, placed, layer) : undefined;
      const endX = Math.ceil(r * zoom - ox),
        endY = Math.ceil(b * zoom - oy);
      if (!(endX <= pitch && endY <= pitch)) return { score: 0, overlap: 0 };
      for (let row = Math.floor(t * zoom - oy); row < endY; row++) {
        const dy = row + oy + 0.5 - y * zoom;
        for (let col = Math.floor(l * zoom - ox); col < endX; col++) {
          const dx = col + ox + 0.5 - x * zoom;
          const u = Math.floor((dx * c + dy * s) * inv * stretch),
            v = Math.floor((dy * c - dx * s) * inv);
          if (u < 0 || v < 0 || u >= image.width || v >= image.height) continue;
          const i = 4 * (v * image.width + u),
            alpha = image.data[i + 3]!;
          if ((fade?.alpha(u, v, alpha) ?? alpha) < 32) continue;
          const p = row * pitch + col;
          if (owner[p] === -1) {
            touched[count++] = p;
            left = Math.min(left, col);
            right = Math.max(right, col);
            bottom = Math.max(bottom, row);
          }
          owner[p] = index;
          pixels[p] = rgb(image, i, layer.far ? 0.8 : 1);
        }
      }
    }
    const hits = visible && new Uint32Array(placed.length);
    const coverage = visible && new Uint32Array(placed.length);
    const shift = Math.round((w - 1 - left - right) / 2);
    let common = 0,
      error = 0;
    for (let j = 0; j < count; j++) {
      const p = touched[j]!;
      if (coverage) coverage[owner[p]!]!++;
      const x = (p % pitch) + shift,
        y = Math.floor(p / pitch) + h - 1 - bottom;
      if (x < 0 || x >= w || y < 0) continue;
      const ref = target[y * w + x]!;
      if (ref < 0) continue;
      if (hits) hits[owner[p]!]!++;
      common++;
      const a = pixels[p]!;
      error +=
        Math.abs((a >> 16) - (ref >> 16)) +
        Math.abs(((a >> 8) & 255) - ((ref >> 8) & 255)) +
        Math.abs((a & 255) - (ref & 255));
    }
    // A few edge samples touching a different piece give no reliable
    // correspondence. Never pull an occluded part out to chase that edge.
    if (visible && coverage && hits)
      for (const [i, layer] of placed.entries())
        if (hits[i]! > coverage[i]! / 10) visible.add(layer.name);
    // Re-sampling a contour can move an edge by one sample. When the
    // colours and regions still agree in both directions, leave it alone.
    if (visible && ratio !== 1 && count && area) {
      const sample = (x: number, y: number) => {
        if (x < shift || x >= shift + pitch) return -1;
        const p = (y + bottom - h + 1) * pitch + x - shift;
        return owner[p] !== undefined && owner[p]! >= 0 ? pixels[p]! : -1;
      };
      const reference = (x: number, y: number) =>
        x < 0 || x >= w ? -1 : (target[y * w + x] ?? -1);
      function nearby(read: typeof sample, x: number, y: number, color: number) {
        for (let j = y - 1; j <= y + 1; j++)
          for (let i = x - 1; i <= x + 1; i++) if (read(i, j) === color) return true;
        return false;
      }
      function same() {
        for (let j = 0; j < count; j++) {
          const p = touched[j]!;
          if (
            !nearby(
              reference,
              (p % pitch) + shift,
              Math.floor(p / pitch) + h - 1 - bottom,
              pixels[p]!,
            )
          )
            return false;
        }
        for (let p = 0; p < target.length; p++)
          if (target[p]! >= 0 && !nearby(sample, p % w, Math.floor(p / w), target[p]!))
            return false;
        return true;
      }
      if (same()) visible.clear();
    }
    const union = Math.max(1, count + area - common);
    return { score: (common - error / (3 * 255 * 2)) / union, overlap: common / union };
  };
}

// Leave a collar of paint around a moved pivot, even between samples.
function interior(image: Raster, pin: number[]) {
  const r = Math.max(1, Math.min(image.width, image.height) * 0.04);
  for (const dx of [-r, 0, r])
    for (const dy of [-r, 0, r]) {
      const x = pin[0]! + dx / image.width,
        y = pin[1]! + dy / image.height;
      if (!paintedPixel(image, Math.floor(x * image.width), Math.floor(y * image.height)))
        return false;
    }
  return true;
}

function copies(rig: Rig) {
  const groups = new Map<string, Part[]>();
  for (const part of rig.parts) {
    const key = part.pictures[0]!;
    const group = groups.get(key) ?? [];
    if (part.far) group.push(part);
    else group.unshift(part);
    groups.set(key, group);
  }
  return groups;
}

export interface JointChanges {
  before: Rig;
  faults: Map<string, string>;
  conflicts: Map<string, string>;
  authored: AuthoredPose;
}

/** Filter sparse edits before validation. A general concern cannot release a joint. */
export function jointChanges(
  rig: Rig,
  fitted: ReadonlySet<string>,
  edits: Record<string, Partial<Part> & { jointFault?: string }> = {},
  authored: AuthoredPose = { moment: () => undefined },
) {
  const changes: JointChanges = { before: rig, faults: new Map(), conflicts: new Map(), authored };
  for (const group of copies(rig).values()) {
    const held = group.find((p) => fitted.has(p.name) && !edits[p.name]?.jointFault);
    const dimensions = ["size", "wide"] as const;
    const shared = !held && group.length > 1;
    const values = (key: (typeof dimensions)[number]) =>
      new Set(group.map((p) => edits[p.name]?.[key]).filter((v) => v !== undefined));
    const contradictory = shared && dimensions.some((key) => values(key).size > 1);
    for (const old of group) {
      const edit = edits[old.name];
      if (!edit) continue;
      const resize = dimensions.some((key) => (edit[key] ?? old[key] ?? 1) !== (old[key] ?? 1));
      if (held || contradictory) {
        delete edit.size;
        delete edit.wide;
      }
      const fittedPart = fitted.has(old.name);
      const fault = edit.jointFault || "geometry correction";
      if (resize && (edit.jointFault || !fittedPart) && (held || contradictory)) {
        const reason = held
          ? "dimensions are shared with held part " + held.name
          : "copies requested different dimensions";
        changes.conflicts.set(
          old.name,
          "Kept joint " + old.name + " because " + reason + ": " + fault,
        );
      }
      if (fittedPart || changes.conflicts.has(old.name)) delete edit.parent;
      if ((fittedPart && !edit.jointFault) || changes.conflicts.has(old.name)) {
        delete edit.pin;
        delete edit.attach;
        delete edit.rest;
        continue;
      }
      if (
        resize ||
        (edit.parent !== undefined && edit.parent !== old.parent) ||
        edit.pin?.some((v, i) => v !== old.pin[i]) ||
        edit.attach?.some((v, i) => v !== old.attach[i]) ||
        (edit.rest ?? old.rest) !== old.rest
      )
        changes.faults.set(old.name, fault);
    }
    // Propagate after recording explicit edits so unnamed copies stay free to move.
    if (shared && !contradictory) {
      for (const key of dimensions) {
        const [value] = values(key);
        if (value === undefined) continue;
        for (const part of group) {
          const edit = (edits[part.name] ??= {});
          edit[key] = value;
          if (edit.jointFault && value !== (part[key] ?? 1))
            changes.faults.set(part.name, edit.jointFault);
        }
      }
    }
  }
  return changes;
}

interface JointReview extends JointChanges {
  refused: string[];
}

function fitPictures(rig: Rig, parts: Parts<Raster>, painted: string[]) {
  // As in finishing, the near copy owns shared dimensions. Establish
  // this constraint before taking the baseline for the search.
  const supplied = (p: Part) => p.pictures.some((key) => !painted.includes(key));
  const groups = copies(rig);
  for (const group of groups.values()) {
    if (group.some(supplied)) continue;
    for (const p of group.slice(1)) {
      if (p.size !== group[0]!.size) p.size = group[0]!.size;
      if (p.wide !== group[0]!.wide) p.wide = group[0]!.wide;
    }
  }
  return finished(rig, parts, painted);
}

// Share the exact pictures checked at reading time with scoring, review and delivery.
export function prepareFit(
  rig: Rig,
  parts: Parts<Raster>,
  painted: string[],
  figure: ReturnType<typeof silhouette>,
) {
  if (!painted.length) return { images: parts, figure };
  const images = figure ? fitPictures(rig, parts, painted) : finished(rig, parts, painted);
  return { images, figure };
}

export function fitStanding(
  rig: Rig,
  parts: Parts<Raster>,
  painted: string[],
  side: Raster,
  state: FitState = {},
  review?: JointReview,
  prepared?: ReturnType<typeof prepareFit>,
): Match {
  if (review?.conflicts.size) {
    review.refused.push(...review.conflicts.values());
    rig.height = review.before.height;
    rig.cycles = structuredClone(review.before.cycles);
  }
  const figure = prepared ? prepared.figure : silhouette(side);
  if (!figure) return { skipped: "ground" };
  const supplied = (p: Part) => p.pictures.some((key) => !painted.includes(key));
  let original = prepared?.images ?? fitPictures(rig, parts, painted);
  if (state.ratio === undefined) {
    // The paint sheet and reference may have been made at different resolutions.
    const { left, right, top, bottom } = paintBounds(rig, original);
    const ratio =
      Math.hypot(figure.box.width, figure.box.height) / Math.hypot(right - left, bottom - top);
    const baseline = (zoom: number) => measure(side, figure, zoom)(rig, original, original).score;
    state.ratio =
      Math.min(figure.box.width, figure.box.height) > 1 &&
      ratio > 0 &&
      Number.isFinite(ratio) &&
      ratio !== 1 &&
      baseline(ratio) > baseline(1)
        ? ratio
        : 1;
  }
  const score = measure(side, figure, state.ratio);
  // Discarded pose edits must not override adjustments for surviving joints.
  const edit = review?.conflicts.size ? undefined : review?.authored;
  const priorFeet = state.feet;
  const authored: AuthoredPose = {
    height: edit?.height,
    moment(name, i) {
      const current = edit?.moment(name, i);
      return { ...current, angles: { ...priorFeet?.get(name)?.[i], ...current?.angles } };
    },
  };
  let accepted = !!edit;
  if (review?.faults.size) {
    // Reconstruct the prior stance with unrelated review edits intact for movement and rollback.
    const baseline = structuredClone({
      ...rig,
      height: review.before.height,
      cycles: review.before.cycles,
    });
    const prior = new Map(review.before.parts.map((p) => [p.name, p]));
    const resized = new Set<string>();
    for (const name of review.faults.keys()) {
      const old = prior.get(name)!;
      const part = baseline.parts.find((p) => p.name === name)!;
      part.parent = old.parent;
      part.pin = old.pin;
      part.attach = old.attach;
      part.rest = old.rest;
      if (part.size !== old.size || part.wide !== old.wide) resized.add(old.pictures[0]!);
    }
    for (const part of baseline.parts)
      if (resized.has(part.pictures[0]!)) {
        const old = prior.get(part.name)!;
        part.size = old.size;
        part.wide = old.wide;
      }
    const previous = finished(baseline, parts, painted);
    if (carryStance(baseline, rig, original, previous, authored)) {
      const placed = (state.placed ??= new Set());
      for (const name of review.faults.keys()) placed.add(name);
    } else {
      accepted = false;
      // A retained picture offset can put the restored attachment off paint.
      const misses = attachmentWarnings(baseline, previous);
      if (misses.length) {
        review.refused.push("Restored the previous assembly: " + misses.join(", "));
        Object.assign(rig, structuredClone(review.before));
        original = fitPictures(rig, parts, painted);
      } else {
        Object.assign(rig, baseline);
        original = previous;
      }
      if (prepared) prepared.images = original;
      for (const [name, fault] of review.faults)
        review.refused.push(
          "Kept joint " + name + " because the movement could not follow the joint: " + fault,
        );
    }
  }
  const visible = new Set<string>();
  const start = score(rig, original, original, visible);
  // Both assembly paths reuse state even on a clean second look. Snapshot
  // only accepted foot angles, since cast replies can refer to a mutable rig.
  if (accepted) {
    const feet = new Set<string>();
    for (const { moments } of Object.values(rig.cycles))
      for (const { contact } of moments) if (contact) feet.add(contact.part);
    state.feet = new Map(
      Object.entries(rig.cycles).map(([name, { moments }]) => [
        name,
        moments.map((_, i) =>
          Object.fromEntries(
            Object.entries(authored.moment(name, i)!.angles!).filter(([part]) => feet.has(part)),
          ),
        ),
      ]),
    );
  }
  const corrections: AuthoredPose = {
    moment: (name, i) => ({ angles: state.feet?.get(name)?.[i] }),
  };
  const fixed = (p: Part) =>
    supplied(p) ||
    state.placed?.has(p.name) ||
    review?.faults.has(p.name) ||
    review?.conflicts.has(p.name);
  // A size change can hide an attachment error and vice versa. Try
  // both orders from the same pose, comparing the finished drawings.
  let winner = rig;
  let result = start;
  for (const attachFirst of [false, true]) {
    if (result.score === 1 || !visible.size) break;
    const next = structuredClone(rig);
    const groups = copies(next);
    const sizes: Sizes = { ...original };
    const nodes = new Map(next.parts.map((p) => [p.name, p]));
    const locked = new Set<string>();
    const pivots = new Set<string>();
    // Paint on both sides of the common pivot guarantees contact at every
    // rotation. Preserve the local geometry of joints without that guarantee.
    for (const p of next.parts) {
      if (!p.parent) continue;
      const parent = nodes.get(p.parent)!;
      if (!covered(original, parent, p.attach) || !covered(original, p, p.pin)) {
        pivots.add(p.name);
        locked.add(p.name);
        locked.add(p.parent);
      }
    }
    let best = score(next, original, sizes);
    function step(
      value: number,
      delta: number,
      min: number,
      max: number,
      set: (n: number) => void,
      valid = () => true,
    ) {
      let chosen = value;
      for (const n of [value - delta, value + delta]) {
        if (n < min || n > max) continue;
        set(n);
        if (!valid()) continue;
        const trial = score(next, original, sizes);
        if (trial.score > best.score && trial.overlap >= best.overlap) {
          chosen = n;
          best = trial;
        }
      }
      set(chosen);
    }
    for (const d of [1, 1, 0.5, 0.5, 0.25, 0.125]) {
      for (const [i, p] of next.parts.entries()) {
        if (!visible.has(p.name) || pivots.has(p.name) || fixed(p)) continue;
        const base = rig.parts[i]!;
        function move() {
          if (!p.parent || locked.has(p.name)) return;
          const parent = original[nodes.get(p.parent)!.pictures[0]!]!;
          for (const axis of [0, 1] as const) {
            const at = base.attach[axis];
            step(
              p.attach[axis],
              0.06 * d,
              Math.max(0, at - 0.15),
              Math.min(1, at + 0.15),
              (n) => {
                p.attach[axis] = n;
              },
              () => interior(parent, p.attach),
            );
          }
        }
        if (attachFirst) move();
        const turn = (degrees: number) =>
          step(p.rest, degrees, base.rest - 24, base.rest + 24, (n) => {
            p.rest = n;
          });
        const prior = p.rest;
        turn(8 * d);
        if (!p.parent && d === 1 && p.rest === prior) turn(4);
        const key = p.pictures[0]!;
        const group = groups.get(key)!;
        if (
          p === group.find((q) => visible.has(q.name)) &&
          !group.some((q) => fixed(q) || locked.has(q.name))
        ) {
          const size = base.size ?? 1,
            wide = base.wide ?? 1;
          step(p.size ?? 1, size * 0.1 * d, size * 0.75, size * 1.25, (n) => {
            for (const q of group) q.size = n;
          });
          if (group.every((q) => q.pictures.length === 1) && painted.includes(key)) {
            step(
              p.wide ?? 1,
              wide * 0.1 * d,
              Math.max(0.25, wide * 0.75),
              Math.min(4, wide * 1.25),
              (n) => {
                for (const q of group) q.wide = n;
                sizes[key] = {
                  width: Math.max(1, Math.round(parts[key]!.width * n)),
                  height: parts[key]!.height,
                };
              },
            );
          }
        }
        if (!attachFirst) move();
      }
    }
    const final = finished(next, parts, painted);
    const end = score(next, final, final);
    const joined = next.parts.every(
      (p) =>
        !p.parent ||
        (covered(final, nodes.get(p.parent)!, p.attach) &&
          (pivots.has(p.name) || covered(final, p, p.pin))),
    );
    if (
      joined &&
      end.score > result.score &&
      end.overlap >= start.overlap &&
      carryStance(rig, next, final, original, corrections)
    ) {
      result = end;
      winner = next;
      if (prepared) prepared.images = final;
    }
  }
  if (winner !== rig) {
    // Count only accepted changes. A trial can write an explicit default
    // size or width even when neither dimension improved the match.
    for (const [i, part] of winner.parts.entries()) {
      const prior = rig.parts[i]!;
      if (
        part.rest !== prior.rest ||
        (part.size ?? 1) !== (prior.size ?? 1) ||
        (part.wide ?? 1) !== (prior.wide ?? 1) ||
        part.attach.some((value, axis) => value !== prior.attach[axis])
      )
        state.fitted?.add(part.name);
    }
    Object.assign(rig, winner);
  }
  return { before: start.score, after: result.score, overlap: result.overlap };
}
