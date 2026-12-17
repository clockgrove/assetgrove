/**
 * Sends this process's requests through the proxy the environment names, once it is allowed
 * (#1139). Node's global `fetch`, which every adapter and SDK here calls (the `ai` SDK, the
 * @ai-sdk/* providers, Tripo, Stability, ElevenLabs and a pack's guarded `fetch`), reads neither
 * `HTTPS_PROXY` nor `HTTP_PROXY` unless `NODE_USE_ENV_PROXY` was set when Node started. So
 * Assetgrove installs undici's `EnvHttpProxyAgent` as the global dispatcher, which that `fetch`
 * uses, with the values `proxyRoute` checked; the proxy's certificate is Node's own
 * `NODE_EXTRA_CA_CERTS`. undici is imported only when a route is set.
 */
import type { Dispatcher } from "undici";
import type { ProxyRoute } from "../env.ts";

/**
 * `fetch` without the `Authorization` header, for a provider whose entry has `keyAttached`: the
 * platform's proxy adds the key after the request leaves this process. An SDK that insists on a
 * key is given a stand-in, which this strips from every request.
 */
export const withoutAuthorization: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.delete("authorization");
  return fetch(input, { ...init, headers });
};

let undici: typeof import("undici") | undefined;
/** The dispatcher in place before the first route: what a cleared route puts back. */
let direct: Dispatcher | undefined;
/** The route in place, as JSON; undefined while requests go direct. */
let current: string | undefined;

/**
 * Makes `route` the path of every later `fetch` in this process: through its proxy, or direct when
 * it is undefined. Called for each command and each MCP tool call with the route its settings and
 * environment allow (src/commands/context.ts), so a proxy allowed after the server started is used
 * from the next call on, and one no longer allowed is dropped.
 */
export async function routeRequests(route: ProxyRoute | undefined): Promise<void> {
  const key = route === undefined ? undefined : JSON.stringify(route);
  if (key === current) return;
  if (route === undefined) {
    undici!.setGlobalDispatcher(direct!);
  } else {
    undici ??= await import("undici");
    direct ??= undici.getGlobalDispatcher();
    undici.setGlobalDispatcher(new undici.EnvHttpProxyAgent(route));
  }
  current = key;
}
