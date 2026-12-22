/**
 * `storage set`, `storage push` and `storage fetch` (docs/storage.md): an asset's storage
 * level made stricter, and a private asset's media copied to and from the store the developer
 * settings name.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isStoreError } from "@clockgrove/grovestore";
import { ConfirmationError } from "../approvals.ts";
import { digestOf, gateOf, requireConfirmation } from "../confirm/index.ts";
import type { KindRequest } from "../confirm/index.ts";
import { pruneStore, pruneSummary } from "../storage-prune.ts";
import { gitStoreEnv } from "../env.ts";
import { InputError } from "../errors.ts";
import { PROFILE_PATH } from "../init.ts";
import { loadProfile } from "../inputs.ts";
import { machineFieldsOf, rewriteMachineFields, writeCard } from "../library/card.ts";
import { lfsMediaDir, lfsObjectPath } from "../library/lfs.ts";
import { readLibrary } from "../library/maintain.ts";
import { insideLibrary } from "../library/paths.ts";
import type { LibraryState } from "../library/maintain.ts";
import { libraryConfig, scanLibrary, writeAtomic, writeCredits } from "../library/write.ts";
import { libraryOriginSchema } from "../origin.ts";
import { acquireLibraryLock } from "../runs/lock.ts";
import {
  STORAGE_LEVELS,
  EMPTY_STORAGE,
  StorageError,
  storeErrorOf,
  assetFiles,
  cardFiles,
  defaultLevel,
  credentialSourceOf,
  fetchFromStore,
  ignoreRestricted,
  isRestricted,
  openStore,
  probeRead,
  probeWrite,
  pushToStore,
  storeNameOf,
  resolveStore,
  readStorageField,
  relPosix,
  requireNotPublic,
  stricter,
  trackedOf,
} from "../storage.ts";
import type { ResolvedFile, StorageField, StorageLevel } from "../storage.ts";
import {
  cacheRelease,
  cacheUnpinned,
  pin,
  readPins,
  unpin,
  withStateLock,
} from "../storage-cache.ts";
import {
  checkoutPublicObjects,
  fetchPublicObjects,
  dropFetchExclude,
  lfsEnsureHeld,
  lfsFetch,
  lfsFetchObjects,
  lfsIndexOids,
  lfsWorkTree,
  lfsWritePointers,
} from "../storage-lfs.ts";
import type { LfsEvictFile } from "../storage-lfs.ts";
import { storageStatus } from "../storage-status.ts";
import type { FileStatus } from "../storage-status.ts";
import { checkStoreEnvironment } from "./context.ts";
import { defineCommand } from "./types.ts";
import type { JsonSchemaObject, RunContext } from "./types.ts";

interface StorageArgs {
  target?: string;
  profile?: string;
  dryRun?: boolean;
}

interface SetArgs extends StorageArgs {
  asset?: string;
  level?: string;
}

const TARGET = {
  type: "string",
  description: "the target directory holding the library",
  default: ".",
} as const;
const PROFILE = {
  type: "string",
  description: "the target profile (default <target>/.assetgrove/profile.json)",
  placeholder: "<profile.json>",
} as const;

const DRY_RUN = {
  type: "boolean",
  description: "report the objects and bytes the command would move; move nothing",
} as const;

const LIBRARY_INPUT: JsonSchemaObject = {
  type: "object",
  properties: { target: TARGET, profile: PROFILE, dryRun: DRY_RUN },
  additionalProperties: false,
};

async function openTarget(args: StorageArgs) {
  const targetDir = resolve(args.target ?? ".");
  const profilePath = resolve(args.profile ?? join(targetDir, PROFILE_PATH));
  const profile = (await loadProfile(profilePath)).value;
  return { targetDir, profile };
}

/** The recorded storage of each card, with the files of the restricted ones resolved. */
function restricted(state: LibraryState): Array<{
  id: string;
  level: StorageLevel;
  files: ResolvedFile[];
}> {
  return state.assets.flatMap((asset) => {
    const field = readStorageField(asset.card?.parsed.data["storage"]);
    return field === undefined || !isRestricted(field.level)
      ? []
      : [
          {
            id: asset.id,
            level: field.level,
            files: cardFiles(asset.cardPath, field, state.config.root),
          },
        ];
  });
}

/** A credential source as a line shows it: its kind and each explicit variable's name. */
function credentialWords(source: ReturnType<typeof credentialSourceOf>): string {
  if (source.env === undefined) return source.kind;
  return `${source.kind} (${Object.entries(source.env)
    .map(([role, name]) => `${role} ${String(name)}`)
    .join(", ")})`;
}

function storageSettings(ctx: RunContext) {
  return ctx.settings.storage ?? EMPTY_STORAGE;
}

export const storageSetCommand = defineCommand<SetArgs>({
  name: "storage set",
  tool: "storage_set",
  summary: "make an asset's storage level stricter: public, private or local",
  details: `Sets the storage level of the picked asset <asset> (its id) in the library of --target's
profile (docs/storage.md). The levels run public < private < local, and an asset's level is never
looser than its origin's terms allow (private when a third-party origin does not give
redistribution). A looser level than the card's exits 2 storage_level_looser and writes nothing. A
restricted (private or local) level lists the asset's media in the card's storage.files with its
sha256 and adds it to the managed block of <target>/.gitignore, so Git leaves it out. Media Git
already tracks stays tracked: it is listed under tracked, and git rm --cached takes it out. No model
call, no spend.`,
  input: {
    type: "object",
    properties: {
      asset: { type: "string", description: "the asset id", placeholder: "<id>" },
      level: {
        type: "string",
        description: "the new level: public, private or local",
        placeholder: "<level>",
      },
      target: TARGET,
      profile: PROFILE,
    },
    required: ["asset", "level"],
    additionalProperties: false,
  },
  positionals: [{ name: "asset" }],
  effect: { readOnly: false, spends: "never", writes: "target" },
  async run(args, ctx) {
    if (args.asset === undefined) throw new InputError("missing the asset id");
    const wanted = args.level as StorageLevel | undefined;
    if (wanted === undefined || !STORAGE_LEVELS.includes(wanted)) {
      throw new InputError(`--level must be one of ${STORAGE_LEVELS.join(", ")}`);
    }
    const { targetDir, profile } = await openTarget(args);
    const lock = acquireLibraryLock(libraryConfig(profile, targetDir).root, ctx.settings.stateDir);
    try {
      const state = await readLibrary(profile, targetDir);
      const asset = state.assets.find((a) => a.id === args.asset);
      const card = asset?.card?.parsed;
      if (asset === undefined || card === undefined) {
        throw new InputError(`no picked asset "${args.asset}" in the library`);
      }
      const recorded = readStorageField(card.data["storage"]);
      const origin = libraryOriginSchema.safeParse(card.data["origin"]);
      const current = stricter(
        defaultLevel(origin.success ? origin.data : undefined),
        recorded?.level ?? "public",
      );
      if (stricter(current, wanted) !== wanted) {
        throw new StorageError(
          "storage_level_looser",
          `refused: ${args.asset} is ${current}, and a level only gets stricter (public < private < local)`,
        );
      }
      let tracked: string[] = [];
      // A public asset records no storage field: setting public on one changes nothing.
      if (isRestricted(wanted) && recorded?.level !== wanted) {
        const lock = card.data["lock"] as { sha256?: string } | undefined;
        const field: StorageField = {
          level: wanted,
          files: recorded?.files?.length
            ? recorded.files
            : assetFiles(asset.cardPath, String(card.data["resource"]), String(lock?.sha256 ?? "")),
        };
        const files = cardFiles(asset.cardPath, field, state.config.root);
        ignoreRestricted(
          targetDir,
          files.map((f) => relPosix(targetDir, f.abs)),
        );
        tracked = trackedOf(
          targetDir,
          files.map((f) => f.abs),
        ).map((abs) => relPosix(targetDir, abs));
        const fields: Record<string, unknown> = {};
        for (const key of machineFieldsOf(card.data["kind"]))
          if (key in card.data) fields[key] = card.data[key];
        fields["storage"] = field;
        await writeAtomic(
          asset.cardPath,
          writeCard(rewriteMachineFields(card, fields, asset.cardPath)),
        );
        await writeCredits(state.config, scanLibrary(state.config.root).cards);
      }
      return {
        exitCode: 0,
        fields: { asset: args.asset, level: wanted, previous: current, tracked },
        human: [
          `${args.asset}: ${current} -> ${wanted}`,
          ...tracked.map((rel) => `  still tracked by Git: ${rel} (git rm --cached it)`),
        ].join("\n"),
      };
    } finally {
      lock.release();
    }
  },
});

export const storagePushCommand = defineCommand<StorageArgs>({
  name: "storage push",
  tool: "storage_push",
  summary: "copy every private asset's media to the store the developer settings name",
  details: `For each private asset of the library of --target's profile, checks each file its card's
storage.files lists against its sha256 and copies it to the store as sha256/<hex>. The store is
settings storage.store: a Git address (a clone is kept under <stateDir>/storage/git), or { "use": name }
of an entry of storage.stores, a GroveStore URI (file:, https:, s3:, az:, gs: or git:) with an access of read or
read-write. With only storage.public selected, push exits 2 storage_denied before contacting the host. Local assets are never copied. With private media and no store named it exits 2
storage_unset; a store the settings' storage.repositories call public, or one that is a remote of the
target's repository, exits 2 restricted_media_public; a store with access read exits 2 storage_denied
before it is touched; two storage folders that are the same or nested, or an unknown store name or
scheme, exit 2 settings_invalid. A file missing here exits 6 storage_missing and one whose bytes
differ from the card exits 6 storage_checksum, both before the store is touched. A store that refuses
exits 2 storage_denied, storage_unauthenticated or storage_expired, and one that fails storage_failed.
Returns store (the storage.stores name, or the Git address without any password), objects (the
sha256 and size of each object sent), present (the same for each the store already held), bytes sent,
pushed (the sha256 of each object sent) and assets. --dry-run opens the store, asks it only has, sends
nothing, and returns dryRun true with the objects and bytes it would send. No model call, no spend.`,
  input: LIBRARY_INPUT,
  effect: { readOnly: false, spends: "never", writes: "state" },
  async run(args, ctx) {
    const { targetDir, profile } = await openTarget(args);
    const settings = storageSettings(ctx);
    if (!settings.store && settings.public) {
      throw new StorageError("storage_denied", "the public store is read-only");
    }
    const resolveTarget = () =>
      resolveStore(settings, ctx.settings.stateDir, targetDir, { env: ctx.env });
    const assets = restricted(await readLibrary(profile, targetDir)).filter(
      (a) => a.level === "private",
    );
    const { objects, present, bytes } = await pushToStore(
      resolveTarget,
      assets.flatMap((a) => a.files),
      { dryRun: args.dryRun === true },
    );
    const dry = args.dryRun === true;
    return {
      exitCode: 0,
      fields: {
        store: storeNameOf(settings),
        ...(dry && { dryRun: true }),
        objects,
        present,
        bytes,
        pushed: objects.map((o) => o.sha256),
        assets: assets.map((a) => a.id),
      },
      human: `${dry ? "would push" : "pushed"} ${objects.length} object(s), ${bytes} byte(s), to ${storeNameOf(settings) ?? "no store"}; ${present.length} already there; ${assets.length} private asset(s)`,
    };
  },
});

export const storageFetchCommand = defineCommand<StorageArgs>({
  name: "storage fetch",
  tool: "storage_fetch",
  summary: "fetch private media from the store and public pointers from storage.public or Git LFS",
  details: `For each private asset of the library of --target's profile, writes each file its card's
storage.files lists that is missing here, or here with other bytes, from the store (settings
storage.store: a Git address, or { "use": name } of storage.stores), after checking the store's copy
against the card's sha256. A copy that does not match exits 6 storage_checksum, a file the store lacks
exits 6 storage_missing, and either writes nothing; a store that refuses exits 2 storage_denied,
storage_unauthenticated or storage_expired, and one that fails storage_failed. Local assets are listed under local and not fetched: only the machine that made them has
them. Media to fetch with no store named exits 2 storage_unset, and into a repository the settings
call public exits 2 restricted_media_public, before anything is written. A public asset's file that is a Git LFS
pointer is fetched through the anonymous storage.public root when set, otherwise through Git LFS, verified, and lifted from lfs.fetchexclude. Returns store (as for storage push), objects (the path relative to the target, sha256 and size of
each file written), bytes written, fetched and present (paths relative to the target; fetched also names the public files filled), and local.
--dry-run reads only local files, never opens the store and fetches nothing through Git LFS: it returns dryRun true, the objects it
would write (with the size the card records, when it does), bytes the sum of those sizes (null when
a card records none for a file), and present.
No model call, no spend.`,
  input: LIBRARY_INPUT,
  effect: { readOnly: false, spends: "never", writes: "target" },
  async run(args, ctx) {
    const { targetDir, profile } = await openTarget(args);
    const settings = storageSettings(ctx);
    const assets = restricted(await readLibrary(profile, targetDir));
    const status = await storageStatus(await readLibrary(profile, targetDir), {
      targetDir,
      settings,
      stateDir: ctx.settings.stateDir,
      remote: false,
    });
    const pointers = status.assets
      .filter((a) => a.level === "public")
      .flatMap((a) => a.files)
      .filter((f) => f.state === "pointer" && f.matches !== false && f.sha256 !== "");
    const lfsObjects = pointers.map((f) => ({ rel: f.path, oid: f.sha256 }));
    const dry = args.dryRun === true;
    // Every public object is downloaded and verified before any private file is written, so a
    // mismatch in either half of the batch writes nothing in the working tree. A dry run moves nothing.
    if (!dry && lfsObjects.length > 0) {
      if (settings.public) {
        const { store } = await openStore(
          { ...settings, store: settings.public },
          ctx.settings.stateDir,
          targetDir,
        );
        await fetchPublicObjects(targetDir, lfsObjects, store);
      } else lfsFetchObjects(targetDir, lfsObjects);
    }
    const result = await fetchFromStore(
      () => resolveStore(settings, ctx.settings.stateDir, targetDir, { env: ctx.env }),
      assets.filter((a) => a.level === "private").flatMap((a) => a.files),
      (paths) => requireNotPublic(targetDir, settings, paths),
      ctx.settings.stateDir,
      { dryRun: dry, maxBytes: settings.cache.maxBytes },
    );
    const rel = (abs: string) => relPosix(targetDir, abs);
    if (!dry) {
      if (settings.public) checkoutPublicObjects(targetDir, lfsObjects);
      else lfsFetch(targetDir, lfsObjects);
    }
    const source = storeNameOf(settings) ?? settings.public?.use ?? null;
    const fetched = [...result.fetched.map(rel), ...(dry ? [] : pointers.map((f) => f.path))];
    const local = assets.filter((a) => a.level === "local").map((a) => a.id);
    const objects = result.objects.map(({ abs, ...o }) => ({ path: rel(abs), ...o }));
    return {
      exitCode: 0,
      fields: {
        store: source,
        ...(dry && { dryRun: true }),
        objects,
        bytes: result.bytes,
        fetched,
        present: result.present.map(rel),
        local,
      },
      human: `${dry ? `would fetch ${objects.length}` : `fetched ${fetched.length}`} file(s)${result.bytes === null ? "" : `, ${result.bytes} byte(s)`} from ${source ?? "no store"}, ${result.present.length} already here`,
    };
  },
});

export function pruneRequest(
  body: Record<string, unknown>,
  summary = pruneSummary(body),
): KindRequest {
  const { store, count, bytes, versioning, consequence, report } = body;
  return {
    kind: "write",
    id: digestOf(body),
    body,
    summary,
    question: `Versioning ${versioning}. ${consequence} Remove ${count} objects (${bytes} bytes) from ${store}?`,
    details: { report },
  };
}

interface PruneArgs {
  target?: string;
  repo?: string[];
  apply?: string;
}

export const storagePruneCommand = defineCommand<PruneArgs>({
  name: "storage prune",
  tool: "storage_prune",
  summary: "report unreferenced media objects or apply a confirmed prune report",
  details: `Scans all locally reachable history in the target and each additional --repo directory.
Supply a complete clone for every mapped repository. Returns a report digest, object hashes
and sizes without deleting anything. Forks and outside clones are invisible.
--apply <report> needs a person's confirmation (exit 8 confirmation_required) and checks
references and writes again. Without versioning deletion is permanent. No model call, no spend.`,
  input: {
    type: "object",
    properties: {
      target: TARGET,
      repo: {
        type: "array",
        items: { type: "string" },
        description: "additional repository to scan (repeatable)",
        placeholder: "<path>",
      },
      apply: { type: "string", description: "apply this saved report", placeholder: "<report>" },
    },
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "state" },
  async run(args, ctx) {
    const fields = await pruneStore({
      targetDir: resolve(args.target ?? "."),
      repos: (args.repo ?? []).map((path) => resolve(path)),
      settings: storageSettings(ctx),
      stateDir: ctx.settings.stateDir,
      env: ctx.env,
      apply: args.apply,
      async confirm(summary, body) {
        try {
          await requireConfirmation(pruneRequest(body, summary), gateOf(ctx), {
            person: true,
            undelegated: true,
          });
        } catch (error) {
          if (error instanceof ConfirmationError && error.code === "github_approval_pending")
            throw new ConfirmationError("confirmation_required", error.message, error.confirmation);
          throw error;
        }
      },
    });
    if (
      "denied" in fields &&
      fields.denied.length &&
      !fields.removed.length &&
      fields.skipped.every(({ reason }) => reason === "referenced" || reason === "newer")
    )
      throw new StorageError(
        "storage_denied",
        "Every attempted removal was denied.",
        fields.denied.map(({ hash }) => hash),
      );
    const lines =
      "objects" in fields
        ? [
            `${fields.count} objects (${fields.bytes} bytes), versioning ${fields.versioning}`,
            ...fields.objects.map(({ hash, size }) => `${hash}  ${size} bytes`),
            fields.warning,
          ]
        : [
            ...fields.removed.map((hash) => `removed ${hash}`),
            ...fields.skipped.map(({ hash, reason }) => `skipped ${hash} (${reason})`),
            ...fields.denied.map(({ hash, code }) => `${code} ${hash}`),
          ];
    return {
      exitCode: 0,
      fields,
      human: [`store ${fields.store}  report ${fields.report}`, ...lines].join("\n"),
    };
  },
});

interface WhoamiArgs {
  target?: string;
  remote?: boolean;
  probeWrite?: boolean;
}

export const storageWhoamiCommand = defineCommand<WhoamiArgs>({
  name: "storage whoami",
  tool: "storage_whoami",
  summary: "show the identity the store uses and what it may do",
  details: `Opens storage.store (or storage.public when no private store is selected) and asks it who it is acting as. Returns store (the storage.stores name, or the Git
address without any password), credentialSource ({ kind, env? } naming the variables, never
their values), uri (any password in it removed), scheme, identity, auth, expiresAt when known, access (the settings' read or
read-write), operations (put, get, has, list, remove and share, each with its state, allowed,
denied, unsupported or unknown, and learnedBy: adapter, probe or credential) and, when the store
knows it, versioning. --target is only where a Git store is checked against the repository's
remotes. --remote asks the store has and get of the sha256 of the empty string and one list page, and
sets operations has, get and list from the answers (allowed, also when the object is not found;
denied when forbidden; unsupported with no list), learnedBy probe. --probe-write puts one fixed
object, "assetgrove storage probe\n", sets operations put the same way and returns probe (its sha256
and size); a store with access read exits 2 storage_denied before it is touched. The command's effect
stays read-only for the other uses: --probe-write writes one object to the store, so a read-only MCP
server does not offer it; probe.present says whether the store held the object before (null when
the identity may not ask). No model call, no spend.`,
  input: {
    type: "object",
    properties: {
      target: TARGET,
      remote: { type: "boolean", description: "probe has, get and list against the store" },
      probeWrite: { type: "boolean", description: "put one fixed probe object to the store" },
    },
    additionalProperties: false,
  },
  effect: { readOnly: true, spends: "never", writes: "none", writesWith: ["probeWrite"] },
  async run(args, ctx) {
    const storage = storageSettings(ctx);
    const settings =
      !storage.store && storage.public ? { ...storage, store: storage.public } : storage;
    const resolved = resolveStore(settings, ctx.settings.stateDir, resolve(args.target ?? "."), {
      env: ctx.env,
    });
    if (args.probeWrite === true && resolved.access === "read") {
      throw new StorageError(
        "storage_denied",
        `refused: the store ${resolved.uri} is declared "access": "read"`,
      );
    }
    const { store, uri, access, publish, describe } = await resolved.open();
    let described: Awaited<ReturnType<typeof store.describe>>;
    try {
      described = await describe();
    } catch (error) {
      throw storeErrorOf(error);
    }
    const { scheme, identity, auth, versioning } = described;
    const expiresAt = described.expiresAt?.toISOString();
    const operations = { ...described.operations };
    if (args.remote === true) Object.assign(operations, await probeRead(store));
    let probe: Awaited<ReturnType<typeof probeWrite>>["probe"] | undefined;
    if (args.probeWrite === true) {
      const written = await probeWrite(store, publish);
      operations.put = written.put;
      probe = written.probe;
    }
    return {
      exitCode: 0,
      fields: {
        store: storeNameOf(settings),
        credentialSource: credentialSourceOf(settings),
        uri,
        scheme,
        identity,
        auth,
        access,
        operations,
        ...(expiresAt !== undefined && { expiresAt }),
        ...(versioning !== undefined && { versioning }),
        ...(probe !== undefined && { probe }),
      },
      human: [
        `store ${storeNameOf(settings) ?? ""} ${uri}`.replace("  ", " "),
        `identity ${identity}`,
        `credentials ${credentialWords(credentialSourceOf(settings))}`,
        `auth ${auth}`,
        ...(expiresAt ? [`expiresAt ${expiresAt}`] : []),
        `access ${access}`,
        ...Object.entries(operations).map(
          ([op, r]) =>
            `${op}  ${r.state} (${r.learnedBy})${"mayBeAbsent" in r && r.mayBeAbsent === true ? `; ${MAY_BE_ABSENT}` : ""}`,
        ),
        ...(probe !== undefined
          ? [
              `probe ${probe.sha256} (${probe.size} bytes, ${probe.present === null ? "not known whether already in place" : probe.present ? "already in place" : "not in place before"})`,
            ]
          : []),
      ].join("\n"),
    };
  },
});

const MAY_BE_ABSENT =
  "the object may also be absent: the store does not tell a missing object from a refused one";

interface StatusArgs extends StorageArgs {
  remote?: boolean;
}

export const storageStatusCommand = defineCommand<StatusArgs>({
  name: "storage status",
  tool: "storage_status",
  summary: "show where each asset's media is held: here, cached, pinned and in the store",
  details: `Lists each asset's media files of the library of --target's profile with their state:
hydrated (the real bytes are here; matches false when they differ from the card's sha256), pointer
(a Git LFS pointer, bytes not fetched) or missing; whether the machine cache holds the object
(cached; a public asset's cached is .git/lfs/objects holding it); and whether it is pinned
(\`storage pin\`, marked to stay on this machine), and size (bytes, when the card or the file here records
it). Also returns store, the private store the settings name (null when none). Also returns cache: bytes, objects and maxBytes (settings
storage.cache.maxBytes, null when unset). --remote also asks the store the asset's level sends it to
(storage.store for private, the Git host's LFS for public; none for local) and adds remote: held,
missing, denied (the store refused the read; with mayBeAbsent true when the store does not tell a
refused object from a missing one, so it may also be absent), unknown (not reachable or not asked) or
none. That asks the network. Private media with --remote and no store named exits 2 storage_unset; an
unset credential variable, or with an s3 store a variable that could redirect its credentials and is
not allowed, exits 2 settings_invalid before the store is asked. No model
call, no spend.`,
  input: {
    type: "object",
    properties: {
      remote: {
        type: "boolean",
        description: "ask each asset's store whether it holds the media (network)",
      },
      target: TARGET,
      profile: PROFILE,
    },
    additionalProperties: false,
  },
  effect: { readOnly: true, spends: "never", writes: "none" },
  async run(args, ctx) {
    const { targetDir, profile } = await openTarget(args);
    const status = await storageStatus(await readLibrary(profile, targetDir), {
      targetDir,
      settings: storageSettings(ctx),
      stateDir: ctx.settings.stateDir,
      remote: args.remote === true,
      ...(ctx.env !== undefined && { env: ctx.env }),
      checkEnvironment: () => checkStoreEnvironment(ctx),
    });
    if (status.remoteError !== undefined) throw status.remoteError;
    const lines = [
      `store ${status.store ?? "none"}`,
      ...status.assets.flatMap((a) =>
        a.files.map(
          (f) =>
            `${a.id}  ${a.level}  ${f.path}  ${f.state}${f.matches === false ? " (differs)" : ""}` +
            `${f.size !== undefined ? `  ${f.size} bytes` : ""}` +
            `${f.cached ? "  cached" : ""}${f.pinned ? "  pinned" : ""}${f.remote ? `  remote ${f.remote}` : ""}` +
            `${f.mayBeAbsent ? ` (${MAY_BE_ABSENT})` : ""}`,
        ),
      ),
    ];
    const { bytes, objects, maxBytes } = status.cache;
    lines.push(`cache ${bytes} bytes, ${objects} object(s), limit ${maxBytes ?? "none"}`);
    return {
      exitCode: 0,
      fields: { store: status.store, assets: status.assets, cache: status.cache },
      human: lines.join("\n"),
    };
  },
});

interface PinArgs extends StorageArgs {
  asset?: string;
}

/** Runs `fn` under the library write lock, the one `storage evict` holds, so a pin never lands mid-eviction. */
async function underLibraryLock<T>(args: StorageArgs, ctx: RunContext, fn: () => Promise<T>) {
  const { targetDir, profile } = await openTarget(args);
  const lock = acquireLibraryLock(libraryConfig(profile, targetDir).root, ctx.settings.stateDir);
  try {
    return await fn();
  } finally {
    lock.release();
  }
}

async function assetStatus(args: PinArgs, ctx: RunContext) {
  if (args.asset === undefined) throw new InputError("missing the asset id");
  const { targetDir, profile } = await openTarget(args);
  const status = await storageStatus(await readLibrary(profile, targetDir), {
    targetDir,
    settings: storageSettings(ctx),
    stateDir: ctx.settings.stateDir,
    remote: false,
  });
  const asset = status.assets.find((a) => a.id === args.asset);
  if (asset === undefined) throw new InputError(`no picked asset "${args.asset}" in the library`);
  return { targetDir, asset };
}

async function assetHashes(args: PinArgs, ctx: RunContext): Promise<string[]> {
  const { asset } = await assetStatus(args, ctx);
  return asset.files.map((f) => f.sha256).filter((h) => h !== "");
}

const PIN_INPUT: JsonSchemaObject = {
  type: "object",
  properties: {
    asset: { type: "string", description: "the asset id", placeholder: "<id>" },
    target: TARGET,
    profile: PROFILE,
  },
  required: ["asset"],
  additionalProperties: false,
};

export const storagePinCommand = defineCommand<PinArgs>({
  name: "storage pin",
  tool: "storage_pin",
  summary: "pin an asset's media: mark its objects to stay on this machine",
  details: `Marks the sha256 of each media file of the picked asset <asset> (its id) as pinned in
<stateDir>/storage/pins.json. A pin is local to this machine and is not in the library. Returns asset
and pinned (the sha256 of each of its files, now pinned; pinning again changes nothing). An unknown asset exits 2. No model call, no spend.`,
  input: PIN_INPUT,
  positionals: [{ name: "asset" }],
  effect: { readOnly: false, spends: "never", writes: "state" },
  async run(args, ctx) {
    if (args.asset === undefined) throw new InputError("missing the asset id");
    const pinned = await underLibraryLock(args, ctx, async () => {
      const { targetDir, asset } = await assetStatus(args, ctx);
      const hexes = asset.files.map((f) => f.sha256).filter((h) => h !== "");
      pin(ctx.settings.stateDir, hexes);
      if (asset.level === "public") {
        dropFetchExclude(
          targetDir,
          asset.files.map((f) => f.path),
        );
      }
      return hexes;
    });
    return {
      exitCode: 0,
      fields: { asset: args.asset, pinned },
      human: `${args.asset}: pinned ${pinned.length} object(s)`,
    };
  },
});

export const storageUnpinCommand = defineCommand<PinArgs>({
  name: "storage unpin",
  tool: "storage_unpin",
  summary: "unpin an asset's media: drop the mark storage pin set",
  details: `Removes the pin of each media file of the picked asset <asset> (its id) from
<stateDir>/storage/pins.json. Returns asset and unpinned (the sha256 of each of its files, now unpinned). An unknown
asset exits 2. No model call, no spend.`,
  input: PIN_INPUT,
  positionals: [{ name: "asset" }],
  effect: { readOnly: false, spends: "never", writes: "state" },
  async run(args, ctx) {
    if (args.asset === undefined) throw new InputError("missing the asset id");
    const unpinned = await underLibraryLock(args, ctx, async () => {
      const hexes = await assetHashes(args, ctx);
      unpin(ctx.settings.stateDir, hexes);
      return hexes;
    });
    return {
      exitCode: 0,
      fields: { asset: args.asset, unpinned },
      human: `${args.asset}: unpinned ${unpinned.length} object(s)`,
    };
  },
});

interface EvictArgs extends StorageArgs {
  assets?: string[];
  cache?: boolean;
}

/**
 * Runs `git lfs prune --verify-remote --verify-unreachable` in a work tree set up for LFS, which
 * keeps every object, reachable or not, that the remote does not hold; false when there is none.
 * Git LFS knows nothing of this machine's pins, so each pinned object here is linked aside first
 * and put back after the prune, in the object folder Git LFS uses (`lfs.storage` when set).
 */
function lfsPrune(top: string | undefined, pins: ReadonlySet<string>): boolean {
  if (top === undefined) return false;
  const run = (args: string[]) =>
    spawnSync("git", args, { cwd: top, encoding: "utf8", env: gitStoreEnv() });
  // Where Git LFS keeps this work tree's objects (lfs.storage honoured); the copies sit beside them, on the same disk.
  const media = lfsMediaDir(top);
  const aside =
    media === undefined ? undefined : join(dirname(media), "tmp", `pins-${process.pid}`);
  const kept: Array<{ object: string; copy: string }> = [];
  if (aside !== undefined && media !== undefined) {
    for (const oid of pins) {
      const object = lfsObjectPath("", oid, media);
      if (!existsSync(object)) continue;
      mkdirSync(aside, { recursive: true });
      const copy = join(aside, oid);
      rmSync(copy, { force: true });
      try {
        linkSync(object, copy);
      } catch {
        copyFileSync(object, copy);
      }
      kept.push({ object, copy });
    }
  }
  try {
    const result = run(["lfs", "prune", "--verify-remote", "--verify-unreachable"]);
    if (result.status !== 0) {
      throw new StorageError(
        "storage_failed",
        result.stderr.trim() ||
          `git lfs prune failed${result.error ? `: ${result.error.message}` : ""}`,
      );
    }
  } finally {
    for (const { object, copy } of kept) {
      if (existsSync(object)) continue;
      mkdirSync(dirname(object), { recursive: true });
      renameSync(copy, object);
    }
    if (aside !== undefined) rmSync(aside, { recursive: true, force: true });
  }
  return true;
}

/** The oldest Git LFS whose `git lfs prune` takes `--verify-unreachable`. */
const PRUNE_VERIFY_UNREACHABLE = [3, 5, 0] as const;

/**
 * The root of the work tree holding `dir` when it is set up for Git LFS, so `lfsPrune` runs there;
 * undefined when there is none. Exits 2 storage_failed, before anything is released, when that Git
 * LFS is older than 3.5.0 and its prune lacks `--verify-unreachable`.
 */
function lfsPruneTarget(dir: string): string | undefined {
  const top = lfsWorkTree(dir);
  if (top === undefined) return undefined;
  const run = (args: string[]) =>
    spawnSync("git", args, { cwd: top, encoding: "utf8", env: gitStoreEnv() });
  if (run(["config", "--get", "filter.lfs.clean"]).status !== 0) return undefined;
  const version = /git-lfs\/(\d+)\.(\d+)\.(\d+)/.exec(run(["lfs", "version"]).stdout ?? "");
  const found = version?.slice(1, 4).map(Number);
  const older =
    found === undefined ||
    found[0]! * 1e6 + found[1]! * 1e3 + found[2]! <
      PRUNE_VERIFY_UNREACHABLE[0] * 1e6 + PRUNE_VERIFY_UNREACHABLE[1] * 1e3;
  if (older) {
    throw new StorageError(
      "storage_failed",
      `storage evict --cache needs Git LFS ${PRUNE_VERIFY_UNREACHABLE.join(".")} or later, whose git lfs prune takes --verify-unreachable; found ${version?.[0] ?? "no git-lfs version"}. Upgrade Git LFS and run it again; nothing was released.`,
    );
  }
  return top;
}

/** `storage evict --cache`: frees the machine's copies that the store holds, prunes LFS, drops the git clone. */
async function evictCache(args: EvictArgs, ctx: RunContext) {
  const { targetDir } = await openTarget(args);
  const stateDir = ctx.settings.stateDir;
  // Checked first, so an unsupported Git LFS refuses before the cache loses anything.
  const pruneAt = lfsPruneTarget(targetDir);
  const candidates = cacheUnpinned(stateDir);
  const held: string[] = [];
  const kept: string[] = [];
  if (candidates.length > 0) {
    try {
      const { store } = await openStore(storageSettings(ctx), stateDir, targetDir, {
        env: ctx.env,
      });
      for (const hex of candidates) ((await store.has(hex)) ? held : kept).push(hex);
    } catch (error) {
      throw storeErrorOf(error);
    }
  }
  const released = cacheRelease(stateDir, held);
  // Under the state lock storage pin writes under, so no pin lands between the read and the prune.
  const pruned = withStateLock(stateDir, () => lfsPrune(pruneAt, readPins(stateDir)));
  const gitDir = join(stateDir, "storage", "git");
  const gitClone = existsSync(gitDir);
  await rm(gitDir, { recursive: true, force: true });
  return {
    exitCode: 0,
    fields: { released, kept, pruned, gitClone },
    human: `released ${released.length} cached object(s), kept ${kept.length}, ${pruned ? "pruned LFS" : "no LFS to prune"}, ${gitClone ? "removed" : "no"} git clone`,
  };
}

/** A file `storage evict` may release: its path relative to the target, absolute path and recorded sha256. */
interface EvictCandidate {
  path: string;
  abs: string;
  sha256: string;
}

const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Whether `abs` lies inside the library `root` once symbolic links resolve, and is not one itself. */
function onDiskInside(root: string, abs: string): boolean {
  const rel = relPosix(resolve(root), abs);
  if (rel === "" || !insideLibrary(root, root, rel)) return false;
  try {
    return !lstatSync(abs).isSymbolicLink();
  } catch {
    return true;
  }
}

/**
 * Refuses unless the store holds a copy of each file that hashes to its sha256, read back in full:
 * a presence check alone cannot tell a corrupt copy from a good one. A copy the store lacks exits 6
 * storage_missing and one that does not match exits 6 storage_checksum.
 */
async function requireStoreCopies(
  settings: ReturnType<typeof storageSettings>,
  stateDir: string,
  targetDir: string,
  files: EvictCandidate[],
  env: RunContext["env"],
): Promise<void> {
  const lacking: string[] = [];
  const corrupt: string[] = [];
  try {
    const { store } = await openStore(settings, stateDir, targetDir, { env });
    const answers = new Map<string, "held" | "missing" | "corrupt">();
    for (const f of files) {
      let answer = answers.get(f.sha256);
      if (answer === undefined) {
        answer = "held";
        try {
          const hash = createHash("sha256");
          const reader = (await store.getStream(f.sha256)).getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            hash.update(value);
          }
          if (hash.digest("hex") !== f.sha256) answer = "corrupt";
        } catch (error) {
          if (!isStoreError(error)) throw error;
          if (error.kind === "not_found") answer = "missing";
          else if (error.kind === "hash_mismatch") answer = "corrupt";
          else throw error;
        }
        answers.set(f.sha256, answer);
      }
      if (answer === "missing") lacking.push(f.path);
      if (answer === "corrupt") corrupt.push(f.path);
    }
  } catch (error) {
    throw storeErrorOf(error);
  }
  if (lacking.length > 0) {
    throw new StorageError(
      "storage_missing",
      `refused: the store holds no copy of ${lacking.join(", ")}; run storage push first`,
      lacking,
    );
  }
  if (corrupt.length > 0) {
    throw new StorageError(
      "storage_checksum",
      `refused: the store's copy does not match the recorded sha256: ${corrupt.join(", ")}`,
      corrupt,
    );
  }
}

/** A file `storage evict` checked: its identity, size and times when its bytes hashed to its sha256. */
export interface VerifiedFile extends EvictCandidate {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
  dev: number;
}

type Identity = Pick<VerifiedFile, "size" | "mtimeMs" | "ctimeMs" | "ino" | "dev">;

const sameFile = (a: Identity, b: Identity) =>
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mtimeMs === b.mtimeMs &&
  a.ctimeMs === b.ctimeMs;

/**
 * The file as it is now, when it is a regular file whose bytes hash to `f.sha256` and which is the
 * same file (device, inode, size, mtime and ctime) before the read and after the hash; undefined
 * otherwise.
 */
function verifyFile(f: EvictCandidate): { file: VerifiedFile; bytes: Buffer } | undefined {
  try {
    const before = lstatSync(f.abs);
    if (!before.isFile()) return undefined;
    const bytes = readFileSync(f.abs);
    const matches = sha256Of(bytes) === f.sha256;
    // Taken after the hash, so a save while it ran is seen.
    const after = lstatSync(f.abs);
    if (!matches || !after.isFile() || !sameFile(before, after)) return undefined;
    const { size, mtimeMs, ctimeMs, ino, dev } = after;
    return { file: { ...f, size, mtimeMs, ctimeMs, ino, dev }, bytes };
  } catch {
    return undefined;
  }
}

/**
 * Whether the file is still the one verified: the same file, size and times, its bytes hashing to
 * its sha256, the last stat taken after the hash. The caller writes right after it answers true.
 */
function stillVerified(v: VerifiedFile): boolean {
  const now = verifyFile(v);
  return now !== undefined && sameFile(now.file, v);
}

/**
 * The writing step of `storage evict`, once the store holds every object. It holds the machine's
 * state lock, the one `storage pin` writes pins.json under from any clone, and reads the pins again:
 * a file pinned since the checks is skipped. Each file is checked again right before its pointer is
 * renamed into place or it is deleted; one that changed since it was verified is left as it is and
 * skipped. Returns the paths evicted and skipped.
 */
export function evictVerified(
  targetDir: string,
  stateDir: string,
  publicFiles: Array<{ file: VerifiedFile; bytes: Uint8Array }>,
  privateFiles: VerifiedFile[],
): { evicted: string[]; skipped: string[] } {
  return withStateLock(stateDir, () => {
    const pins = readPins(stateDir);
    const skipped = [...publicFiles.map((f) => f.file), ...privateFiles]
      .filter((f) => pins.has(f.sha256))
      .map((f) => f.path);
    const pub = publicFiles.filter((f) => !pins.has(f.file.sha256));
    const written = lfsWritePointers(
      targetDir,
      pub.map(({ file, bytes }) => ({
        rel: file.path,
        oid: file.sha256,
        size: file.size,
        unchanged: () => stillVerified(file),
        bytes,
      })),
    );
    skipped.push(...pub.map((f) => f.file.path).filter((p) => !written.includes(p)));
    const deleted: string[] = [];
    for (const f of privateFiles) {
      if (pins.has(f.sha256)) continue;
      if (!stillVerified(f)) {
        skipped.push(f.path);
        continue;
      }
      rmSync(f.abs, { force: true });
      deleted.push(f.path);
    }
    return { evicted: [...written, ...deleted], skipped };
  });
}

export const storageEvictCommand = defineCommand<EvictArgs>({
  name: "storage evict",
  tool: "storage_evict",
  summary:
    "free the bytes of an asset's media here: public becomes Git LFS pointers, private is deleted",
  details: `For each picked asset in <assets> (ids) of the library of --target's profile, replaces each
media file that is here (the asset's media and the sidecars Git routes through LFS) with its Git LFS
pointer, stages the pointer and adds the path to this clone's lfs.fetchexclude, so a plain pull does not
bring the bytes back. Everything is checked before anything is written: a pinned file exits 2
storage_pinned; bytes that differ from the recorded sha256 (for a public file, the LFS pointer Git's index
holds) exit 6 storage_checksum; a symbolic link, a path leading out of the library or a public path with a
comma exits 2 storage_path_unsafe. The writes hold the state lock storage pin takes: a file pinned meanwhile, or one whose
size, mtime or hash changed since its check (checked again just before its write), is left as it is and skipped. A file already a
pointer or missing is skipped. Settings storage.lfs.access read-write (the default) runs git lfs push, which
sends an object the server lacks; read only asks, and an object the server does not hold exits 6
storage_missing (storage_denied, exit 2, when it refuses the question). A failed push exits 2 storage_failed.
A private asset's file (as its card's storage.files lists it; a card listing none exits 2) that is here is
deleted (Git ignores it) once the store settings name holds a copy that hashes to its sha256, read back in
full: one it lacks exits 6 storage_missing, a corrupt one 6 storage_checksum. Local media has no store and exits 2.
Any refusal writes nothing. Returns evicted
and skipped (paths relative to the target). An unknown asset exits 2. No model call, no spend.
--cache instead frees this machine's copies and takes no assets (assets given with --cache exit 2): it
deletes each unpinned object of the machine cache that the store holds (pinned ones stay; one the store
lacks stays, listed in kept; with unpinned objects and no store named it exits 2 storage_unset), runs
git lfs prune --verify-remote --verify-unreachable (pinned objects kept) in the target when it is a Git work tree (pruned; a failure exits 2
storage_failed, and a Git LFS older than 3.5.0 exits 2 storage_failed before anything is released), and deletes the git store's partial clone (gitClone), which the next use re-clones.
Returns released (sha256 hex), kept, pruned and gitClone.`,
  input: {
    type: "object",
    properties: {
      assets: {
        type: "array",
        items: { type: "string" },
        description: "the asset ids",
        placeholder: "<id>",
      },
      cache: {
        type: "boolean",
        description:
          "free the machine cache's objects the store holds, prune LFS, drop the git clone",
      },
      target: TARGET,
      profile: PROFILE,
    },
    additionalProperties: false,
  },
  positionals: [{ name: "assets", variadic: true }],
  effect: { readOnly: false, spends: "never", writes: "target" },
  async run(args, ctx) {
    const ids = args.assets ?? [];
    if (args.cache === true) {
      if (ids.length > 0) throw new InputError("--cache takes no assets");
      return evictCache(args, ctx);
    }
    if (ids.length === 0) throw new InputError("missing the asset ids");
    const { targetDir, profile } = await openTarget(args);
    const settings = storageSettings(ctx);
    const stateDir = ctx.settings.stateDir;
    const root = libraryConfig(profile, targetDir).root;
    // The same lock storage pin and unpin take: no pin lands between the checks and the writes.
    const lock = acquireLibraryLock(root, stateDir);
    try {
      const state = await readLibrary(profile, targetDir);
      const status = await storageStatus(state, { targetDir, settings, stateDir, remote: false });
      // Private media leaves only when its card records it, as storage fetch reads it back.
      const recorded = new Map(restricted(state).map((a) => [a.id, a]));
      const publicFiles: FileStatus[] = [];
      const privateFiles: EvictCandidate[] = [];
      for (const id of ids) {
        const asset = status.assets.find((a) => a.id === id);
        if (asset === undefined) throw new InputError(`no picked asset "${id}" in the library`);
        if (asset.level === "local") {
          throw new InputError(`${id} is local: its media has no store to come back from`);
        }
        if (asset.level === "public") {
          publicFiles.push(...asset.files);
          continue;
        }
        const card = recorded.get(id);
        if (card === undefined || card.files.length === 0) {
          throw new InputError(
            `${id} is private but its card records no storage.files, so storage fetch could not bring its media back; run storage set ${id} private first`,
          );
        }
        for (const f of card.files) {
          const path = relPosix(targetDir, f.abs);
          if (privateFiles.some((p) => p.path === path && p.sha256 === f.sha256)) continue;
          privateFiles.push({ path, abs: f.abs, sha256: f.sha256 });
        }
      }
      const candidates: EvictCandidate[] = [
        ...publicFiles.map((f) => ({
          path: f.path,
          abs: join(targetDir, f.path),
          sha256: f.sha256,
        })),
        ...privateFiles,
      ];
      const unsafe = candidates.filter((f) => !onDiskInside(root, f.abs)).map((f) => f.path);
      if (unsafe.length > 0) {
        throw new StorageError(
          "storage_path_unsafe",
          `refused: not a file inside the library (a symbolic link, or a path through one that leads out): ${unsafe.join(", ")}`,
          unsafe,
        );
      }
      const pins = readPins(stateDir);
      const pinned = candidates.filter((f) => pins.has(f.sha256)).map((f) => f.path);
      if (pinned.length > 0) {
        throw new StorageError(
          "storage_pinned",
          `refused: pinned (storage unpin first): ${pinned.join(", ")}`,
          pinned,
        );
      }
      const publicHere = publicFiles.filter((f) => f.state === "hydrated");
      const privateHere = privateFiles.filter((f) => existsSync(f.abs));
      // A public file's recorded sha256 is the LFS pointer Git's index holds for it: a sidecar
      // has no other record, and a file Git does not track has none at all.
      const indexed = lfsIndexOids(
        targetDir,
        publicHere.map((f) => f.path),
      );
      // One answer per recorded hash of a path: two records of one path with different hashes
      // cannot both match, so the one that does not is refused below.
      const key = (f: { path: string; sha256: string }) => `${f.sha256}:${f.path}`;
      const checked = new Map<string, { file: VerifiedFile; bytes: Buffer }>();
      for (const f of [
        ...publicHere.map((f) => ({ ...f, abs: join(targetDir, f.path) })),
        ...privateHere,
      ]) {
        const v = verifyFile({ path: f.path, abs: f.abs, sha256: f.sha256 });
        if (v !== undefined) checked.set(key(f), v);
      }
      const differ = [
        ...publicHere.filter(
          (f) =>
            f.matches === false ||
            f.sha256 === "" ||
            indexed.get(f.path) !== f.sha256 ||
            !checked.has(key(f)),
        ),
        ...privateHere.filter((f) => !checked.has(key(f))),
      ].map((f) => f.path);
      if (differ.length > 0) {
        throw new StorageError(
          "storage_checksum",
          `refused: bytes differ from the recorded sha256, or no sha256 is recorded (a public file needs Git LFS's pointer staged): ${differ.join(", ")}`,
          differ,
        );
      }
      const publicChecked = publicHere.map((f) => checked.get(key(f))!);
      const privateChecked = privateHere.map((f) => checked.get(key(f))!.file);
      if (privateChecked.length > 0)
        await requireStoreCopies(settings, stateDir, targetDir, privateChecked, ctx.env);
      const evict: LfsEvictFile[] = publicChecked.map(({ file, bytes }) => ({
        rel: file.path,
        oid: file.sha256,
        bytes,
      }));
      await lfsEnsureHeld(targetDir, evict, settings.lfs?.access ?? "read-write");
      const done = evictVerified(targetDir, stateDir, publicChecked, privateChecked);
      const evicted = done.evicted;
      const skipped = [
        ...publicFiles.filter((f) => f.state !== "hydrated").map((f) => f.path),
        ...privateFiles.filter((f) => !privateHere.includes(f)).map((f) => f.path),
        ...done.skipped,
      ];
      return {
        exitCode: 0,
        fields: { evicted, skipped },
        human: `evicted ${evicted.length} file(s), skipped ${skipped.length}`,
      };
    } finally {
      lock.release();
    }
  },
});
