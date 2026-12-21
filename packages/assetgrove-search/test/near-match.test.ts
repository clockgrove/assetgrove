import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { after, before, describe, it, mock } from "node:test";
import type { NearMatchQuery, SearchContext } from "@clockgrove/assetgrove/extension";
import { searchSlot } from "../src/extension.ts";
import { cleanup, tempDir } from "./helpers/fixture.ts";
import { pathToFileURL } from "node:url";
import { makeProject, type Project, routeContext, routePort } from "./helpers/project.ts";

const near = (q: NearMatchQuery, ctx: SearchContext) => searchSlot.nearMatch!(q, ctx);

const addr = (name: string) => `asset://g/pick/${name}`;

async function put(
  p: Project,
  name: string,
  caption: string,
  card: Record<string, unknown>,
): Promise<void> {
  const abs = join(p.root, `pick/${name}.png`);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, caption);
  await writeFile(abs.replace(/\.png$/, ".card.json"), JSON.stringify(card));
}

describe("near matches by rank", () => {
  let p: Project;
  before(async () => {
    p = await makeProject();
    await put(p, "garden-lantern", "red lantern glowing beside a wooden door", {
      kind: "sprite",
      subject: "garden lantern",
      title: "Garden lantern",
      text: "A red lantern glowing beside a door.",
    });
    await put(p, "oak", "green oak tree", {
      kind: "sprite",
      subject: "oak",
      title: "Oak",
      text: "A green oak tree.",
    });
    for (const [name, words] of [
      ["boulder", "grey mossy boulder"],
      ["well", "stone water well"],
      ["fence", "white picket fence"],
    ]) {
      await put(p, name as string, words as string, {
        kind: "sprite",
        subject: name,
        title: name,
        text: `A ${words}.`,
      });
    }
    await put(p, "lantern-tile", "red lantern glowing beside a wooden door", {
      kind: "tile",
      subject: "porch lantern",
      title: "Lantern tile",
      text: "A red lantern glowing beside a door.",
    });
  });
  after(() => cleanup(p.root, p.stateDir));

  const query = (over: Record<string, unknown> = {}) => ({
    kind: "sprite",
    subject: "porch lantern",
    references: [] as Uint8Array[],
    limit: 3,
    ...over,
  });
  const lanterns = new Set([addr("lantern"), addr("garden-lantern")]);
  const addresses = (r: { hits: { address: string }[] }) => r.hits.map((h) => h.address);

  it("lists a pick of another subject that ranks close", async () => {
    const r = await near(query(), p.context());
    // Six sprite picks against a limit of three: the garden lantern is listed by its rank.
    assert.equal(r.hits.length, 3);
    assert.ok(addresses(r).slice(0, 2).includes(addr("garden-lantern")));
    assert.deepEqual(
      r.hits.map((h) => h.rank),
      r.hits.map((_, i) => i + 1),
    );
  });

  it("says which signals ranked each hit", async () => {
    const w = await near(query(), p.context());
    for (const h of w.hits) assert.deepEqual(h.why, { words: true, references: [] });
    // Each signal marks only the assets at the top of its own ranking: the words rank a lantern,
    // the references (the oak twice: GroveIndex weighs the words as several signals) rank the oak.
    const oak = Buffer.from("green oak tree");
    const r = await near(
      query({ subject: "glowing lantern", references: [oak, oak], limit: 3 }),
      p.context(),
    );
    const why = new Map(r.hits.map((h) => [h.address, h.why]));
    assert.deepEqual(why.get(addr("oak")), { words: false, references: [0, 1] });
    assert.deepEqual(why.get(addr("lantern")), { words: true, references: [] });
  });

  it("never lists another kind", async () => {
    const r = await near(query({ limit: 10 }), p.context());
    assert.ok(!addresses(r).includes(addr("lantern-tile")));
    assert.ok(!addresses(r).includes(addr("bridge")));
  });

  it("is a method of the slot", () => {
    assert.equal(typeof searchSlot.nearMatch, "function");
  });

  it("uses the brief as words", async () => {
    const r = await near(query({ subject: "thing", brief: "green oak tree" }), p.context());
    assert.equal(r.hits[0]?.address, addr("oak"));
  });

  it("ranks the pick a reference image matches above one that only shares the words", async () => {
    const words = query({ subject: "glowing lantern", brief: "tree" });
    const pos = (r: { hits: { address: string }[] }) => addresses(r).indexOf(addr("oak"));
    const without = await near({ ...words, limit: 10 }, p.context());
    assert.ok(pos(without) > 0, "without the reference a lantern ranks above the oak");
    const r = await near({ ...words, references: [Buffer.from("green oak tree")] }, p.context());
    assert.equal(r.hits[0]?.address, addr("oak"));
  });

  describe("with a paid embedder", () => {
    const calls = { n: 0 };
    let state: string;
    const paid = () => routeContext(p, routePort("model-a", calls), state);
    before(async () => {
      state = await tempDir("paid-state");
      // An index built beforehand, as `search index` builds it in a confirmed paid run.
      await searchSlot.index({}, paid());
      calls.n = 0;
    });
    after(() => cleanup(state));

    it("embeds nothing on a fresh project: no refresh, reported not fresh", async () => {
      const fresh = await makeProject();
      await put(fresh, "garden-lantern", "red lantern glowing beside a wooden door", {
        kind: "sprite",
        subject: "garden lantern",
        title: "Garden lantern",
        text: "A red lantern glowing beside a door.",
      });
      try {
        const r = await near(
          query({ references: [Buffer.from("green oak tree")] }),
          routeContext(fresh, routePort("model-a", calls)),
        );
        assert.equal(calls.n, 0);
        assert.equal(r.fresh, false);
      } finally {
        await cleanup(fresh.root, fresh.stateDir);
      }
    });

    it("embeds nothing about the request and still ranks by full text", async () => {
      const r = await near(query({ references: [Buffer.from("green oak tree")] }), paid());
      assert.equal(calls.n, 0);
      assert.ok(lanterns.has(r.hits[0]?.address as string));
    });

    it("ranks first the pick whose file bytes a reference equals", async () => {
      const r = await near(
        query({ subject: "thing", references: [Buffer.from("green oak tree")] }),
        paid(),
      );
      assert.equal(r.hits[0]?.address, addr("oak"));
    });

    it("skips a reference that is not indexed", async () => {
      const r = await near(query({ references: [Buffer.from("never indexed bytes")] }), paid());
      assert.ok(lanterns.has(r.hits[0]?.address as string));
    });
  });
});

describe("a library whose assets share one subject", () => {
  let p: Project;
  let routeState: string;
  before(async () => {
    p = await makeProject();
    const hero = (title: string, text: string) => ({
      kind: "sprite",
      subject: "hero",
      title,
      text,
    });
    await put(p, "h1", "hero with iron sword", hero("Sword hero", "iron sword"));
    await put(p, "h2", "hero with wooden shield", hero("Shield hero", "wooden shield"));
    await put(p, "h3", "hero riding a horse", hero("Rider hero", "riding horse"));
    await put(p, "h4", "hero asleep", hero("Sleeper", "asleep"));
    await put(p, "h5", "hero eating soup", hero("Eater", "eating soup"));
    await put(p, "h6", "hero juggling", hero("Juggler", "juggling"));
    await searchSlot.index({}, p.context());
    // A paid embedder searches the index as it stands: build it first.
    routeState = await tempDir("paid-state");
    await searchSlot.index({}, routeContext(p, routePort("model-a", { n: 0 }), routeState));
  });
  after(() => cleanup(p.root, p.stateDir, routeState));

  it("lists the three closest to the brief, in order", async () => {
    const r = await near(
      {
        kind: "sprite",
        subject: "hero",
        brief: "riding horse iron sword shield",
        references: [],
        limit: 3,
      },
      routeContext(p, routePort("model-a", { n: 0 }, false), routeState),
    );
    const top = r.hits.map((h) => h.address);
    assert.equal(top.length, 3);
    assert.deepEqual(top.slice(0, 2).sort(), [addr("h1"), addr("h3")]);
    assert.equal(top[2], addr("h2"));
  });

  it("does the same with the embedder", async () => {
    const r = await near(
      {
        kind: "sprite",
        subject: "hero",
        brief: "hero riding a horse",
        references: [],
        limit: 3,
      },
      p.context(),
    );
    // The scripted embedder is deterministic: the brief's own sprite first, then the next two
    // by its similarity, and none of the other three that share the subject.
    assert.deepEqual(
      r.hits.map((h) => [h.address, h.rank]),
      [
        [addr("h3"), 1],
        [addr("h4"), 2],
        [addr("h1"), 3],
      ],
    );
  });
});

describe("near matches over a shared store", () => {
  const projects: Project[] = [];
  let remoteDir: string;
  // The same library twice: ten unrelated door candidates and thirty relevant rock picks.
  async function library(): Promise<Project> {
    const p = await makeProject();
    projects.push(p);
    await mkdir(join(p.root, "candidate"), { recursive: true });
    for (let i = 0; i < 10; i++) {
      const base = join(p.root, "candidate", `door${i}`);
      await writeFile(`${base}.png`, `wooden door number ${i}`);
      await writeFile(
        `${base}.card.json`,
        JSON.stringify({ kind: "sprite", title: `Door ${i}`, text: "A wooden door." }),
      );
    }
    for (let i = 0; i < 30; i++) {
      const base = join(p.root, "pick", `rock${i}`);
      await writeFile(`${base}.png`, `mossy rock number ${i}`);
      await writeFile(
        `${base}.card.json`,
        JSON.stringify({
          kind: "sprite",
          subject: "rock",
          title: `Rock ${i}`,
          text: "A mossy rock.",
        }),
      );
    }
    return p;
  }
  before(async () => {
    remoteDir = join(await tempDir("remote-near"), "remote");
  });
  after(() =>
    cleanup(...projects.flatMap((p) => [p.root, p.stateDir]), remoteDir, join(remoteDir, "..")),
  );

  it("lists the relevant remote picks as one store gives them", async () => {
    const q = { kind: "sprite", subject: "mossy rock", references: [], limit: 20 };
    const shared = await library();
    const ctx = shared.context({
      store: {
        uri: pathToFileURL(remoteDir).href,
        options: {},
        credentialsEnv: {},
        embeds: "here",
        writer: true,
      },
    });
    await searchSlot.index({}, ctx);
    const across = await near(q, ctx);
    const alone = await near(q, (await library()).context());

    assert.equal(across.hits.length, 20);
    for (const h of across.hits) {
      assert.match(h.address, /\/pick\/rock\d+$/, `${h.address} ranked among the relevant picks`);
    }
    const addresses = (r: { hits: { address: string }[] }) => r.hits.map((h) => h.address);
    // Scores of near-tied picks differ in the last places between one store and two.
    assert.deepEqual(addresses(across).slice(0, 10), addresses(alone).slice(0, 10));
    assert.deepEqual(addresses(across).sort(), addresses(alone).sort());
  });
});
