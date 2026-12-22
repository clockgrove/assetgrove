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
import { currentVersion, versionNumber } from "../library/review.ts";
import { libraryOriginSchema } from "../origin.ts";
import { PlanChangedError } from "../planning.ts";
import { acquireLibraryLock } from "../runs/lock.ts";
import {
  EMPTY_STORAGE,
  StorageError,
  credentialSourceOf,
  defaultLevel,
  readStorageField,
  requireSasPermissions,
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
const MAX_SECONDS = 604800;

function remaining(until: string, maxSeconds = MAX_SECONDS) {
  const ms = Date.parse(until) - Date.now();
  if (ms < 1000) throw new InputError("--until must be at least one second in the future");
  if (ms > maxSeconds * 1000)
    throw new InputError(`--until exceeds the share limit of ${maxSeconds} seconds`);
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
  const entry = state.assets.find((a) => a.id === asset);
  const data = entry?.card?.parsed.data;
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
  const review = entry?.review?.record;
  if (!review || currentVersion(review)?.sha256 !== file.sha256)
    throw new InputError("the version lock does not match the current review record");
  const version = versionNumber(review, file.sha256);
  if (version === undefined || data["version"] !== version)
    throw new InputError("the card version does not match the review record");
  const settings = ctx.settings.storage ?? EMPTY_STORAGE;
  const resolved = resolveStore(settings, ctx.settings.stateDir, target, { env: ctx.env });
  const store = storeNameOf(settings)!;
  const scheme = storeScheme(resolved.uri);
  if (scheme !== "s3" && scheme !== "az" && scheme !== "gs") unsupported(store);
  requireSasPermissions(settings, ["share"], ctx.env);
  const relativeExpiry =
    (scheme === "gs" || scheme === "az") && credentialSourceOf(settings).kind === "identity";
  remaining(until, scheme === "gs" && relativeExpiry ? 43200 : MAX_SECONDS);
  checkStoreEnvironment(ctx);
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
  return { request, details, resolved, relativeExpiry, root: state.config.root };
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
    const { request, root } = await sharePlan(args, ctx);
    const gate = gateOf(ctx);
    // Leave an oversized disclosure pending for the terminal instead of asking a partial form.
    if (gate.prompt?.method === "elicitation" && formLines(request).unshown.length)
      delete gate.prompt;
    await requireConfirmation(request, gate, { person: true, undelegated: true });
    const lock = acquireLibraryLock(root, stateDir);
    try {
      const {
        request: current,
        details,
        resolved,
        relativeExpiry,
        root: currentRoot,
      } = await sharePlan(args, ctx);
      if (currentRoot !== root || current.id !== request.id)
        throw new PlanChangedError("the share details changed during confirmation");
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
      const share = store.share.bind(store);
      const sign = (expiresInS: number) =>
        share(details.sha256, { expiresInS }).catch((error) => {
          throw storeErrorOf(error);
        });
      const started = Date.now();
      let link = await sign(remaining(details.until));
      if (relativeExpiry && link.expiresAt > deadline) {
        // Identity signers start the lifetime after lookup. Budget the observed delay
        // for one more lookup and still check the actual expiry before disclosure.
        const now = Date.now();
        const shorter = Math.floor((deadline.getTime() - now - (now - started)) / 1000);
        if (shorter > 0) link = await sign(shorter);
      }
      if (link.expiresAt > deadline)
        throw new StorageError("storage_failed", "Cannot share beyond the confirmed expiry", [], {
          store: details.store,
          operation: "share",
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
    } finally {
      lock.release();
    }
  },
});
