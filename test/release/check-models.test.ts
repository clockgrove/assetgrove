import assert from "node:assert/strict";
import { test } from "node:test";
import { checkModels, google, inventory, openAI } from "../../scripts/check-models.ts";
import { loadSettings } from "../../src/settings.ts";

// Provider excerpts recorded on 2026-12-27 in #1482.
const openPage =
  '## Upcoming deprecations\n\n| Shutdown date    | Affected model | Status | Recommended replacement | Notice date  |\n| ---------------- | -------------- | ------ | ----------------------- | ------------ |\n| **Jan 6, 2027**  | <a id="2026-10-01-text-to-speech-models"></a>`tts-1` | Deprecated | `gpt-realtime-2.1-mini` | Oct 1, 2026  |\n| **Jan 6, 2027**  | `gpt-4o-mini-tts`, `gpt-4o-mini-tts-2025-03-20`, `gpt-4o-mini-tts-2025-12-15` | Deprecated | `gpt-realtime-2.1-mini` | Oct 1, 2026  |\n| **Jan 14, 2027** | `gpt-4.1-mini`, `gpt-4.1-mini-2025-04-14` | Deprecated | `gpt-6-luna` | Oct 14, 2026 |\n| **Feb 10, 2027** | <a id="2026-11-10-gpt-image-2"></a>`gpt-image-2`, `gpt-image-2-2026-04-21` | Deprecated | `gpt-image-2.6-sunburst` or `gpt-image-2.6-flare` | Nov 10, 2026 |\n';
const googlePage =
  "### Preview models {#gemini-3-preview-models}\n\n<table>\n<tbody>\n<tr>\n<th>\n\n`gemini-3.1-flash-tts-preview`\n\n</th>\n<th>\n\nFebruary 26, 2026\n\n</th>\n<th>\n\nJanuary 30, 2027\n\n</th>\n<th>\n\n`gemini-3.8-flash-tts` or `gemini-3.8-flash-lite-tts`\n\n</th>\n</tr>\n<tr>\n<td>\n\n`gemini-3-flash-preview`\n\n</td>\n<td>\n\nDecember 17, 2025\n\n</td>\n<td>\n\nNo shutdown date announced\n\n</td>\n<td>\n\n`gemini-3.6-flash`\n\n</td>\n</tr>\n</tbody>\n</table>\n";

test("provider tables retain exact aliases, dates and replacement choices with CRLF", () => {
  const notices = openAI(openPage.replaceAll("\n", "\r\n"));
  assert.equal(notices.length, 8);
  assert.deepEqual(notices.at(-1), {
    model: "openai/gpt-image-2-2026-04-21",
    date: "2027-02-10",
    replacement: "gpt-image-2.6-sunburst or gpt-image-2.6-flare",
  });
  assert.deepEqual(google(googlePage.replaceAll("\n", "\r\n")), [
    {
      model: "google/gemini-3.1-flash-tts-preview",
      date: "2027-01-30",
      replacement: "gemini-3.8-flash-tts or gemini-3.8-flash-lite-tts",
    },
  ]);
});

test("model check covers routes, settings aliases, prices and gateway endpoint exceptions", async () => {
  const settings = loadSettings();
  settings.providers.studio = { adapter: "openrouter" };
  settings.roles.vision = { provider: "studio", model: "vendor/vision" };
  settings.routes.video = { provider: "studio", model: "vendor/video" };
  const models = inventory(settings);
  assert.ok(models.get("openai/gpt-6-luna")?.has("vercel-ai-gateway"));
  assert.ok(models.has("perplexity/pplx-decider-flash-v1.3"));
  assert.ok(models.has("perplexity/pplx-decider-v1.2"));
  assert.ok(!models.has("perplexity/pplx-decider-flash-v1.2"));
  assert.ok(!models.has("bfl/flux-kontext-pro"));
  assert.deepEqual([...models.get("deepgram/aura-2")!], ["vercel-ai-gateway"]);
  assert.deepEqual([...models.get("vendor/video")!], []);
  assert.deepEqual([...models.get("vendor/vision")!], ["openrouter"]);
  assert.deepEqual([...models.get("bytedance-seed/seed-audio-1-0")!], []);
  const selected = new Map(
    [...models].filter(([id]) => id.startsWith("vendor/") || id === "deepgram/aura-2"),
  );
  const errors = await checkModels(selected, new Date("2026-12-27"), readPages);
  assert.equal(errors.length, 2);
  assert.ok(errors.some((e) => e.includes("deepgram/aura-2") && e.includes("vercel-ai-gateway")));
  assert.ok(errors.some((e) => e.includes("vendor/vision") && e.includes("openrouter")));
});

async function readPages(url: Parameters<typeof fetch>[0]) {
  switch (String(url)) {
    case "https://developers.openai.com/api/docs/deprecations.md":
      return new Response(openPage);
    case "https://ai.google.dev/gemini-api/docs/deprecations.md.txt":
      return new Response(googlePage);
    case "https://ai-gateway.vercel.sh/v1/models":
    case "https://openrouter.ai/api/v1/models?output_modalities=all":
      return Response.json({ data: [{ id: "other" }] });
    default:
      throw new Error("unexpected URL");
  }
}

test("shutdown check includes day 180 and overdue direct IDs", async () => {
  const models = new Map([["tts-1", new Set<string>()]]);
  for (const days of [-1, 179, 180, 181]) {
    const errors = await checkModels(
      models,
      new Date(Date.parse("2027-01-06") - days * 86400000),
      readPages,
    );
    assert.equal(errors.length, days <= 180 ? 1 : 0);
    if (days <= 180)
      for (const field of ["openai/tts-1", "2027-01-06", "gpt-realtime-2.1-mini"])
        assert.ok(errors[0]!.includes(field));
  }
});

test("Google rows may link the model, name its API version or give no date", () => {
  const cell = "`gemini-3.1-flash-tts-preview`";
  assert.ok(googlePage.includes(cell));
  for (const name of [
    "[gemini-3.1-flash-tts-preview](/docs/models/gemini-3.1-flash-tts-preview)",
    "gemini-3.1-flash-tts-preview (v1beta)",
  ])
    assert.equal(
      google(googlePage.replace(cell, name))[0]?.model,
      "google/gemini-3.1-flash-tts-preview",
    );
  assert.deepEqual(google(googlePage.replace("January 30, 2027", "N/A")), []);
  assert.throws(() => google(googlePage.replace(cell, "two models")));
  const fields =
    "<table><tr><th>Feature or field</th><th>Deprecation date</th><th>Removal date</th><th>Recommended replacement</th></tr><tr><td>`a_field`</td><td>May 1, 2026</td><td>June 1, 2027</td><td>`b_field`</td></tr></table>";
  assert.equal(google(googlePage + fields).length, 1);
});

test("unreadable pages and malformed rows fail closed", async () => {
  assert.throws(() => google(googlePage.replace("January 30", "January 32")));
  assert.throws(() => openAI(openPage.replace("Jan 14", "bad")));
  for (const response of [
    () => new Response("changed"),
    () => new Response(null, { status: 503 }),
  ]) {
    const errors = await checkModels(new Map(), new Date(), async () => response());
    assert.equal(errors.length, 4);
    assert.equal(new Set(errors.map((error) => error.match(/https:\/\/([^/]+)/)?.[1])).size, 4);
  }
});
