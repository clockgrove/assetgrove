/**
 * Where each configured operation's data goes (design section 13): the provider and host its route
 * calls, the model vendor behind a gateway route, and the terms recorded for it; and, per provider
 * (`providerFacts`), the account it needs, whether its key is seen and what its routes carry. init
 * and doctor show it; the terms are recorded, not a licence.
 */
import { SettingsError, keyValue, type Env } from "./env.ts";
import {
  adapterOf,
  CORE_ADAPTERS,
  createProvider,
  createProviders,
  type ConfiguredProvider,
  type ProviderAdapter,
} from "./providers/adapter.ts";
import { limitProviderIds, suggestRoutes, type RouteSuggestion } from "./providers/set.ts";
import {
  knownOperations,
  OPERATION_SENDS,
  resolveRoute,
  RouteAmbiguousError,
  RouteUnavailableError,
  SENT_KINDS,
  type SentKind,
} from "./routes.ts";
import type { Settings } from "./settings.ts";
import { accountIdVariable, isLoopback } from "./settings.ts";

export interface RouteDataFlow {
  operation: string;
  providerId: string;
  /** The host its calls reach; null for a provider that reaches none (the scripted one). */
  host: string | null;
  /** The model vendor behind a gateway route (the model id's prefix); null for a direct route. */
  upstream: string | null;
  /** The provider terms recorded for its (provider, model) pair; null when none are. */
  providerTerms: string | null;
  /** `local` when its data stays on this machine; null when no retention is recorded. */
  retention: "local" | null;
}

/**
 * The model vendor behind a route of an adapter that `routesUpstream` (a gateway): the model id's
 * prefix. Null for a direct route.
 */
export function upstreamOf(
  adapter: Pick<ProviderAdapter, "routesUpstream">,
  model: string,
): string | null {
  const slash = model.indexOf("/");
  return adapter.routesUpstream === true && slash > 0 ? model.slice(0, slash) : null;
}

type FlowSettings = Pick<Settings, "providers" | "roles" | "routes" | "path"> & {
  promptPolicy?: Pick<Settings["promptPolicy"], "cuts">;
};

interface FlowOptions {
  env?: Env;
  adapters?: readonly ProviderAdapter[];
  /** Core's operation roles plus the loaded kinds' (`ExtensionRegistry.operations`). */
  operations?: Readonly<Record<string, string>>;
}

/**
 * One entry per operation the settings route (an operation no configured provider serves, or
 * that several could and none is chosen, is left out), in the role table's order. Makes no call and reads no key.
 */
export function routeDataFlows(settings: FlowSettings, options: FlowOptions = {}): RouteDataFlow[] {
  const configured = createProviders(settings, {
    env: options.env ?? {},
    ...(options.adapters && { adapters: options.adapters }),
  });
  return flowsOf(settings, configured, options.operations);
}

function flowsOf(
  settings: FlowSettings,
  configured: ConfiguredProvider[],
  operations: Readonly<Record<string, string>> | undefined,
): RouteDataFlow[] {
  const flows: RouteDataFlow[] = [];
  for (const operation of knownOperations(settings, operations)) {
    let route;
    try {
      route = resolveRoute(settings, operation, configured, operations);
    } catch (error) {
      if (error instanceof RouteUnavailableError || error instanceof RouteAmbiguousError) continue;
      throw error;
    }
    const provider = configured.find((c) => c.id === route.provider)!;
    const host = provider.provider.billing.hosts[0] ?? null;
    const hostname = host === null ? null : new URL(`http://${host}`).hostname;
    flows.push({
      operation,
      providerId: provider.id,
      host,
      upstream: upstreamOf(provider.adapter, route.model),
      providerTerms: route.providerTerms ?? null,
      retention: hostname === null || isLoopback(hostname) ? "local" : null,
    });
  }
  return flows;
}

/** One provider's key: the variable, and whether this process sees it. Never the value. */
export interface ProviderKey {
  /** The id `settings change` takes as its provider: the settings entry's, else the adapter's. */
  providerId: string;
  adapter: string;
  /** Whether the settings hold its entry. False: `--providers` named it, or it is the default. */
  declared: boolean;
  /** Who the account is with; null when the adapter records none. */
  vendor: string | null;
  /** The variable its key is read from; null when it takes none. */
  keyEnv: string | null;
  /** Whether this process sees a value in `keyEnv`. */
  keySeen: boolean;
  accountIdEnv?: string;
  accountIdSeen?: boolean;
  /** The entry's `keyAttached`: the platform attaches the key to each request, and none is read. */
  keyAttached: boolean;
  /** Where an account is opened; null when the vendor documents no page of its own, or none is recorded. */
  signUpUrl: string | null;
  /** Where a key is made; null when none is recorded. */
  keyUrl: string | null;
  /** The limits the vendor enforces, for `settings change --limit-kind`; null when none is recorded. */
  limitKinds: string[] | null;
}

/** keys and doctor report each variable separately, while routing still sees one provider. */
export function credentialRows(provider: ProviderKey): ProviderKey[] {
  return provider.accountIdEnv === undefined
    ? [provider]
    : [
        provider,
        {
          ...provider,
          keyEnv: provider.accountIdEnv,
          keySeen: provider.accountIdSeen === true,
          keyAttached: false,
        },
      ];
}

/** One provider the project uses or will use: its account and key, and what its routes carry. */
export interface ProviderFacts extends ProviderKey {
  /** The host its calls reach; null when it reaches none, or its endpoint is not set yet. */
  host: string | null;
  /**
   * Every host its calls reach: `host` first, then the hosts results are downloaded from (Tripo's
   * model storage), which a cloud environment's network access must allow too.
   */
  hosts: string[];
  /** The model vendors behind its routes (a gateway's); none when it serves its own models. */
  upstreams: string[];
  /**
   * Per kind of `SENT_KINDS`, the operations routed to it whose calls can carry that kind beside
   * their text. An empty list: no route to it carries the kind.
   */
  receives: Record<SentKind, string[]>;
  /** The operations routed to it that `OPERATION_SENDS` does not cover: what they carry is not declared. */
  undeclaredOperations: string[];
  /** Its routes; for an entry not `declared`, the ones it serves once its limit is confirmed. */
  routes: Array<Omit<RouteDataFlow, "providerId" | "host">>;
}

interface FactOptions extends FlowOptions {
  /** The adapters init's or doctor's `--providers` names. */
  asked?: readonly string[];
}

/**
 * The key of every provider `settings change` takes (`limitProviderIds`): each entry of the
 * settings, each core adapter `asked` names that no entry uses, and with neither the gateway.
 * Reads whether each key variable is set (`options.env`, else the process's), never its value.
 */
export function providerKeys(
  settings: Pick<Settings, "providers">,
  options: Pick<FactOptions, "asked" | "env" | "adapters"> & {
    /**
     * Also each loaded pack adapter `asked` names that no entry uses (doctor, keys): its key is
     * asked and reported before its entry exists. A settings change limit cannot create one.
     */
    packs?: boolean;
  } = {},
): ProviderKey[] {
  const adapters = options.adapters ?? CORE_ADAPTERS;
  const ids = limitProviderIds(settings, options.asked ?? [], adapters);
  if (options.packs) {
    const used = new Set(
      Object.entries(settings.providers).map(([id, entry]) => adapterOf(id, entry, adapters)?.id),
    );
    for (const id of options.asked ?? [])
      if (!ids.includes(id) && !used.has(id) && adapters.some((a) => a.id === id)) ids.push(id);
  }
  return ids.map((id) => {
    const entry = settings.providers[id];
    const adapter = adapterOf(id, entry ?? {}, adapters);
    const keyEnv = entry?.keyEnv ?? adapter?.defaultKeyEnv ?? null;
    const account = adapter?.account;
    const accountIdEnv = accountIdVariable(id, entry ?? {});
    return {
      providerId: id,
      adapter: adapter?.id ?? entry?.adapter ?? id,
      declared: entry !== undefined,
      vendor: account?.vendor ?? null,
      keyEnv,
      ...(accountIdEnv !== undefined && {
        accountIdEnv,
        accountIdSeen: !!keyValue(accountIdEnv, options.env),
      }),
      keySeen: keyEnv !== null && (keyValue(keyEnv, options.env) ?? "") !== "",
      keyAttached: entry?.keyAttached === true,
      signUpUrl: account?.signUpUrl ?? null,
      keyUrl: account?.keyUrl ?? null,
      limitKinds: account ? [...account.limitKinds] : null,
    };
  });
}

/**
 * The providers `providerKeys` lists, each made with its entry, or an empty one where the settings
 * hold none yet; one that cannot be made without its entry (an endpoint the settings must name)
 * is left out. With them, the `roles` and `routes` entries the settings need (`suggestRoutes`):
 * an operation several could serve goes to the first `asked` names, then the first of the rest.
 */
function projected(settings: FlowSettings, options: FactOptions) {
  const adapters = options.adapters ?? CORE_ADAPTERS;
  const keys = providerKeys(settings, options);
  const configured = keys.flatMap(({ providerId }) => {
    try {
      return [
        createProvider(providerId, settings.providers[providerId] ?? {}, {
          env: {},
          adapters,
          path: settings.path,
        }),
      ];
    } catch (error) {
      if (error instanceof SettingsError && settings.providers[providerId] === undefined) return [];
      throw error;
    }
  });
  const prefer = [
    ...(options.asked ?? []).flatMap((id) => keys.filter((k) => k.adapter === id)),
    ...keys,
  ].map((k) => k.providerId);
  const suggested = suggestRoutes(settings, configured, prefer, options.operations);
  return { keys, configured, suggested };
}

/**
 * What the settings must add so that each operation has one provider, once every provider of
 * `providerKeys` has its entry: `{}` twice when they need nothing. Makes no call.
 */
export function suggestedRoutes(
  settings: FlowSettings,
  options: FactOptions = {},
): RouteSuggestion {
  return projected(settings, options).suggested;
}

/**
 * `providerKeys`, each with its host and what its routes carry. A provider with no entry yet is
 * routed as one with an empty entry, and an operation several could serve as `suggestedRoutes`
 * sends it, so the list says what each serves before any settings file exists. Makes no call.
 */
export function providerFacts(settings: FlowSettings, options: FactOptions = {}): ProviderFacts[] {
  const { keys, configured, suggested } = projected(settings, options);
  const flows = flowsOf(
    {
      ...settings,
      roles: { ...settings.roles, ...suggested.roles },
      routes: { ...settings.routes, ...suggested.routes },
    },
    configured,
    options.operations,
  );
  return keys.map((key) => {
    const own = flows.filter((f) => f.providerId === key.providerId);
    const made = configured.find((c) => c.id === key.providerId);
    const receives = Object.fromEntries(
      Object.keys(SENT_KINDS).map((kind) => [
        kind,
        own
          .filter((f) => OPERATION_SENDS[f.operation]?.includes(kind as SentKind))
          .map((f) => f.operation),
      ]),
    ) as Record<SentKind, string[]>;
    return {
      ...key,
      host: made?.provider.billing.hosts[0] ?? null,
      hosts: [...(made?.provider.billing.hosts ?? [])],
      upstreams: [...new Set(own.flatMap((f) => (f.upstream === null ? [] : [f.upstream])))],
      receives,
      undeclaredOperations: own
        .filter((f) => OPERATION_SENDS[f.operation] === undefined)
        .map((f) => f.operation),
      routes: own.map(({ providerId: _, host: __, ...flow }) => flow),
    };
  });
}
