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
import { parseCard } from "./card.ts";
import { escapeText } from "./folder.ts";
import { libraryPath } from "./paths.ts";
import type { FoundCard, LibraryConfig } from "./write.ts";

export const CREDITS_JSON = "credits.report.json";
export const CREDITS_MD = "credits.report.md";
export const CREDITS_FORMAT = "assetgrove-credits/1";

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

export interface CreditsAsset {
  /** The card's id. */
  asset: string;
  /** The card, relative to the library root with `/`. */
  card: string;
  origin: "generated" | "human-made" | "third-party" | "unknown";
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
}

export interface CreditsReport {
  format: typeof CREDITS_FORMAT;
  game: string;
  /** Every credit line any asset requires, sorted, each once. */
  credits: string[];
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
  const route =
    text(provenance?.["route"]) ??
    /^assetgrove\/\S+ via (.*)$/.exec(
      String((data["generated"] as { by?: unknown } | undefined)?.by ?? ""),
    )?.[1];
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
  return {
    asset: id,
    card: relative(root, cardPath).split(sep).join("/"),
    origin: generated
      ? "generated"
      : kind === "human-made" || kind === "third-party"
        ? kind
        : "unknown",
    provider:
      (generated || kind === "unknown" || kind === undefined
        ? route?.split(":")[0]
        : text(origin?.source)) ?? null,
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
    storage: readStorageField(data["storage"])?.level ?? "public",
  };
}

/** The report of these entries: sorted by card, with every credit line once. */
export function creditsReport(game: string, assets: CreditsAsset[]): CreditsReport {
  const sorted = [...assets].sort((a, b) => compare(a.card, b.card));
  return {
    format: CREDITS_FORMAT,
    game,
    credits: distinct(sorted.flatMap((a) => a.attribution)).sort(compare),
    assets: sorted,
  };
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

/** The report as Markdown: the credit lines, then one table row per asset. Card text is escaped. */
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
    "## Assets",
    "",
    "| Asset | Origin | Provider or supplier | Licence | Terms | Attribution | Storage |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...report.assets.map((a) =>
      [
        "",
        cell(a.card.slice(0, -".md".length)),
        a.origin,
        cell([a.provider ?? "", ...a.models].filter((v) => v !== "").join(", ")),
        cell(a.license),
        cell(termsText(a)),
        cell(a.attribution.join("; ")),
        a.storage,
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
