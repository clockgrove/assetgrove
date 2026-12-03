/**
 * The library's credits report (issue #701): `credits.report.json` and `credits.report.md` at the library root,
 * one entry per asset with its origin, its provider or supplier, its licence and terms and the
 * attribution it requires, and every required credit line once. Like `index.md` it is a projection
 * of the records: each library write rewrites it, `library rebuild` rebuilds it and `library check`
 * names the assets a committed report differs on. It is built from each card and the provenance
 * record the card names, never from the developer settings, and a restricted asset is listed with
 * its storage level only: no media path, checksum or store.
 */
import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { libraryOriginSchema, TERMS } from "../origin.ts";
import type { TermsAnswer } from "../origin.ts";
import { readStorageField } from "../storage.ts";
import type { StorageLevel } from "../storage.ts";
import { parseCard, SUGGESTION_BY } from "./card.ts";
import { isSummaryEntry } from "./summary.ts";
import { escapeText } from "./folder.ts";
import { libraryPath } from "./paths.ts";
import type { FoundCard, LibraryConfig } from "./write.ts";

export const CREDITS_JSON = "credits.report.json";
export const CREDITS_MD = "credits.report.md";
export const CREDITS_FORMAT = "assetgrove-credits/3";
/** The formats earlier Assetgrove wrote (/1 in v0.3.1): a committed one is rewritten, not reported (`library check`). */
export const OLDER_CREDITS_FORMATS = ["assetgrove-credits/1", "assetgrove-credits/2"];

/** What a provider grants for the output of one or more of an asset's calls. */
export interface CreditsGrant {
  license: string;
  plan: string;
  commercial: boolean;
  relabel: boolean;
}

/** A third-party supplier's licence and the terms a person recorded from its wording. */
export interface CreditsSupplierTerms {
  license: string | null;
  commercial: TermsAnswer;
  modification: TermsAnswer;
  redistribution: TermsAnswer;
  reference: TermsAnswer;
}

/** Who or what made an asset: the provider and models of a generated one, else the person or supplier. */
export type CreditsCreator =
  | { type: "model"; provider: string | null; models: string[] }
  | { type: "person"; name: string | null };

/** The Assetgrove version and route that wrote the asset, each null when not recorded. */
export interface CreditsTool {
  assetgrove: string | null;
  route: string | null;
}

/** One confirmation or approval of the current version, as the card's `verified` entry records it. */
export interface CreditsReviewer {
  /** `human:developer`, `process:headless:<operator>` or `process:delegated:<person>`. */
  by: string;
  method: string | null;
  /** True when an agent confirmed under the person's delegation. */
  delegated: boolean;
}

export interface CreditsReview {
  status: "approved" | "rejected" | "changes-requested" | "pending" | null;
  reviewers: CreditsReviewer[];
}

export interface CreditsAsset {
  /** The card's id. */
  asset: string;
  /** The card, relative to the library root with `/`. */
  card: string;
  origin: "generated" | "human-made" | "third-party" | "unknown";
  /** The IPTC code the card declares as the digital source type (`algorithmicMedia`); null when none or "undeclared". */
  sourceType: string | null;
  /** The provider of a generated asset's route, else the origin's source; null when none is recorded. */
  provider: string | null;
  /** The models a generated asset's provenance records. */
  models: string[];
  /** The licence the card declares the asset under in the target. */
  license: string;
  /** Each distinct provider grant of its calls. */
  grants: CreditsGrant[];
  /** A third-party origin's licence and terms. */
  supplierTerms: CreditsSupplierTerms | null;
  /** The credit lines it requires, each once; empty when none is required. */
  attribution: string[];
  storage: StorageLevel;
  /** Who or what made it; null when its origin is unknown. */
  creator: CreditsCreator | null;
  tool: CreditsTool;
  review: CreditsReview;
  /** The sha256 of the adopted version (the card's `lock`); null for a restricted asset or when none is recorded. */
  sha256: string | null;
  animationFamily: string | null;
}

export interface CreditsLicenseCount {
  /** The licence a card declares; `""` when it declares none. */
  license: string;
  assets: number;
}

export interface CreditsReport {
  format: typeof CREDITS_FORMAT;
  game: string;
  /** Every credit line any asset requires, sorted, each once. */
  credits: string[];
  /** The number of assets under each licence, sorted by licence. */
  licenses: CreditsLicenseCount[];
  assets: CreditsAsset[];
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const distinct = (values: string[]) => [...new Set(values)];
const text = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

/** The provenance record in a parsed JSON file: the object itself, or one a manifest embeds. */
function findRecord(value: unknown, depth = 0): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || depth > 4) return undefined;
  const o = value as Record<string, unknown>;
  if (typeof o["route"] === "string" && typeof o["license"] === "string") return o;
  for (const child of Object.values(o)) {
    const found = findRecord(child, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** The provenance record the card names (`sources` id `provenance`), when it is readable. */
function namedProvenance(
  root: string,
  dir: string,
  cardPath: string,
  data: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const sources = Array.isArray(data["sources"]) ? (data["sources"] as unknown[]) : [];
  const named = sources.find(
    (s): s is { resource: string } =>
      (s as { id?: unknown })?.id === "provenance" &&
      typeof (s as { resource?: unknown }).resource === "string",
  );
  if (named === undefined) return undefined;
  try {
    const path = libraryPath(root, dir, named.resource, cardPath);
    return findRecord(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return undefined;
  }
}

/**
 * One asset's entry, from its card's front matter (`data`) and the provenance the card names. A
 * provenance that cannot be read (a manifest outside the library root) leaves only what the card
 * says: its origin, licence, storage and the provider of its `generated` route.
 */
export function creditsAsset(
  root: string,
  dir: string,
  id: string,
  data: Record<string, unknown>,
): CreditsAsset {
  const cardPath = join(dir, `${id}.md`);
  const provenance = namedProvenance(root, dir, cardPath, data);
  const parsed = libraryOriginSchema.safeParse(data["origin"]);
  const origin = parsed.success ? parsed.data : undefined;
  // The card's classification wins: an embedded AI source type outranks a human-made or
  // third-party declaration (docs/sheet-import.md). The declaration still gives the supplier's
  // source and terms when the card is not AI-made.
  const generated = origin?.kind === "ai-generated";
  const declared = origin?.declaredKind ?? origin?.kind;
  const kind = generated ? "ai-generated" : declared;
  const by = /^assetgrove\/(\S+) via (.*)$/.exec(
    String((data["generated"] as { by?: unknown } | undefined)?.by ?? ""),
  );
  const route = text(provenance?.["route"]) ?? text(by?.[2]);
  const calls = Array.isArray(provenance?.["calls"]) ? (provenance["calls"] as unknown[]) : [];
  const callGrants = calls
    .map((c) => (c as { outputGrant?: unknown } | null)?.outputGrant)
    .filter((g): g is Record<string, unknown> => g !== null && typeof g === "object");
  const grants = new Map<string, CreditsGrant>();
  for (const g of callGrants) {
    if (typeof g["license"] !== "string" || typeof g["plan"] !== "string") continue;
    const grant: CreditsGrant = {
      license: g["license"],
      plan: g["plan"],
      commercial: g["commercial"] === true,
      relabel: g["relabel"] === true,
    };
    grants.set(JSON.stringify(grant), grant);
  }
  const models = Array.isArray(provenance?.["models"])
    ? (provenance["models"] as unknown[]).filter((m): m is string => typeof m === "string")
    : [];
  const unknown = !generated && kind !== "human-made" && kind !== "third-party";
  const provider = (generated || unknown ? route?.split(":")[0] : text(origin?.source)) ?? null;
  const storage = readStorageField(data["storage"])?.level ?? "public";
  const lock = data["lock"] as { sha256?: unknown } | undefined;
  const state = data["state"];
  return {
    asset: id,
    card: relative(root, cardPath).split(sep).join("/"),
    origin: generated
      ? "generated"
      : kind === "human-made" || kind === "third-party"
        ? kind
        : "unknown",
    sourceType: sourceTypeCode(origin?.digitalSourceType),
    provider,
    models: generated ? distinct(models).sort(compare) : [],
    license: String(data["license"] ?? ""),
    grants: [...grants.values()].sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b))),
    supplierTerms:
      declared === "third-party"
        ? {
            license: text(origin?.license) ?? null,
            ...(Object.fromEntries(
              TERMS.map((p) => [p, origin?.terms?.[p] ?? "not-stated"]),
            ) as Omit<CreditsSupplierTerms, "license">),
          }
        : null,
    attribution: distinct(
      [...callGrants.map((g) => text(g["attribution"])), text(origin?.attribution)].filter(
        (a): a is string => a !== undefined,
      ),
    ).sort(compare),
    storage,
    creator: generated
      ? { type: "model", provider, models: distinct(models).sort(compare) }
      : unknown
        ? null
        : { type: "person", name: text(origin?.source) ?? null },
    tool: { assetgrove: text(by?.[1]) ?? null, route: route ?? null },
    review: {
      status:
        state === "approved" ||
        state === "rejected" ||
        state === "changes-requested" ||
        state === "pending"
          ? state
          : null,
      reviewers: reviewersOf(data["verified"]),
    },
    sha256: storage === "public" ? (text(lock?.sha256) ?? null) : null,
    animationFamily: text(data["animationFamily"]) ?? null,
  };
}

function sourceTypeCode(value: string | undefined): string | null {
  const code = value?.split("/").at(-1);
  return code === undefined || code === "" || code === "undeclared" ? null : code;
}

/**
 * The people and processes that confirmed or approved the current version, from the card's
 * `verified` entries: Assetgrove's own QA, a model-written summary's entry and an accepted
 * metadata suggestion's entry are not reviews.
 */
function reviewersOf(verified: unknown): CreditsReviewer[] {
  const reviewers = new Map<string, CreditsReviewer>();
  for (const entry of Array.isArray(verified) ? verified : []) {
    const by = text((entry as { by?: unknown } | null)?.by);
    if (
      by === undefined ||
      by === "process:assetgrove-qa" ||
      by.startsWith(SUGGESTION_BY) ||
      isSummaryEntry(entry)
    )
      continue;
    const reviewer: CreditsReviewer = {
      by,
      method: text((entry as { method?: unknown }).method) ?? null,
      delegated: by.startsWith("process:delegated:"),
    };
    reviewers.set(JSON.stringify(reviewer), reviewer);
  }
  return [...reviewers.values()];
}

/** The report of these entries: sorted by card, with every credit line once. */
export function creditsReport(game: string, assets: CreditsAsset[]): CreditsReport {
  const sorted = [...assets].sort((a, b) => compare(a.card, b.card));
  return {
    format: CREDITS_FORMAT,
    game,
    credits: distinct(sorted.flatMap((a) => a.attribution)).sort(compare),
    licenses: licenseCounts(sorted),
    assets: sorted,
  };
}

function licenseCounts(assets: CreditsAsset[]): CreditsLicenseCount[] {
  const counts = new Map<string, number>();
  for (const a of assets) counts.set(a.license, (counts.get(a.license) ?? 0) + 1);
  return [...counts]
    .sort(([a], [b]) => compare(a, b))
    .map(([license, n]) => ({ license, assets: n }));
}

export function renderCreditsJson(report: CreditsReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

const cell = (value: string) => (value === "" ? "-" : escapeText(value));

function termsText(asset: CreditsAsset): string {
  const parts: string[] = asset.grants.map(
    (g) =>
      `${g.license} (${g.plan} plan): commercial ${g.commercial ? "yes" : "no"}, relabel ${g.relabel ? "yes" : "no"}`,
  );
  const s = asset.supplierTerms;
  if (s !== null) {
    parts.push(
      `${s.license ?? "supplier licence not recorded"}: ${TERMS.map((p) => `${p} ${s[p]}`).join(", ")}`,
    );
  }
  return parts.join("; ");
}

function creatorText(asset: CreditsAsset): string {
  const c = asset.creator;
  if (c === null) return "";
  if (c.type === "person") return `person: ${c.name ?? "not recorded"}`;
  return `model: ${[c.provider ?? "provider not recorded", ...c.models].join(", ")}`;
}

function toolText(asset: CreditsAsset): string {
  const { assetgrove, route } = asset.tool;
  if (assetgrove === null && route === null) return "";
  return `Assetgrove ${assetgrove ?? "version not recorded"} via ${route ?? "route not recorded"}`;
}

const DELEGATED = "process:delegated:";

function reviewText(asset: CreditsAsset): string {
  const { status, reviewers } = asset.review;
  const by = reviewers.map((r) =>
    r.delegated
      ? `confirmation delegated by ${r.by.slice(DELEGATED.length)}`
      : r.method === null
        ? r.by
        : `${r.by} (${r.method})`,
  );
  return [status ?? "", ...by].filter((v) => v !== "").join("; ");
}

/** The report as Markdown: the credit lines, the assets per licence, then one table row per asset. Card text is escaped. */
export function renderCreditsMarkdown(report: CreditsReport): string {
  const lines = [
    `# Credits and licences: ${escapeText(report.game)}`,
    "",
    `Written by Assetgrove from the library's records (${CREDITS_JSON} holds the same report).`,
    "",
    "## Credits",
    "",
    ...(report.credits.length > 0
      ? report.credits.map((line) => `- ${escapeText(line)}`)
      : ["No asset requires a credit."]),
    "",
    "## Licences",
    "",
    ...(report.licenses.length > 0
      ? report.licenses.map(
          (l) => `- ${cell(l.license)}: ${l.assets} ${l.assets === 1 ? "asset" : "assets"}`,
        )
      : ["No assets."]),
    "",
    "## Assets",
    "",
    "| Asset | Origin | Source type | Provider or supplier | Licence | Terms | Attribution | Storage | Creator | Tool | Review | Family | SHA-256 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...report.assets.map((a) =>
      [
        "",
        cell(a.card.slice(0, -".md".length)),
        a.origin,
        cell(a.sourceType ?? ""),
        cell([a.provider ?? "", ...a.models].filter((v) => v !== "").join(", ")),
        cell(a.license),
        cell(termsText(a)),
        cell(a.attribution.join("; ")),
        a.storage,
        cell(creatorText(a)),
        cell(toolText(a)),
        cell(reviewText(a)),
        cell(a.animationFamily ?? ""),
        cell(a.sha256 ?? ""),
        "",
      ]
        .join(" | ")
        .trim(),
    ),
    "",
  ];
  return lines.join("\n");
}

/** The current report of the library's cards, read from disk. Cards that do not parse are left out. */
export function currentCredits(config: LibraryConfig, cards: FoundCard[]): CreditsReport {
  const assets: CreditsAsset[] = [];
  for (const found of cards) {
    const path = join(found.dir, `${found.id}.md`);
    try {
      const card = parseCard(readFileSync(path, "utf8"), path);
      assets.push(creditsAsset(config.root, found.dir, found.id, card.data));
    } catch {
      // A card that does not parse is reported by `library check`; it has no entry until fixed.
    }
  }
  return creditsReport(config.game, assets);
}

/** Text compared without regard to line endings, as a Windows checkout may write CRLF. */
export const sameText = (a: string, b: string) =>
  a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n");

/**
 * The asset ids whose entries differ between a committed `credits.report.json` and the current report:
 * added, removed or changed. Throws when the committed text is not a report.
 */
export function staleCreditsAssets(committed: string, current: CreditsReport): string[] {
  const parsed = JSON.parse(committed) as Partial<CreditsReport>;
  if (parsed?.format !== CREDITS_FORMAT || !Array.isArray(parsed.assets)) {
    throw new Error(`not an ${CREDITS_FORMAT} report`);
  }
  const before = new Map(
    parsed.assets.map((a) => [String((a as Partial<CreditsAsset>)?.card), a] as const),
  );
  const now = new Map(current.assets.map((a) => [a.card, a] as const));
  const ids = new Set<string>();
  for (const [card, asset] of now) {
    if (!isDeepStrictEqual(before.get(card), asset)) ids.add(asset.asset);
  }
  for (const [card, asset] of before) {
    if (!now.has(card)) ids.add(String((asset as Partial<CreditsAsset>)?.asset ?? card));
  }
  return [...ids].sort(compare);
}

/**
 * Whether a committed report is one an earlier Assetgrove wrote: an `assetgrove-credits/1` or `/2` JSON, or a
 * Markdown whose Assets table has an earlier version's columns. `library check` lists it to be rewritten.
 */
export function olderCreditsReport(committed: string, json: boolean): boolean {
  if (!json)
    return committed
      .replace(/\r\n/g, "\n")
      .split("\n")
      .some((l) => l.startsWith(OLDER_HEADER));
  try {
    const { format } = JSON.parse(committed) as { format?: string };
    return OLDER_CREDITS_FORMATS.includes(format as string);
  } catch {
    return false;
  }
}

/** What the Assets headers of /1 and /2 start with: both have Provider right after Origin; /3 has Source type there. */
const OLDER_HEADER = "| Asset | Origin | Provider or supplier |";

/**
 * Whether a committed report differs from the current one only in its counts per licence, which
 * two branches that each add an asset leave one short: the entries are compared field by field.
 */
export function onlyLicenseCountsDiffer(
  committed: string,
  current: CreditsReport,
  json: boolean,
): boolean {
  if (json) {
    try {
      const parsed = JSON.parse(committed) as Record<string, unknown>;
      return isDeepStrictEqual({ ...parsed, licenses: current.licenses }, current);
    } catch {
      return false;
    }
  }
  const withoutCounts = (markdown: string) => {
    const lines = markdown.replace(/\r\n/g, "\n").split("\n");
    const start = lines.indexOf("## Licences");
    const end = lines.indexOf("## Assets");
    return start < 0 || end < start ? lines : [...lines.slice(0, start), ...lines.slice(end)];
  };
  return isDeepStrictEqual(withoutCounts(committed), withoutCounts(renderCreditsMarkdown(current)));
}

/** The asset ids of the table rows that differ between a committed `credits.report.md` and the current one. */
export function staleCreditsRows(committed: string, current: string): string[] {
  const rows = (markdown: string) =>
    new Set(
      markdown
        .replace(/\r\n/g, "\n")
        .split("\n")
        .filter((l) => l.startsWith("| ") && !l.startsWith("| Asset |") && !l.startsWith("| ---")),
    );
  const a = rows(committed);
  const b = rows(current);
  const id = (row: string) => row.slice(2).split(" | ")[0]!.split("/").at(-1)!;
  return distinct([
    ...[...a].filter((r) => !b.has(r)).map(id),
    ...[...b].filter((r) => !a.has(r)).map(id),
  ]).sort(compare);
}
