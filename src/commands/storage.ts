/**
 * `storage set`, `storage push` and `storage fetch` (docs/storage.md): an asset's storage
 * level made stricter, and a private asset's media copied to and from the store the developer
 * settings name.
 */
import { join, resolve } from "node:path";
import { InputError } from "../errors.ts";
import { PROFILE_PATH } from "../init.ts";
import { loadProfile } from "../inputs.ts";
import { machineFieldsOf, rewriteMachineFields, writeCard } from "../library/card.ts";
import { readLibrary } from "../library/maintain.ts";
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
import { pin, unpin } from "../storage-cache.ts";
import { storageStatus } from "../storage-status.ts";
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

/** A credential source as a line shows it: its kind and, for keys, each variable's name. */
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
of an entry of storage.stores, a GroveStore URI (file:, https:, s3: or git:) with an access of read or
read-write. Local assets are never copied. With private media and no store named it exits 2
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
  summary: "fetch and verify every private asset's media from the store",
  details: `For each private asset of the library of --target's profile, writes each file its card's
storage.files lists that is missing here, or here with other bytes, from the store (settings
storage.store: a Git address, or { "use": name } of storage.stores), after checking the store's copy
against the card's sha256. A copy that does not match exits 6 storage_checksum, a file the store lacks
exits 6 storage_missing, and either writes nothing; a store that refuses exits 2 storage_denied,
storage_unauthenticated or storage_expired, and one that fails storage_failed. Local assets are listed under local and not fetched: only the machine that made them has
them. Media to fetch with no store named exits 2 storage_unset, and into a repository the settings
call public exits 2 restricted_media_public, before anything is written. Returns store (as for storage push), objects (the path relative to the target, sha256 and size of
each file written), bytes written, fetched and present (paths relative to the target), and local.
--dry-run reads only local files and never opens the store: it returns dryRun true, the objects it
would write (with the size the card records, when it does), bytes the sum of those sizes (null when
a card records none for a file), and present.
No model call, no spend.`,
  input: LIBRARY_INPUT,
  effect: { readOnly: false, spends: "never", writes: "target" },
  async run(args, ctx) {
    const { targetDir, profile } = await openTarget(args);
    const settings = storageSettings(ctx);
    const assets = restricted(await readLibrary(profile, targetDir));
    const result = await fetchFromStore(
      () => resolveStore(settings, ctx.settings.stateDir, targetDir, { env: ctx.env }),
      assets.filter((a) => a.level === "private").flatMap((a) => a.files),
      (paths) => requireNotPublic(targetDir, settings, paths),
      ctx.settings.stateDir,
      { dryRun: args.dryRun === true },
    );
    const rel = (abs: string) => relPosix(targetDir, abs);
    const local = assets.filter((a) => a.level === "local").map((a) => a.id);
    const objects = result.objects.map(({ abs, ...o }) => ({ path: rel(abs), ...o }));
    const dry = args.dryRun === true;
    return {
      exitCode: 0,
      fields: {
        store: storeNameOf(settings),
        ...(dry && { dryRun: true }),
        objects,
        bytes: result.bytes,
        fetched: result.fetched.map(rel),
        present: result.present.map(rel),
        local,
      },
      human: `${dry ? "would fetch" : "fetched"} ${objects.length} file(s)${result.bytes === null ? "" : `, ${result.bytes} byte(s)`} from ${storeNameOf(settings) ?? "no store"}, ${result.present.length} already here`,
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
  details: `Opens the store settings storage.store names and asks it who it is acting as. Returns store (the storage.stores name, or the Git
address without any password), credentialSource (for keys, { kind, env } naming the variables of id,
secret and sessionToken, never their values; else { kind } local, git or none), uri
(any password in it removed), scheme, identity, auth (none, local, bearer, basic or key), access (the settings' read or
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
    const settings = storageSettings(ctx);
    const resolved = resolveStore(settings, ctx.settings.stateDir, resolve(args.target ?? "."), {
      env: ctx.env,
    });
    if (args.probeWrite === true && resolved.access === "read") {
      throw new StorageError(
        "storage_denied",
        `refused: the store ${resolved.uri} is declared "access": "read"`,
      );
    }
    const { store, uri, access, publish } = await resolved.open();
    let described: Awaited<ReturnType<typeof store.describe>>;
    try {
      described = await store.describe();
    } catch (error) {
      throw storeErrorOf(error);
    }
    const { scheme, identity, auth, versioning } = described;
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
        ...(versioning !== undefined && { versioning }),
        ...(probe !== undefined && { probe }),
      },
      human: [
        `store ${storeNameOf(settings) ?? ""} ${uri}`.replace("  ", " "),
        `identity ${identity}`,
        `credentials ${credentialWords(credentialSourceOf(settings))}`,
        `auth ${auth}`,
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

async function assetHashes(args: PinArgs, ctx: RunContext): Promise<string[]> {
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
    const pinned = await assetHashes(args, ctx);
    pin(ctx.settings.stateDir, pinned);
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
    const unpinned = await assetHashes(args, ctx);
    unpin(ctx.settings.stateDir, unpinned);
    return {
      exitCode: 0,
      fields: { asset: args.asset, unpinned },
      human: `${args.asset}: unpinned ${unpinned.length} object(s)`,
    };
  },
});
