import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  SearchContext,
  SearchLibrary,
  SearchRouteEmbedder,
  SearchSettings,
} from "@clockgrove/assetgrove/extension";
import { ScriptedEmbedder } from "@clockgrove/groveindex";
import { folderLibrary } from "./library.ts";
import { tempDir } from "./fixture.ts";

/** One file per source folder; the scripted embedder reads each file's bytes as its caption. */
export const PROJECT: Record<string, { caption: string; card: Record<string, unknown> }> = {
  "pick/lantern.png": {
    caption: "red lantern glowing on a wooden porch",
    card: { kind: "sprite", title: "Porch lantern", text: "A red lantern by the door." },
  },
  "pick/bridge.png": {
    caption: "stone bridge over a river at dawn",
    card: { kind: "tile", title: "Stone bridge", text: "An old stone bridge." },
  },
  "reference/crystal.png": {
    caption: "blue crystal cluster inside a dark cave",
    card: { kind: "tile", title: "Cave crystal", text: "Blue crystals in a cave." },
  },
  "candidate/lamp.png": {
    caption: "yellow street lamp at night",
    card: { kind: "sprite", title: "Street lamp", text: "A yellow street lamp." },
  },
  "folder/forest.png": {
    caption: "concept painting of a misty forest",
    card: { kind: "concept", title: "Forest concept", text: "A misty forest." },
  },
};

export interface ProjectState {
  head: string;
  clean: boolean;
  origin?: string;
  /** What `changedSince` answers for a commit other than `head`; without it, the method is absent. */
  changed?: boolean;
}

export async function writeProject(root: string): Promise<void> {
  for (const [path, f] of Object.entries(PROJECT)) {
    const abs = join(root, path);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, f.caption);
    await writeFile(abs.replace(/\.png$/, ".card.json"), JSON.stringify(f.card));
  }
}

/** A search library over a folder: the first path segment is the source. */
export function projectLibrary(root: string, state: ProjectState): SearchLibrary {
  const inner = folderLibrary(root);
  return {
    async list(sources) {
      const items = (await inner.list()).map((i) => ({
        ...i,
        source: i.path.split("/")[0] as SearchLibrary extends never ? never : typeof i.source,
      }));
      return sources ? items.filter((i) => sources.includes(i.source)) : items;
    },
    load: (item) => inner.load(item),
    head: async () => state.head,
    clean: async () => state.clean,
    origin: async () => state.origin ?? "root-1",
    ...(state.changed !== undefined && {
      changedSince: async (commit: string) => commit !== state.head && state.changed === true,
    }),
  };
}

/** What core hands a slot call for a project: the scripted embedder unless the settings say another. */
export function searchContext(
  library: SearchLibrary,
  worktree: string,
  stateDir: string,
  overrides: Partial<SearchSettings> = {},
): SearchContext {
  return {
    stateDir,
    worktree,
    game: "demo",
    settings: {
      embedder: "scripted",
      model: "siglip2-base",
      candidates: true,
      nearMatch: true,
      folders: [],
      ...overrides,
    },
    library,
    env: {},
    log: () => undefined,
  };
}

export interface Project {
  root: string;
  stateDir: string;
  state: ProjectState;
  context(overrides?: Partial<SearchSettings>, state?: ProjectState): SearchContext;
}

export async function makeProject(): Promise<Project> {
  const root = await tempDir("project");
  const stateDir = await tempDir("state");
  await writeProject(root);
  const state: ProjectState = { head: "head-1", clean: true };
  return {
    root,
    stateDir,
    state,
    context(overrides = {}, own = state) {
      return searchContext(projectLibrary(root, own), root, stateDir, overrides);
    },
  };
}

const scripted = new ScriptedEmbedder();

/** A fake hosted route: scripted vectors, one counted call per input. */
export function routePort(
  model: string,
  calls: { n: number },
  withEmbed = true,
  via = "vercel",
): SearchRouteEmbedder {
  const p: SearchRouteEmbedder = { route: via, model, dimension: 768 };
  if (withEmbed) {
    p.embed = async (input) => {
      calls.n++;
      const [v] =
        "image" in input
          ? await scripted.embedImages([input.image])
          : await scripted.embedTexts([input.text]);
      return Array.from(v as Float32Array);
    };
  }
  return p;
}

/** The project's slot context under the hosted embedder `port`, with its own state folder when given. */
export function routeContext(
  p: Project,
  port: SearchRouteEmbedder,
  stateDir = p.stateDir,
): SearchContext {
  return {
    ...searchContext(projectLibrary(p.root, p.state), p.root, stateDir, { embedder: "route" }),
    embedder: port,
  };
}
