import { createRequire } from "node:module";
import {
  azAdapter,
  type CredentialAnswer,
  DEFAULT_IDLE_TIMEOUT_MS,
  SDK_PACKAGES,
  type StoreAdapter,
  StoreError,
  type StoreErrorKind,
} from "@clockgrove/grovestore";

// Resolved on use, not at load: a program that bundles Assetgrove may have no such package.
const sdk = (name: string) => createRequire(import.meta.resolve("@clockgrove/grovestore"))(name);

function deletionClient(uri: URL, answer: CredentialAnswer | undefined) {
  const { ContainerClient, StorageSharedKeyCredential } = sdk(SDK_PACKAGES.az.base[0].name);
  const [, container, ...parts] = uri.pathname.replace(/\/+$/, "").split("/");
  const url = new URL(`https://${uri.hostname}.blob.core.windows.net/${container}`);
  let credential;
  if (answer?.kind === "sas") {
    url.search = answer.token;
    for (const key of url.searchParams.keys()) {
      if (["snapshot", "versionid"].includes(key.toLowerCase())) throw new Error();
    }
  } else if (answer?.kind === "accountKey") {
    credential = new StorageSharedKeyCredential(uri.hostname, answer.accountKey);
  } else if (answer?.kind === "identity") {
    credential = new (sdk(SDK_PACKAGES.az.identity.name).DefaultAzureCredential)();
  } else throw new Error();
  const client = new ContainerClient(url.href, credential);
  const prefix = [...parts.map(decodeURIComponent), "sha256"].join("/");
  return (hash: string) => client.getBlockBlobClient(`${prefix}/${hash}`);
}

// GroveStore includes snapshots in removeIf, but its listings and our confirmations omit them.
export const azureAdapter: StoreAdapter = {
  scheme: "az",
  async open(uri, context) {
    let answer: CredentialAnswer | undefined;
    const backend = await azAdapter.open(uri, {
      ...context,
      async credential(request) {
        answer = await context.credential(request);
        return answer;
      },
    });
    let blob: ReturnType<typeof deletionClient> | undefined;
    backend.removeIf = async (hash, condition, { signal } = {}) => {
      const details = { store: uri.href, operation: "remove" };
      const failure = (kind: StoreErrorKind) =>
        new StoreError(kind, `Cannot remove Azure blob in ${uri.href}`, { details });
      const { expiresAt, auth } = await backend.describe();
      if (auth !== "identity" && expiresAt && expiresAt.getTime() <= Date.now())
        throw failure("expired");
      try {
        blob ??= deletionClient(uri, answer);
        const target = blob(hash);
        const timeout = AbortSignal.timeout(context.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS);
        const abortSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
        const { etag, lastModified } = await target.getProperties({ abortSignal });
        const modifiedAt = lastModified?.getTime();
        if (!Number.isFinite(modifiedAt) || typeof etag !== "string" || !/^"[^"]+"$/.test(etag))
          throw failure("unavailable");
        if ("unchangedSince" in condition) {
          const previous = condition.unchangedSince;
          if (
            previous.etag !== etag ||
            previous.modifiedAt !== modifiedAt ||
            previous.generation !== undefined
          )
            return { status: "kept", reason: "changed" };
        } else if (modifiedAt > condition.notWrittenAfter)
          return { status: "kept", reason: "newer" };
        // Omitting deleteSnapshots makes Azure refuse even a snapshot created after the HEAD.
        await target.delete({ abortSignal, conditions: { ifMatch: etag } });
        return { status: "removed" };
      } catch (error) {
        signal?.throwIfAborted();
        const status = (error as { statusCode?: number })?.statusCode;
        if (status === 404) return { status: "kept", reason: "missing" };
        if (status === 412) return { status: "kept", reason: "changed" };
        if (status === 403 || status === 409) throw failure("forbidden");
        throw failure(status === 401 ? "unauthenticated" : "unavailable");
      }
    };
    return backend;
  },
};
