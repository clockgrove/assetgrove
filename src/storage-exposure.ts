/** A single unsigned HEAD. An inconclusive probe is never evidence of exposure. */
export async function exposedObject(uri: string, hash: string): Promise<boolean> {
  try {
    const url = new URL(uri);
    const signal = AbortSignal.timeout(5000);
    if (url.protocol === "https:") {
      url.pathname = url.pathname.replace(/\/+$/, "") + "/sha256/" + hash;
      return (await fetch(url, { method: "HEAD", redirect: "error", signal })).status === 200;
    }
    if (url.protocol !== "s3:") return false;
    const { S3Client, HeadObjectCommand } = await import("@aws-sdk/client-s3");
    const endpoint = url.searchParams.get("endpoint");
    const style = url.searchParams.get("forcePathStyle");
    const prefix = decodeURIComponent(url.pathname.replace(/^\/+|\/+$/g, ""));
    const client = new S3Client({
      region: url.searchParams.get("region") || (endpoint ? "auto" : "us-east-1"),
      ...(endpoint && { endpoint }),
      ...(style !== null && { forcePathStyle: style === "true" }),
      maxAttempts: 1,
      // Bypass ambient credential discovery and leave the SDK's resolved request unsigned.
      credentials: { accessKeyId: "", secretAccessKey: "" },
      signer: { sign: async (request) => request },
    });
    try {
      const command = new HeadObjectCommand({
        Bucket: url.host,
        Key: (prefix ? prefix + "/" : "") + "sha256/" + hash,
      });
      const result = await client.send(command, { abortSignal: signal });
      return result.$metadata.httpStatusCode === 200;
    } finally {
      client.destroy();
    }
  } catch {
    return false;
  }
}
