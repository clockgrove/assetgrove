import { join } from "node:path";
import { developmentSigner } from "../../src/credentials.ts";
import { stateDir, writeSettings } from "./env.ts";

export async function useSigning(overrides: Parameters<typeof writeSettings>[0] = {}) {
  const root = join(stateDir, "test-keys");
  const signer = await developmentSigner(root);
  writeSettings({
    ...overrides,
    contentCredentials: {
      certificate: join(root, "content-credentials", "chain.pem"),
      privateKey: join(root, "content-credentials", "signer.key"),
    },
  });
  return signer;
}
