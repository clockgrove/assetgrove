import { Readable } from "node:stream";

/** What a fake key needs or is refused: a session token, expiry, operations. */
export interface FakeKey {
  sessionToken?: string;
  expired?: boolean;
  forbid?: string[];
}

interface Request {
  method: string;
  hostname: string;
  path: string;
  query: Record<string, string | undefined>;
  headers: Record<string, string>;
  body?: unknown;
}

const VERBS: Record<string, string> = {
  PUT: "PutObject",
  HEAD: "HeadObject",
  GET: "GetObject",
  DELETE: "DeleteObject",
};

/** An aws-chunked body (the SDK's streamed checksum framing) as its payload bytes. */
function unchunk(bytes: Buffer): Buffer {
  const out: Buffer[] = [];
  for (let at = 0; ; ) {
    const eol = bytes.indexOf("\r\n", at);
    const size = Number.parseInt(bytes.subarray(at, eol).toString(), 16);
    if (size === 0) return Buffer.concat(out);
    out.push(bytes.subarray(eol + 2, eol + 2 + size));
    at = eol + 4 + size;
  }
}

/**
 * An in-process S3 for the SDK's `requestHandler`: Put (with `if-none-match: *`), Head, Get, List,
 * Delete, GetBucketVersioning and STS GetCallerIdentity over objects by `bucket/key`. A request
 * needs a known key id in its Authorization header, and that key's session token. No signature is
 * checked. Every request is recorded.
 */
export class FakeS3 {
  readonly objects = new Map<string, Buffer>();
  readonly requests: Array<{
    method: string;
    host: string;
    operation: string;
    headers: Record<string, string>;
  }> = [];
  readonly keys: Record<string, FakeKey>;

  constructor(keys: Record<string, FakeKey> = {}) {
    this.keys = keys;
  }

  async handle(request: Request): Promise<{ response: object }> {
    const { headers, query } = request;
    const answer = (statusCode: number, body = "", extra = {}) => ({
      response: {
        statusCode,
        headers: { "content-length": String(Buffer.byteLength(body)), ...extra },
        body: Readable.from([Buffer.from(body)]),
      },
    });
    const refuse = (statusCode: number, code: string) =>
      answer(statusCode, `<Error><Code>${code}</Code></Error>`);
    const sts = request.hostname.startsWith("sts.");
    const operation = sts
      ? "GetCallerIdentity"
      : query["list-type"] !== undefined
        ? "ListObjectsV2"
        : query["versioning"] !== undefined
          ? "GetBucketVersioning"
          : (VERBS[request.method] ?? request.method);
    this.requests.push({ method: request.method, host: request.hostname, operation, headers });
    const id = /Credential=([^/]+)\//.exec(headers["authorization"] ?? "")?.[1] ?? "";
    const key = this.keys[id];
    if (key === undefined) return refuse(403, "InvalidAccessKeyId");
    if (key.expired) return refuse(400, "ExpiredToken");
    if (key.sessionToken !== undefined && headers["x-amz-security-token"] !== key.sessionToken) {
      return refuse(403, "InvalidAccessKeyId");
    }
    if (key.forbid?.includes(operation)) return refuse(403, "AccessDenied");
    if (sts) return answer(200, `<Arn>arn:aws:iam::1:user/${id}</Arn>`);
    const parts = decodeURIComponent(request.path).split("/").slice(1);
    const host = request.hostname.split(".");
    const bucket = host.length > 3 && host[1] !== "s3" ? host[0]! : parts.shift()!;
    const name = `${bucket}/${parts.join("/")}`;
    if (operation === "GetBucketVersioning") return answer(200, "<VersioningConfiguration/>");
    if (operation === "ListObjectsV2") {
      const prefix = `${bucket}/${query["prefix"] ?? ""}`;
      const keys = [...this.objects.keys()].filter((k) => k.startsWith(prefix));
      const items = keys.map(
        (k) => `<Contents><Key>${k.slice(bucket.length + 1)}</Key></Contents>`,
      );
      return answer(200, `<ListBucketResult>${items.join("")}</ListBucketResult>`);
    }
    if (operation === "PutObject") {
      if (headers["if-none-match"] === "*" && this.objects.has(name)) {
        return refuse(412, "PreconditionFailed");
      }
      const raw = request.body;
      const chunks = raw instanceof Uint8Array ? [Buffer.from(raw)] : [];
      if (!chunks.length)
        for await (const c of raw as AsyncIterable<Uint8Array>) chunks.push(Buffer.from(c));
      const bytes = Buffer.concat(chunks);
      this.objects.set(
        name,
        String(headers["content-encoding"]).includes("aws-chunked") ? unchunk(bytes) : bytes,
      );
      return answer(200, "", { etag: '"fake"' });
    }
    if (operation === "DeleteObject") {
      this.objects.delete(name);
      return answer(204);
    }
    const object = this.objects.get(name);
    if (object === undefined)
      return operation === "HeadObject" ? answer(404) : refuse(404, "NoSuchKey");
    const reply = answer(200, "", { "content-length": String(object.length) });
    if (operation === "GetObject") Object.assign(reply.response, { body: Readable.from([object]) });
    return reply;
  }
}
