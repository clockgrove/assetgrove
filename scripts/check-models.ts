import { fromHtml } from "hast-util-from-html";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";
import { z } from "zod";
import { speechModel } from "../src/audio/speech-line.ts";
import { DECISION_MODELS } from "../src/decision-models.ts";
import { OPENROUTER_AUDIO_MODELS } from "../src/gateway/openrouter.ts";
import { CORE_ADAPTERS } from "../src/providers/adapter.ts";
import { OPERATION_ROLES, PRICES_LISTED_ON } from "../src/routes.ts";
import { loadSettings } from "../src/settings.ts";
import { directedModel, stock } from "../src/speech.ts";

import { boardRoutes } from "./boards.ts";

const vercel = "vercel-ai-gateway";
export function inventory(settings = loadSettings()) {
  const models = new Map<string, Set<string>>();
  function add(id: string, adapter?: string, role?: string) {
    const catalogs = models.get(id) ?? new Set<string>();
    models.set(id, catalogs);
    if (
      adapter === vercel ||
      (adapter === "openrouter" &&
        role !== "video" &&
        role !== "speech" &&
        OPENROUTER_AUDIO_MODELS[id]?.endpoint !== "speech")
    )
      catalogs.add(adapter);
  }
  for (const adapter of CORE_ADAPTERS) {
    if (adapter.id === "scripted") continue;
    for (const [op, route] of Object.entries(adapter.defaultRoutes ?? {}))
      add(route.model, adapter.id, OPERATION_ROLES[op]);
    for (const route of Object.values(adapter.modelRoutes ?? {})) add(route.model, adapter.id);
  }
  for (const route of Object.values(boardRoutes)) add(route.model, vercel);
  // A qualified price with no adapter default is a gateway override (e.g. Make).
  for (const id of Object.keys(PRICES_LISTED_ON))
    if (!models.has(id)) add(id, id.includes("/") ? vercel : undefined);
  for (const id of [...Object.keys(DECISION_MODELS), directedModel, speechModel]) add(id, vercel);
  for (const id of Object.keys(OPENROUTER_AUDIO_MODELS)) add(id, "openrouter");
  for (const [gateway, offer] of Object.entries(stock))
    add(offer.model, gateway === "vercel" ? vercel : gateway, "speech");
  for (const [op, route] of [
    ...Object.entries(settings.roles),
    ...Object.entries(settings.routes),
  ]) {
    add(
      route.model,
      settings.providers[route.provider]?.adapter ?? route.provider,
      OPERATION_ROLES[op] ?? op,
    );
  }
  return models;
}

type Notice = { model: string; date: string; replacement: string };
function shutdown(value: string) {
  const date = new Date(value + " UTC");
  if (
    !/^[A-Za-z]{3,9} \d{1,2}, \d{4}$/.test(value) ||
    !Number.isFinite(date.getTime()) ||
    !(["short", "long"] as const).some(
      (month) =>
        date.toLocaleDateString("en-US", {
          month,
          day: "numeric",
          year: "numeric",
          timeZone: "UTC",
        }) === value,
    )
  )
    throw new Error("invalid shutdown date: " + value);
  return date.toISOString().slice(0, 10);
}

export function openAI(page: string) {
  const root = fromMarkdown(page, {
    extensions: [gfmTable()],
    mdastExtensions: [gfmTableFromMarkdown()],
  });
  const notices: Notice[] = [];
  let upcoming = false;
  let parsed = false;
  for (const node of root.children) {
    if (node.type === "heading" && node.depth <= 2)
      upcoming = node.children.some(
        (c) => c.type === "text" && c.value.trim() === "Upcoming deprecations",
      );
    if (node.type !== "table") continue;
    const [header, ...rows] = node.children;
    const columns = header!.children.map((cell) =>
      cell.children
        .map((c) => ("value" in c ? c.value : ""))
        .join("")
        .trim()
        .toLowerCase(),
    );
    const dateIndex = columns.indexOf("shutdown date");
    const modelIndex = columns.indexOf("affected model");
    const replacementIndex = columns.indexOf("recommended replacement");
    if (!upcoming && (dateIndex < 0 || modelIndex < 0)) continue;
    if (Math.min(dateIndex, modelIndex, replacementIndex) < 0 || !rows.length)
      throw new Error("invalid deprecations table");
    for (const row of rows) {
      const cells = row.children;
      const dateCell = cells[dateIndex]?.children[0];
      const value = dateCell?.type === "strong" ? dateCell.children[0] : dateCell;
      const date = shutdown(value?.type === "text" ? value.value : "");
      const ids = cells[modelIndex]?.children
        .filter((c) => c.type === "inlineCode")
        .map((c) => c.value);
      const replacement = cells[replacementIndex]?.children
        .map((c) => ("value" in c ? c.value : ""))
        .join("")
        .trim();
      if (!ids?.length || !replacement) throw new Error("invalid model or replacement");
      for (const id of ids) notices.push({ model: "openai/" + id, date, replacement });
    }
    if (upcoming) parsed = true;
  }
  if (!parsed) throw new Error("missing Upcoming deprecations table");
  return notices;
}

type Tree = { type: string; tagName?: string; value?: string; children?: Tree[] };
function nodes(tree: Tree, tag: string): Tree[] {
  return tree.tagName === tag
    ? [tree]
    : (tree.children?.flatMap((child) => nodes(child, tag)) ?? []);
}
function content(tree: Tree): string {
  return tree.value ?? tree.children?.map(content).join("") ?? "";
}

// A name, a linked name ("[lyria-4](/docs/models/lyria-4)"), or a name with its API version ("x (v1beta)").
const googleName = /^(?:([\w.-]+)|\[([\w.-]+)\]\([^()\s]+\))(?: \(v\w+\))?$/;

export function google(page: string) {
  const notices: Notice[] = [];
  const tables = nodes(fromHtml(page, { fragment: true }), "table");
  if (!tables.length) throw new Error("missing Google tables");
  for (const table of tables) {
    // Google lists retired features and fields in a table of their own. It names no model.
    if (content(nodes(table, "th")[0] ?? table).trim() === "Feature or field") continue;
    let count = 0;
    for (const row of nodes(table, "tr")) {
      const cells =
        row.children
          ?.filter((c) => c.tagName === "td" || c.tagName === "th")
          .map((c) => content(c).trim().replaceAll("`", "")) ?? [];
      const [name = "", , value, replacement] = cells;
      if (value?.toLowerCase() === "shutdown date") continue;
      const match = googleName.exec(name);
      const model = match?.[1] ?? match?.[2];
      if (cells.length !== 4 || !model || !value) throw new Error("invalid Google row");
      count++;
      // "N/A" is a model Google keeps answering through its successor.
      if (value === "No shutdown date announced" || value === "N/A") continue;
      if (!replacement) throw new Error("missing replacement for " + model);
      notices.push({ model: "google/" + model, date: shutdown(value), replacement });
    }
    if (!count) throw new Error("empty Google table");
  }
  return notices;
}

const catalog = z.object({ data: z.array(z.object({ id: z.string().trim().min(1) })).nonempty() });
export async function checkModels(
  models: ReturnType<typeof inventory>,
  today = new Date(),
  read = fetch,
) {
  const errors: string[] = [];
  const cutoff = new Date(today);
  cutoff.setUTCDate(cutoff.getUTCDate() + 180);
  const end = cutoff.toISOString().slice(0, 10);
  async function check(url: string, parse: (page: string) => void) {
    try {
      const response = await read(url, { signal: AbortSignal.timeout(30000) });
      if (!response.ok) throw new Error("HTTP " + response.status);
      parse(await response.text());
    } catch (error) {
      errors.push(`Cannot read or parse ${url}: ${error}`);
    }
  }
  function notices(list: Notice[]) {
    for (const { model, date, replacement } of list) {
      if (date <= end && (models.has(model) || models.has(model.split("/")[1]!)))
        errors.push(`${model} shuts down ${date}. Replacement: ${replacement}`);
    }
  }
  await check("https://developers.openai.com/api/docs/deprecations.md", (page) =>
    notices(openAI(page)),
  );
  await check("https://ai.google.dev/gemini-api/docs/deprecations.md.txt", (page) =>
    notices(google(page)),
  );
  for (const [adapter, url] of [
    [vercel, "https://ai-gateway.vercel.sh/v1/models"],
    // Without the parameter the list leaves out decision and image models.
    ["openrouter", "https://openrouter.ai/api/v1/models?output_modalities=all"],
  ] as const) {
    await check(url, (page) => {
      const ids = new Set(catalog.parse(JSON.parse(page)).data.map((item) => item.id));
      for (const [id, gateways] of models)
        if (gateways.has(adapter) && !ids.has(id)) errors.push(`${adapter} no longer lists ${id}`);
    });
  }
  return errors;
}

if (import.meta.main) {
  const models = inventory();
  for (const id of [...models.keys()].sort()) console.log(id);
  const errors = await checkModels(models);
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
}
