import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { type KindRequest, gateOf, requireConfirmation } from "../confirm/index.ts";
import { formLines } from "../confirm/prompt.ts";
import { digestOf } from "../confirm/records.ts";
import { InputError } from "../errors.ts";
import { PROFILE_PATH } from "../init.ts";
import { loadProfile } from "../inputs.ts";
import { readLibrary } from "../library/maintain.ts";
import { libraryOriginSchema } from "../origin.ts";
import {
  EMPTY_STORAGE,
  StorageError,
  defaultLevel,
  readStorageField,
  resolveStore,
  storeErrorOf,
  storeNameOf,
  storeScheme,
  stricter,
} from "../storage.ts";
import { withStateLock } from "../storage-cache.ts";
import { checkStoreEnvironment } from "./context.ts";
import { defineCommand, type RunContext } from "./types.ts";

interface ShareArgs {
  asset?: string;
  target?: string;
  profile?: string;
  until?: string;
  list?: boolean;
}

// GroveStore's S3/R2 describe probes the bucket. Reject overlong requests even before that.
const S3_MAX_SECONDS = 604800;

function remaining(until: string) {
  const ms = Date.parse(until) - Date.now();
  if (ms < 1000) throw new InputError("--until must be at least one second in the future");
  if (ms > S3_MAX_SECONDS * 1000)
    throw new InputError(`--until exceeds the S3/R2 limit of ${S3_MAX_SECONDS} seconds (7 days)`);
  return Math.floor(ms / 1000);
}

function unsupported(store: string): never {
  throw new StorageError("storage_failed", `share is unsupported by ${store}`, [], {
    store,
    operation: "share",
  });
}

export async function sharePlan(args: ShareArgs, ctx: RunContext) {
  const { asset } = args;
  if (!asset) throw new InputError("missing the asset id");
  const expiry = z.iso.datetime({ offset: true }).safeParse(args.until);
  if (!expiry.success || !Number.isFinite(Date.parse(expiry.data)))
    throw new InputError("supply --until as an ISO timestamp with a time zone");
  const until = new Date(expiry.data).toISOString();
  const target = resolve(args.target ?? ".");
  const profile = resolve(args.profile ?? join(target, PROFILE_PATH));
  const state = await readLibrary((await loadProfile(profile)).value, target);
  const data = state.assets.find((a) => a.id === asset)?.card?.parsed.data;
  if (!data) throw new InputError(`no picked asset "${asset}" in the library`);
  const field = readStorageField(data["storage"]);
  const origin = libraryOriginSchema.safeParse(data["origin"]);
  const level = stricter(
    defaultLevel(origin.success ? origin.data : undefined),
    field?.level ?? "public",
  );
  if (level === "local") throw new InputError("local media cannot be shared");
  if (level === "public") unsupported("Git LFS");
  const file = field?.files?.find((f) => f.path === data["resource"]);
  const hash = (data["lock"] as { sha256?: unknown } | undefined)?.sha256;
  if (file?.size === undefined || file.sha256 !== hash)
    throw new InputError("sharing needs a recorded size and matching version lock");
  const settings = ctx.settings.storage ?? EMPTY_STORAGE;
  const resolved = resolveStore(settings, ctx.settings.stateDir, target, { env: ctx.env });
  const store = storeNameOf(settings)!;
  if (storeScheme(resolved.uri) !== "s3") unsupported(store);
  remaining(until);
  checkStoreEnvironment(ctx);
  const version = data["version"] ?? hash;
  const details = { asset, version, sha256: file.sha256, level, store, size: file.size, until };
  const body = { command: "storage share", target, profile, uri: resolved.uri, ...details };
  const facts = [
    `${asset}, version ${version}, ${file.size} bytes`,
    `Store ${store} (${resolved.uri})`,
    `Expires by ${until}`,
    "Anyone with this link can read the private media.",
  ];
  const request: KindRequest = {
    kind: "write",
    id: digestOf(body),
    body,
    details,
    facts,
    lines: facts,
    question: "Expose private media with a review link?",
    summary: `Expose private media to anyone with the link: ${asset} version ${version}, ${file.size} bytes from ${store} (${resolved.uri}) until ${until}`,
  };
  if (formLines(request).unshown.length)
    throw new InputError("the share details do not fit the confirmation form");
  return { request, details, resolved };
}

export const storageShareCommand = defineCommand<ShareArgs>({
  name: "storage share",
  tool: "storage_share",
  summary: "issue a review link to one asset version or list live links",
  details: `Give --until as an absolute ISO timestamp with a time zone. A person must confirm exposing
private media before the store signs a link. Returns the URL once and its actual expiry, which a
credential can shorten. --list shows local records of unexpired links without URLs.`,
  input: {
    type: "object",
    properties: {
      asset: { type: "string", description: "the asset id" },
      until: { type: "string", description: "requested expiry including time zone" },
      list: { type: "boolean", description: "show unexpired links without their URLs" },
      target: {
        type: "string",
        description: "the target directory holding the library",
        default: ".",
      },
      profile: { type: "string", description: "the target profile" },
    },
    additionalProperties: false,
  },
  positionals: [{ name: "asset" }],
  effect: { readOnly: false, spends: "never", writes: "state" },
  confirm: "write",
  personOnly: true,
  async run(args, ctx) {
    const { stateDir } = ctx.settings;
    const path = join(stateDir, "storage", "shares.jsonl");
    if (args.list) {
      if (args.asset !== undefined || args.until !== undefined)
        throw new InputError("--list takes neither an asset nor --until");
      const text = withStateLock(stateDir, () =>
        existsSync(path) ? readFileSync(path, "utf8") : "",
      );
      const links = text
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((link) => Date.parse(link.expiresAt) > Date.now());
      return {
        exitCode: 0,
        fields: { links },
        human:
          links
            .map(
              (link) =>
                `${link.asset} version ${link.version} on ${link.store} until ${link.expiresAt}`,
            )
            .join("\n") || "No live links",
      };
    }
    const { request, details, resolved } = await sharePlan(args, ctx);
    await requireConfirmation(request, gateOf(ctx), { person: true, undelegated: true });
    // GroveStore checks the object before signing the relative lifetime. Bound the
    // credential for this operation so a slow check cannot extend the confirmed deadline.
    const deadline = new Date(details.until);
    let credentialLimited = false;
    const { store } = await resolved.open({
      limitCredentialExpiry(expiry) {
        const limit = expiry && expiry < deadline ? expiry : deadline;
        credentialLimited = limit < deadline;
        return limit;
      },
    });
    if (!store.share) unsupported(details.store);
    const link = await store
      .share(details.sha256, { expiresInS: remaining(details.until) })
      .catch((error) => {
        throw storeErrorOf(error);
      });
    const limitedBy = credentialLimited ? link.limitedBy : undefined;
    const record = {
      ...details,
      issuedAt: new Date().toISOString(),
      expiresAt: link.expiresAt.toISOString(),
      ...(limitedBy && { limitedBy }),
    };
    withStateLock(stateDir, () =>
      appendFileSync(path, JSON.stringify(record) + "\n", { mode: 0o600 }),
    );
    return {
      exitCode: 0,
      fields: { ...record, url: link.url },
      human: `${link.url}\nExpires ${record.expiresAt}${limitedBy ? " (credential expires sooner)" : ""}`,
    };
  },
});
