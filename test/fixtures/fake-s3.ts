import { Readable } from "node:stream";

// Built at run time: a tracked file holding the value would trip the tracked-key guard.
export const SECRET = ["synthetic", "secret", "value"].join("-");
export const R2 = "s3://bucket/media?endpoint=https://acct.r2.cloudflarestorage.test&region=auto";
/** The variables a `keys` store names for its id and secret. */
export const KEYS = { id: "S3_ID", secret: "S3_SECRET" };

/** What a fake key needs or is refused: a session token, expiry, operations. */
export interface FakeKey {
  sessionToken?: string;
  expired?: boolean;
  forbid?: string[];
  /** Full bucket/key names protected against deletion. */
  forbidDelete?: string[];
  /** The bucket does not exist: every object call answers NoSuchBucket. */
  noBucket?: boolean;
}

/**
 * An in-process S3 for the SDK's `requestHandler`: objects by `bucket/key`, STS identity, and per-key
 * session token, expiry and forbidden operations. No signature is checked; requests are recorded.
 */
export function fakeS3(keys: Record<string, FakeKey> = {}, options: { versioned?: boolean } = {}) {
  const versions = new Map<string, Buffer[]>();
  const objects = new Map<string, Buffer>();
  const requests: Array<{ host: string; operation: string; headers: Record<string, string> }> = [];
  // biome-ignore lint/suspicious/noExplicitAny: the SDK's HttpRequest
  const handle = async ({ method, hostname, path, query, headers, body }: Record<string, any>) => {
    const answer = (statusCode: number, text = "", extra = {}) => ({
      response: {
        statusCode,
        headers: { "content-length": String(Buffer.byteLength(text)), ...extra },
        body: Readable.from([Buffer.from(text)]),
      },
    });
    const refuse = (status: number, code: string) =>
      answer(status, `<Error><Code>${code}</Code></Error>`);
    const sts = hostname.startsWith("sts.");
    const operation = sts
      ? "GetCallerIdentity"
      : "list-type" in query
        ? "ListObjectsV2"
        : "versioning" in query
          ? "GetBucketVersioning"
          : `${method[0]}${method.slice(1).toLowerCase()}Object`;
    requests.push({ host: hostname, operation, headers });
    const id = /Credential=([^/]+)\//.exec(headers["authorization"] ?? "")?.[1] ?? "";
    const key = keys[id];
    if (key === undefined) return refuse(403, "InvalidAccessKeyId");
    if (key.expired) return refuse(400, "ExpiredToken");
    if (key.sessionToken !== undefined && headers["x-amz-security-token"] !== key.sessionToken)
      return refuse(403, "InvalidAccessKeyId");
    if (key.forbid?.includes(operation)) return refuse(403, "AccessDenied");
    if (sts) return answer(200, `<Arn>arn:aws:iam::1:user/${id}</Arn>`);
    if (key.noBucket) return refuse(404, "NoSuchBucket");
    const parts = decodeURIComponent(path).split("/").slice(1);
    const host = hostname.split(".");
    const bucket = host.length > 3 && host[1] !== "s3" ? host[0]! : parts.shift()!;
    const name = `${bucket}/${parts.join("/")}`;
    if (operation === "GetBucketVersioning") {
      const status = options.versioned ? "<Status>Enabled</Status>" : "";
      return answer(200, `<VersioningConfiguration>${status}</VersioningConfiguration>`);
    }
    if (operation === "ListObjectsV2") {
      const prefix = `${bucket}/${query["prefix"] ?? ""}`;
      const items = [...objects.keys()]
        .filter((k) => k.startsWith(prefix))
        .map(
          (k) =>
            `<Contents><Key>${k.slice(bucket.length + 1)}</Key><LastModified>2020-01-01T00:00:00Z</LastModified><ETag>"fake"</ETag></Contents>`,
        );
      return answer(200, `<ListBucketResult>${items.join("")}</ListBucketResult>`);
    }
    if (operation === "PutObject") {
      const chunks: Buffer[] = [];
      const source = body instanceof Uint8Array ? [body] : (body as AsyncIterable<Uint8Array>);
      for await (const c of source) chunks.push(Buffer.from(c));
      objects.set(name, Buffer.concat(chunks));
      return answer(200, "", { etag: '"fake"' });
    }
    const object = objects.get(name);
    if (object === undefined)
      return operation === "HeadObject" ? answer(404) : refuse(404, "NoSuchKey");
    if (operation === "DeleteObject") {
      if (key.forbidDelete?.includes(name)) return refuse(403, "AccessDenied");
      if (headers["if-match"] !== '"fake"') return refuse(412, "PreconditionFailed");
      if (options.versioned && !("versionId" in query))
        versions.set(name, [...(versions.get(name) ?? []), object]);
      objects.delete(name);
      return answer(204);
    }
    const reply = answer(200, "", { "content-length": String(object.length) });
    if (operation === "GetObject") Object.assign(reply.response, { body: Readable.from([object]) });
    return reply;
  };
  return { objects, versions, requests, handle };
}
