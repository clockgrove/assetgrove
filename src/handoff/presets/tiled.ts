/**
 * The `tiled` preset: a Tiled map imports a tile sheet's hand-off as a tileset with nothing
 * set by hand. For any tile sheet (an image hand-off whose output carries a `layout`, read as
 * `godot:tile-set` and `unity` read it) it writes `<sheet>.tsx` beside the image: the grid, each
 * `output.animations` group as one animated tile, and for a terrain sheet (`output.autotile`, or a
 * corner-16 sheet staged without one) a Wang set whose type follows the autotile's mode (`corners`
 * a corner set, `sides` an edge set, `corners-and-sides` a mixed one), colour 1 the lower terrain
 * and 2 the upper, and each listed cell's corner or edge colours as its `wangid`.
 *
 * An existing `.tsx` is merged: the preset owns the tileset's grid attributes, the `<image>`'s source
 * and size, every tile's `<animation>` and, in the Wang set named after the asset, its type, colour
 * names and colours and `wangtile`s; every other element and attribute (a tile's properties and
 * collision objects, `trans`, a Wang set's `tile` or `class`, the developer's own Wang sets) is kept. It records a
 * hash of what it owns in the tileset property `assetgrove`; when an owned value differs from what
 * it would write and the file no longer holds that hash, the developer changed it, and the
 * hand-off is refused before anything is written (exit 6 `conflict:`), as the Godot presets refuse
 * an edited resource.
 *
 * The XML is written and read with `fast-xml-parser`; the check parses the written file back and
 * applies the TMX format's tileset rules, with no Tiled install.
 */
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { XMLBuilder, XMLParser, XMLValidator } from "fast-xml-parser";
import { z } from "zod";
import { frameLayoutOf } from "../../frames.ts";
import { InputError } from "../../errors.ts";
import { decodeImage } from "../../image/raster.ts";
import { HandoffCheckError } from "./check-error.ts";
import type { AssetPreset, PresetContext, PresetFile, TargetRead } from "./index.ts";
import { gridOf } from "./unity.ts";

export const TILED_PRESET = "tiled";
/** The TMX format version the file declares. */
const TMX_VERSION = "1.10";
/** The tileset property holding the preset's record, and its value's prefix. */
const RECORD_PROPERTY = "assetgrove";
const RECORD = "assetgrove:";
const CORNER16_LAYOUT = "corner-16";
/** The Wang set type of each autotile mode. */
export const WANG_TYPES = {
  corners: "corner",
  sides: "edge",
  "corners-and-sides": "mixed",
} as const;
type AutotileMode = keyof typeof WANG_TYPES;
/** A `wangid`'s eight positions in order: top, top-right, right, ... top-left. */
const WANG_POSITIONS = ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const;
/** The neighbours each mode's peering bits name. */
const MODE_NEIGHBOURS: Record<AutotileMode, readonly string[]> = {
  corners: ["nw", "ne", "sw", "se"],
  sides: ["n", "e", "s", "w"],
  "corners-and-sides": WANG_POSITIONS,
};
/** Each corner's bit in a corner-16 tile index, set where the corner is the upper terrain. */
const CORNER_BITS = { nw: 1, ne: 2, sw: 4, se: 8 } as const;
/** Tiled's first two default Wang colours. */
const WANG_COLOURS = ["#ff0000", "#00ff00"] as const;

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const named = (v: unknown): v is string => typeof v === "string" && v !== "";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const refuse = (what: string) => new InputError(`preset "${TILED_PRESET}": ${what}`);

/**
 * The columns and rows Tiled reads from an image, as libtiled's `Tileset::columnCountForWidth`
 * and `rowCountForHeight` compute them: the margin is taken once, not on both sides.
 */
export const tiledCount = (size: number, margin: number, spacing: number, cell: number) =>
  Math.floor((size - margin + spacing) / (cell + spacing));

/** What the preset owns of a `.tsx`, as it writes it and as it reads one back. */
export interface TiledOwned {
  grid: {
    tilewidth: number;
    tileheight: number;
    margin: number;
    spacing: number;
    tilecount: number;
    columns: number;
  };
  image: { source: string; width: number; height: number };
  /** Each animated tile's id with its frames as `[tileid, durationMs]`, by tile id. */
  animations: [number, [number, number][]][];
  /** The Wang set named after the asset: its type, colours and tiles by id; null when none. */
  wangset: {
    type: string;
    colors: [string, string][];
    tiles: [number, string][];
  } | null;
}

/** What the preset writes for one tile sheet. */
export interface TiledSheet {
  assetId: string;
  media: string;
  /** The `.tsx`, beside the image. */
  file: string;
  owned: TiledOwned;
}

/** `[row, column]` of a cell address `r<row>c<column>` inside the grid, else undefined. */
const cellOf = (address: unknown, columns: number, rows: number): number | undefined => {
  const at = typeof address === "string" ? /^r(0|[1-9]\d*)c(0|[1-9]\d*)$/.exec(address) : null;
  if (at === null) return undefined;
  const [row, column] = [Number(at[1]), Number(at[2])];
  return row < rows && column < columns ? row * columns + column : undefined;
};

/** The sheet's animated tiles from `output.animations`: the first frame's cell is the tile. */
function animationsOf(value: unknown, columns: number, rows: number): TiledOwned["animations"] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw refuse("output.fields.animations is not a list");
  const tiles = new Map<number, [number, number][]>();
  value.forEach((entry, index) => {
    const { frames, durationMs } = record(entry);
    const name = `animation ${index} of output.fields.animations`;
    const ids = Array.isArray(frames) ? frames.map((f) => cellOf(f, columns, rows)) : [];
    if (ids.length < 2 || ids.some((id) => id === undefined))
      throw refuse(`${name} needs at least two frame cells r<row>c<column> inside the grid`);
    if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 1)
      throw refuse(`${name} needs a durationMs of at least 1`);
    if (tiles.has(ids[0]!)) throw refuse(`${name} starts on the cell another animation starts on`);
    tiles.set(
      ids[0]!,
      ids.map((id) => [id!, Math.round(durationMs)]),
    );
  });
  return [...tiles].sort((a, b) => a[0] - b[0]);
}

/** A `wangid` from peering terrains (0 lower, 1 upper): colour terrain + 1, 0 where unnamed. */
const wangId = (peering: Record<string, unknown>) =>
  WANG_POSITIONS.map((p) => (peering[p] === 0 || peering[p] === 1 ? peering[p] + 1 : 0)).join(",");

/** The Wang set of a terrain sheet, from `output.autotile` or corner-16's table; else null. */
function wangsetOf(
  spec: Record<string, unknown>,
  output: Record<string, unknown>,
  columns: number,
  rows: number,
): TiledOwned["wangset"] {
  const staged = output["autotile"] === undefined && output["layout"] === CORNER16_LAYOUT;
  if (output["autotile"] === undefined && !staged) return null;
  let mode: AutotileMode = "corners";
  const tiles: [number, string][] = [];
  if (staged) {
    if (columns !== 4 || rows !== 4)
      throw refuse(`output.fields.grid must be 4 columns and 4 rows for layout ${CORNER16_LAYOUT}`);
    for (let i = 0; i < 16; i++)
      tiles.push([
        i,
        wangId(
          Object.fromEntries(Object.entries(CORNER_BITS).map(([k, bit]) => [k, i & bit ? 1 : 0])),
        ),
      ]);
  } else {
    const autotile = record(output["autotile"]);
    if (typeof autotile["mode"] !== "string" || !Object.hasOwn(WANG_TYPES, autotile["mode"]))
      throw refuse(
        `output.fields.autotile needs a mode, one of ${Object.keys(WANG_TYPES).join(", ")}`,
      );
    mode = autotile["mode"] as AutotileMode;
    if (!Array.isArray(autotile["tiles"]))
      throw refuse("output.fields.autotile needs a list of tiles");
    const neighbours = MODE_NEIGHBOURS[mode];
    for (const entry of autotile["tiles"] as unknown[]) {
      const { cell, peering } = record(entry);
      const id = cellOf(cell, columns, rows);
      const bits = record(peering);
      if (id === undefined || tiles.some(([t]) => t === id))
        throw refuse(`output.fields.autotile names ${String(cell)}, not one new cell of the grid`);
      if (
        Object.keys(bits).length !== neighbours.length ||
        !neighbours.every((n) => bits[n] === 0 || bits[n] === 1)
      )
        throw refuse(
          `output.fields.autotile gives ${String(cell)} peering bits other than ${neighbours.join(", ")} as 0 or 1`,
        );
      tiles.push([id, wangId(bits)]);
    }
    tiles.sort((a, b) => a[0] - b[0]);
  }
  const terrains = record(spec["terrains"] ?? output["terrains"]);
  if (!named(terrains["lower"]) || !named(terrains["upper"]))
    throw refuse(`the terrain sheet names no terrains (fields.terrains { lower, upper })`);
  return {
    type: WANG_TYPES[mode],
    colors: [
      [terrains["lower"], WANG_COLOURS[0]],
      [terrains["upper"], WANG_COLOURS[1]],
    ],
    tiles,
  };
}

/** Whether the hand-off is a tile sheet: its output carries a layout. */
const isTileSheet = (ctx: PresetContext) => named(record(ctx.context["output"])["layout"]);

/** The tile sheet's `.tsx` path and what the preset owns in it, from the hand-off. */
export async function tiledSheet(ctx: PresetContext, read: TargetRead): Promise<TiledSheet> {
  const spec = record(ctx.context["spec"]);
  const output = record(ctx.context["output"]);
  const assetId = spec["assetId"];
  const path = output["path"];
  if (!named(assetId) || !named(path)) throw refuse("the hand-off names no asset id or media path");
  const media = path.replaceAll("\\", "/");
  const bytes = ctx.mediaBytes ?? (await read(media, "media"));
  if (bytes === undefined) throw refuse(`${media} cannot be read`);
  const { width, height } = decodeImage(bytes);
  const g = gridOf(ctx, output, TILED_PRESET);
  if (
    g.margin * 2 + g.columns * g.cellWidth + (g.columns - 1) * g.spacing > width ||
    g.margin * 2 + g.rows * g.cellHeight + (g.rows - 1) * g.spacing > height
  )
    throw refuse(`the tile sheet's grid does not fit its ${width}x${height} image`);
  const across = tiledCount(width, g.margin, g.spacing, g.cellWidth);
  const down = tiledCount(height, g.margin, g.spacing, g.cellHeight);
  if (across !== g.columns || down !== g.rows)
    throw refuse(
      `Tiled reads the ${width}x${height} image as ${across} columns and ${down} rows, not the grid's ${g.columns} and ${g.rows}`,
    );
  const { dir, name } = posix.parse(media);
  return {
    assetId,
    media,
    file: posix.join(dir, `${name}.tsx`),
    owned: {
      grid: {
        tilewidth: g.cellWidth,
        tileheight: g.cellHeight,
        margin: g.margin,
        spacing: g.spacing,
        tilecount: g.columns * g.rows,
        columns: g.columns,
      },
      image: { source: posix.basename(media), width, height },
      animations: animationsOf(output["animations"], g.columns, g.rows),
      wangset: wangsetOf(spec, output, g.columns, g.rows),
    },
  };
}

// The XML tree as fast-xml-parser keeps it in order: each node `{ [tag]: children, ":@": attrs }`.
type Attrs = Record<string, string>;
type XmlNode = Record<string, unknown> & { ":@"?: Attrs };
const XML_OPTIONS = {
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "",
  parseAttributeValue: false,
  parseTagValue: false,
  trimValues: true,
} as const;
const tagOf = (node: XmlNode) => Object.keys(node).find((k) => k !== ":@") ?? "";
const kids = (node: XmlNode) => node[tagOf(node)] as XmlNode[];
const attrs = (node: XmlNode): Attrs => node[":@"] ?? {};
const strings = (a: Record<string, string | number>): Attrs =>
  Object.fromEntries(Object.entries(a).map(([k, v]) => [k, String(v)]));
const el = (
  tag: string,
  a: Record<string, string | number>,
  children: XmlNode[] = [],
): XmlNode => ({
  [tag]: children,
  ":@": strings(a),
});
const childrenNamed = (node: XmlNode, tag: string) => kids(node).filter((n) => tagOf(n) === tag);
/** An attribute as an integer; anything else NaN, so it compares unequal. */
const int = (v: string | undefined) =>
  v !== undefined && /^-?\d+$/.test(v) ? Number(v) : Number.NaN;

/** Parses a `.tsx`; a file that is not well-formed XML with a `<tileset>` root is undefined. */
function parseTsx(text: string): { doc: XmlNode[]; tileset: XmlNode } | undefined {
  if (XMLValidator.validate(text) !== true) return undefined;
  const doc = new XMLParser(XML_OPTIONS).parse(text) as XmlNode[];
  const roots = doc.filter((n) => !tagOf(n).startsWith("?"));
  return roots.length === 1 && tagOf(roots[0]!) === "tileset"
    ? { doc, tileset: roots[0]! }
    : undefined;
}

/** The `assetgrove` property node of the tileset, if any. */
const recordNode = (tileset: XmlNode) =>
  childrenNamed(tileset, "properties")
    .flatMap((p) => childrenNamed(p, "property"))
    .find((p) => attrs(p)["name"] === RECORD_PROPERTY);

/** What the preset owns, as a parsed `.tsx` holds it. */
function readOwned(tileset: XmlNode, assetId: string): TiledOwned {
  const t = attrs(tileset);
  const image = attrs(childrenNamed(tileset, "image")[0] ?? { image: [] });
  const animations: TiledOwned["animations"] = [];
  for (const tile of childrenNamed(tileset, "tile"))
    for (const animation of childrenNamed(tile, "animation"))
      animations.push([
        int(attrs(tile)["id"]),
        childrenNamed(animation, "frame").map((f) => [
          int(attrs(f)["tileid"]),
          int(attrs(f)["duration"]),
        ]),
      ]);
  animations.sort((a, b) => a[0] - b[0]);
  const set = childrenNamed(tileset, "wangsets")
    .flatMap((w) => childrenNamed(w, "wangset"))
    .find((w) => attrs(w)["name"] === assetId);
  return {
    grid: {
      tilewidth: int(t["tilewidth"]),
      tileheight: int(t["tileheight"]),
      margin: int(t["margin"] ?? "0"),
      spacing: int(t["spacing"] ?? "0"),
      tilecount: int(t["tilecount"]),
      columns: int(t["columns"]),
    },
    image: {
      source: image["source"] ?? "",
      width: int(image["width"]),
      height: int(image["height"]),
    },
    animations,
    wangset:
      set === undefined
        ? null
        : {
            type: attrs(set)["type"] ?? "",
            colors: childrenNamed(set, "wangcolor").map((c) => [
              attrs(c)["name"] ?? "",
              attrs(c)["color"] ?? "",
            ]),
            tiles: childrenNamed(set, "wangtile")
              .map((w): [number, string] => [int(attrs(w)["tileid"]), attrs(w)["wangid"] ?? ""])
              .sort((a, b) => a[0] - b[0]),
          },
  };
}

const ownedHash = (owned: TiledOwned) => `${RECORD}${sha(JSON.stringify(owned))}`;

/** The rank of each tileset child in the order the TMX format lists them; others go after the grid. */
const ORDER = ["tileoffset", "grid", "properties", "image", "terraintypes", "tile", "wangsets"];
const rank = (node: XmlNode) => {
  const tag = tagOf(node);
  const at = ORDER.indexOf(tag);
  return at === -1 ? 1.5 : tag === "tile" ? 5 + int(attrs(node)["id"]) / 1e9 : at;
};

/** The `.tsx` the preset writes: the existing one merged, or a new one; a conflict is refused. */
export function tiledTsx(
  sheet: TiledSheet,
  existing: string | undefined,
): { text: string; conflicts: string[] } {
  const { owned, file, assetId } = sheet;
  const parsed =
    existing === undefined
      ? {
          doc: [{ "?xml": [{ "#text": "" }], ":@": { version: "1.0", encoding: "UTF-8" } }],
          tileset: el("tileset", { version: TMX_VERSION, name: assetId }),
        }
      : parseTsx(existing);
  if (parsed === undefined)
    return { text: "", conflicts: [`${file} is not a Tiled tileset (.tsx)`] };
  if (existing === undefined) parsed.doc.push(parsed.tileset);
  const { doc, tileset } = parsed;
  const conflicts: string[] = [];
  if (existing !== undefined) {
    const held = attrs(recordNode(tileset) ?? {})["value"];
    if (held !== undefined && !held.startsWith(RECORD))
      conflicts.push(
        `${file}: the tileset property ${RECORD_PROPERTY} holds the developer's own value, which the preset's record would replace`,
      );
    const before = readOwned(tileset, assetId);
    if (held !== ownedHash(before))
      for (const key of Object.keys(owned) as (keyof TiledOwned)[])
        if (JSON.stringify(before[key]) !== JSON.stringify(owned[key]))
          conflicts.push(`${file}: its ${key} was changed since Assetgrove wrote it`);
    // A tile of the developer's beyond the new grid would point at no cell (as godot:tile-set
    // refuses a tile outside the sheet); a tile holding only the preset's animation is dropped.
    for (const tile of childrenNamed(tileset, "tile")) {
      const id = int(attrs(tile)["id"]);
      const own = kids(tile).filter((c) => tagOf(c) !== "animation");
      if (id < owned.grid.tilecount) continue;
      if (own.length > 0 || Object.keys(attrs(tile)).some((k) => k !== "id"))
        conflicts.push(
          `${file}: tile ${attrs(tile)["id"]} has the developer's data but is outside the new grid of ${owned.grid.tilecount} tiles`,
        );
    }
  }
  if (conflicts.length > 0) return { text: "", conflicts };

  tileset[":@"] = { ...attrs(tileset), ...strings(owned.grid) };
  // The <image>: the preset sets its source and size, and keeps the developer's other attributes
  // (trans, format) and children.
  let children = kids(tileset);
  const image = childrenNamed(tileset, "image")[0];
  children = children.filter((n) => tagOf(n) !== "image" || n === image);
  if (image === undefined) children.push(el("image", owned.image));
  else image[":@"] = { ...attrs(image), ...strings(owned.image) };
  // Tiles: the animations are the preset's; a tile's other children (properties, objects) stay.
  const animated = new Map(owned.animations);
  const tiles = new Map<number, XmlNode>();
  children = children.filter((n) => {
    if (tagOf(n) !== "tile") return true;
    n["tile"] = kids(n).filter((c) => tagOf(c) !== "animation");
    tiles.set(int(attrs(n)["id"]), n);
    return false;
  });
  for (const [id, frames] of animated) {
    const tile = tiles.get(id) ?? el("tile", { id });
    kids(tile).push(
      el(
        "animation",
        {},
        frames.map(([tileid, duration]) => el("frame", { tileid, duration })),
      ),
    );
    tiles.set(id, tile);
  }
  for (const tile of tiles.values())
    if (kids(tile).length > 0 || Object.keys(attrs(tile)).length > 1) children.push(tile);
  // The Wang set named after the asset is the preset's; the developer's own sets stay.
  let wangsets = children.find((n) => tagOf(n) === "wangsets");
  if (wangsets === undefined && owned.wangset !== null) {
    wangsets = el("wangsets", {});
    children.push(wangsets);
  }
  if (wangsets !== undefined) {
    // The set named after the asset: the preset sets its type, its colours' names and colours, and
    // its wangtiles; the developer's other attributes (tile, class, probability) and children stay.
    const ownSets = kids(wangsets).filter((w) => attrs(w)["name"] === assetId);
    const set = ownSets[0];
    wangsets["wangsets"] = kids(wangsets).filter((w) => attrs(w)["name"] !== assetId || w === set);
    if (owned.wangset === null) {
      wangsets["wangsets"] = kids(wangsets).filter((w) => w !== set);
    } else {
      const w = owned.wangset;
      const node = set ?? el("wangset", { name: assetId, type: w.type, tile: -1 });
      if (set === undefined) kids(wangsets).push(node);
      node[":@"] = { ...attrs(node), name: assetId, type: w.type };
      const colours = childrenNamed(node, "wangcolor");
      const rest = kids(node).filter((c) => tagOf(c) !== "wangcolor" && tagOf(c) !== "wangtile");
      node["wangset"] = [
        ...rest,
        ...w.colors.map(([name, color], i) => {
          const c = colours[i] ?? el("wangcolor", { name, color, tile: -1, probability: 1 });
          c[":@"] = { ...attrs(c), name, color };
          return c;
        }),
        ...w.tiles.map(([tileid, wangid]) => el("wangtile", { tileid, wangid })),
      ];
    }
    if (kids(wangsets).length === 0) children = children.filter((n) => n !== wangsets);
  }
  if (!children.some((n) => tagOf(n) === "properties")) children.push(el("properties", {}));
  tileset["tileset"] = children
    .map((n, i) => [n, i] as const)
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1])
    .map(([n]) => n);
  // The record goes last, over what the file now holds.
  const properties = childrenNamed(tileset, "properties")[0]!;
  const property = recordNode(tileset) ?? el("property", { name: RECORD_PROPERTY });
  if (!kids(properties).includes(property)) kids(properties).push(property);
  property[":@"] = { name: RECORD_PROPERTY, value: ownedHash(readOwned(tileset, assetId)) };
  const builder = new XMLBuilder({
    ...XML_OPTIONS,
    format: true,
    indentBy: " ",
    suppressEmptyNode: true,
  });
  return { text: builder.build(doc) as string, conflicts: [] };
}

/** What a written `.tsx` gets wrong: the part at fault, and the problem the check reports. */
export interface TsxProblem {
  key: "xml" | "tileset" | "image" | "tile" | "animation" | "wangset" | "record" | keyof TiledOwned;
  problem: string;
}

/**
 * Problems of a written `.tsx`: the TMX format's tileset rules (required attributes, the grid
 * agreeing with the image, tile and frame ids inside the tile count, a Wang set's type, colours
 * and `wangid`s), then what the preset owns against what it should hold.
 */
export function tsxProblems(file: string, text: string, sheet: TiledSheet): TsxProblem[] {
  const parsed = parseTsx(text);
  if (parsed === undefined)
    return [{ key: "xml", problem: `${file} is not XML with a <tileset> root` }];
  const { tileset } = parsed;
  const problems: TsxProblem[] = [];
  const add = (key: TsxProblem["key"], problem: string) => problems.push({ key, problem });
  const t = attrs(tileset);
  const got = readOwned(tileset, sheet.assetId);
  const { tilewidth, tileheight, margin, spacing, tilecount, columns } = got.grid;
  if (
    !named(t["name"]) ||
    !(tilewidth > 0) ||
    !(tileheight > 0) ||
    !(tilecount >= 0) ||
    !(columns >= 0) ||
    !(margin >= 0) ||
    !(spacing >= 0)
  )
    add(
      "tileset",
      `${file}: the tileset lacks a name or a whole-number tile size, count or columns`,
    );
  const { source, width, height } = got.image;
  if (!named(source) || !(width > 0) || !(height > 0))
    add("image", `${file}: the <image> lacks a source, width or height`);
  else {
    const across = tiledCount(width, margin, spacing, tilewidth);
    const down = tiledCount(height, margin, spacing, tileheight);
    if (columns !== across || tilecount !== across * down)
      add("tileset", `${file}: columns and tilecount do not follow from the image and tile size`);
  }
  const inRange = (id: number) => Number.isInteger(id) && id >= 0 && id < tilecount;
  const ids = childrenNamed(tileset, "tile").map((n) => int(attrs(n)["id"]));
  if (!ids.every(inRange) || new Set(ids).size !== ids.length)
    add("tile", `${file}: a <tile> id is repeated or outside 0..tilecount-1`);
  for (const [id, frames] of got.animations)
    if (!frames.every(([tileid, duration]) => inRange(tileid) && duration > 0))
      add(
        "animation",
        `${file}: tile ${id}'s animation has a frame outside the tileset or without a duration`,
      );
  for (const set of childrenNamed(tileset, "wangsets").flatMap((w) =>
    childrenNamed(w, "wangset"),
  )) {
    const a = attrs(set);
    const colours = childrenNamed(set, "wangcolor");
    const type = a["type"];
    if (!named(a["name"]) || (type !== "corner" && type !== "edge" && type !== "mixed"))
      add("wangset", `${file}: a Wang set lacks a name or a type corner, edge or mixed`);
    // Tiled saves a new terrain set with no colours, so only the upper bound is a rule.
    if (
      colours.length > 254 ||
      !colours.every((c) => /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(attrs(c)["color"] ?? ""))
    )
      add("wangset", `${file}: Wang set ${a["name"]} needs at most 254 colours, each #rrggbb`);
    for (const w of childrenNamed(set, "wangtile")) {
      const wangid = (attrs(w)["wangid"] ?? "").split(",").map((v) => int(v));
      const placed = wangid.every(
        (c, i) =>
          c === 0 || (type === "corner" ? i % 2 === 1 : type === "edge" ? i % 2 === 0 : true),
      );
      if (
        !inRange(int(attrs(w)["tileid"])) ||
        wangid.length !== 8 ||
        !wangid.every((c) => c >= 0 && c <= colours.length) ||
        !placed
      )
        add(
          "wangset",
          `${file}: Wang set ${a["name"]} has a wangtile outside the tileset, or a wangid not of 8 of its colours on its type's positions`,
        );
    }
  }
  if (attrs(recordNode(tileset) ?? {})["value"] !== ownedHash(got))
    add("record", `${file} does not record what it holds in its ${RECORD_PROPERTY} property`);
  for (const key of Object.keys(sheet.owned) as (keyof TiledOwned)[])
    if (JSON.stringify(got[key]) !== JSON.stringify(sheet.owned[key]))
      add(key, `${file}: its ${key} is not the tile sheet's`);
  return problems;
}

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

async function write(
  ctx: PresetContext,
  _options: unknown,
  read: TargetRead,
): Promise<PresetFile[]> {
  if (!isTileSheet(ctx)) return [];
  const sheet = await tiledSheet(ctx, read);
  const existing = await read(sheet.file);
  const { text, conflicts } = tiledTsx(
    sheet,
    existing === undefined ? undefined : decode(existing),
  );
  if (conflicts.length > 0)
    throw new HandoffCheckError(
      conflicts.map((c) => ({ preset: TILED_PRESET, problem: `conflict: ${c}`, file: sheet.file })),
    );
  return [{ path: sheet.file, content: text }];
}

async function check(
  ctx: PresetContext,
  _options: unknown,
  files: PresetFile[],
  read: TargetRead,
): Promise<string[]> {
  if (files.length === 0) return [];
  const sheet = await tiledSheet(ctx, read);
  const bytes = await read(sheet.file);
  if (bytes === undefined) return [`${sheet.file} is missing`];
  return tsxProblems(sheet.file, decode(bytes), sheet).map((p) => p.problem);
}

export const tiledPreset: AssetPreset<Record<string, never>> = {
  name: TILED_PRESET,
  supports: (kind) => kind.media === "image",
  optionsSchema: z.strictObject({}),
  write,
  check,
  warnings: async (ctx) => {
    const frames = frameLayoutOf(ctx.context["output"]);
    if (frames?.durationsMs || frames?.direction)
      return [
        "Tiled .tsx requires a tile sheet. The sprite strip gets no .tsx, frame durations or playback direction.",
      ];
    return isTileSheet(ctx)
      ? []
      : [
          `${String(record(ctx.context["output"])["path"] ?? "the image")} is not a tile sheet (its output carries no layout), so it gets no .tsx`,
        ];
  },
};
