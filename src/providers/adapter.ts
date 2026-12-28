import { TRIPO_GAME, TRIPO_P2 } from "../gateway/tripo-models.ts";
import { toolRunner, type ToolRunner, type ToolScope } from "../extension/tools.ts";
/**
 * Provider adapters (design section 11): each makes provider instances from a settings entry and
 * declares how their calls are billed (`billing`: where a cost comes from, whether it can be looked
 * up); whether they are paid is core's decision (`corePaid`). Core registers `vercel-ai-gateway`, `openrouter`, `cloudflare`, `anthropic`, `openai`,
 * `openai-compatible`, `tripo`, `stability`, `elevenlabs`, `codex-sound` and `scripted`. Each lists the operations it serves by default
 * (`defaultRoutes`, src/routes.ts).
 * An adapter reads its key from the entry's `keyEnv` or its default variable and passes `apiKey`
 * and `baseURL` to its SDK explicitly, so no `*_BASE_URL` variable ever applies.
 */
import { soundProvider, SOUND_HOSTS } from "../gateway/codex-sound.ts";
import { AUDIO_PARAMETERS } from "../audio-parameters.ts";
import type { AudioParameterName } from "../audio-parameters.ts";
import { CALL_PARAMETERS } from "../call-parameters.ts";
import type { CallParameterName } from "../call-parameters.ts";
import type { ZodType } from "zod";
import type { Env } from "../env.ts";
import { keyValue, SettingsError } from "../env.ts";
import { extensionOf, unavailableId } from "../extensions/errors.ts";
import type { Billing, CallKind, GenerationProvider } from "../gateway/provider.ts";
import { ANTHROPIC_BASE_URL, AnthropicProvider } from "../gateway/anthropic.ts";
import { OPENAI_BASE_URL, OpenAIProvider } from "../gateway/openai.ts";
import { OpenAICompatibleProvider } from "../gateway/openai-compatible.ts";
import { ScriptedProvider } from "../gateway/scripted.ts";
import type { Script } from "../gateway/scripted.ts";
import { ELEVENLABS_BASE_URL, ElevenLabsProvider } from "../gateway/elevenlabs.ts";
import {
  DEFAULT_USD_PER_CREDIT,
  STABILITY_BASE_URL,
  StabilityProvider,
} from "../gateway/stability.ts";
import { TRIPO_BASE_URL, TRIPO_DOWNLOAD_HOSTS, TripoProvider } from "../gateway/tripo.ts";
import { OPENROUTER_BASE_URL, OpenRouterProvider } from "../gateway/openrouter.ts";
import {
  CloudflareProvider,
  CLOUDFLARE_BASE_URL,
  CLOUDFLARE_DEFAULT_ROUTES,
  CLOUDFLARE_MODEL_ROUTES,
} from "../gateway/cloudflare.ts";
import { MEDIA_HOSTS } from "../gateway/cloudflare-media.ts";
import { VercelGateway } from "../gateway/vercel.ts";
import { MASKED_IMAGE_MODELS } from "../image-model.ts";
import {
  ANTHROPIC_DEFAULT_ROUTES,
  defaultRoutes,
  ELEVENLABS_DEFAULT_ROUTES,
  GATEWAY_DEFAULT_ROUTES,
  GATEWAY_MODEL_ROUTES,
  OPENAI_DEFAULT_ROUTES,
  OPENROUTER_DEFAULT_ROUTES,
  OPENROUTER_MODEL_ROUTES,
  STABILITY_DEFAULT_ROUTES,
  STABILITY_MODEL_ROUTES,
  TRIPO_DEFAULT_ROUTES,
} from "../routes.ts";
import type { Route } from "../routes.ts";
import { accountIdVariable, isLoopback, providerExtras } from "../settings.ts";
import { allowedHosts, guardedFetch } from "../extension/http.ts";
import type { LimitKind, ProviderSettings, Settings } from "../settings.ts";

export type Capability =
  | "image"
  | "edit"
  | "vision"
  | "decide"
  | "model"
  | "rig"
  | "animate"
  | "mask"
  | "audio"
  | "speech"
  | "video";

/** What an adapter is given to make one provider instance. */
export interface AdapterContext {
  stateDir?: string;
  run?: ToolRunner;
  providerId: string;
  apiKey?: string;
  accountId?: string;
  /** The variable the key is read from, named in errors when it is unset. */
  keyEnv?: string;
  /**
   * The entry's `keyAttached`: the platform keeps the key outside this process and attaches it to
   * each request leaving it (a Claude cloud environment's network secret), so the adapter sends none.
   */
  keyAttached?: boolean;
  baseURL?: string;
  settings: ProviderSettings;
  /**
   * The entry's fields beyond core's, parsed by the adapter's `providerSettingsSchema` (its
   * defaults filled); `{}` when it declares none. Core always sets it; optional in the type so a
   * hand-made context still compiles.
   */
  adapterSettings?: Record<string, unknown>;
  /** The scripted adapter's module (`--provider-script`); other adapters ignore it. */
  script?: Script;
  /**
   * A `fetch` that reaches only the adapter's `fixedHosts` and this entry's `baseURL` host,
   * re-checking every redirect hop (src/extension/http.ts). A pack's SDK takes it as its `fetch`.
   */
  fetch: typeof fetch;
}

/**
 * The account a person opens for an adapter's service, as its vendor documents it. init and doctor
 * relay it, so each page is checked against the vendor's own site before it is written here.
 */
export interface ProviderAccount {
  /** Who the account is with. */
  vendor: string;
  /** The page a new account is opened on; absent when the vendor documents none of its own. */
  signUpUrl?: string;
  /** The page a key is made on. */
  keyUrl: string;
  /** The spend limits the vendor enforces, as `settings change --limit-kind` names them. */
  limitKinds: ReadonlyArray<Exclude<LimitKind, "unlimited">>;
}

export interface ProviderAdapter {
  id: string;
  capabilities: Capability[];
  /** The variable the key is read from when settings name no `keyEnv`. */
  defaultKeyEnv?: string;
  /**
   * The account its key comes from (`ProviderAccount`). Absent when the settings name the service
   * (`baseURL`) or it has none: init then says the sign-up page, key page and limit kinds are not
   * recorded.
   */
  account?: ProviderAccount;
  /**
   * Declared when the adapter meters its calls in its own credits, priced by
   * `providers.<id>.usdPerCredit`, else `defaultUsdPerCredit` when it publishes one. With neither,
   * its spend is reported in credits and its dollars are list-price estimates.
   */
  credits?: { defaultUsdPerCredit?: number };
  /** The hosts the adapter reaches when settings name no endpoint. */
  fixedHosts: string[];
  /** Whether it can run with `keyAttached`: sending no key and leaving the platform to attach it. */
  keyAttachable?: boolean;
  /**
   * Whether it routes to other vendors' models, each named by its id's prefix (`google/...`): a
   * gateway. init and doctor name each route's model vendor as its upstream.
   */
  routesUpstream?: boolean;
  /** Whether settings may set `baseURL`. */
  endpointFromSettings: boolean;
  /**
   * The routes it serves when the settings name no route or role for an operation, each with the
   * grant and terms of its (provider, model) pair. None means it serves only what settings route.
   */
  defaultRoutes?: Readonly<Record<string, Route>>;
  /**
   * With `mask`, which models take a mask beside the image they edit; every model when
   * absent. A route to another model edits the whole image, as a route without `mask` does.
   */
  masksModel?: (model: string) => boolean;
  /**
   * The typed per-call parameters (src/call-parameters.ts) its providers map to their API. A call
   * passing one it does not list is refused before any spend, naming it. None when absent.
   */
  parameters?: readonly CallParameterName[];
  /**
   * The audio call parameters (src/audio-parameters.ts) its providers map to their API, beyond
   * `seed`, which is sent wherever the route has one. A call passing `durationS` or
   * `promptInfluence` it does not list is refused before any spend, naming it. None when absent.
   */
  audioParameters?: readonly AudioParameterName[];
  /**
   * Routes for models it serves beyond its `defaultRoutes`, by model, each with its own grant,
   * terms and estimate: a settings route or role naming a provider of this adapter and one of
   * these models takes that route as its default, as it would the default route's own model.
   */
  modelRoutes?: Readonly<Record<string, Route>>;
  /**
   * The zod schema of the fields a `providers.<id>` entry of this adapter carries beyond core's
   * (`adapter`, `keyEnv`, `baseURL`, `free`, `usdPerCredit`, `limit`). Only a pack adapter
   * (`<pack>:<id>`) may have such fields; without a schema, any is refused. The parsed result
   * reaches `create` as `c.adapterSettings`.
   */
  providerSettingsSchema?: ZodType;
  /**
   * Per operation, the zod schema of the `providerOptions` a settings route or role entry sends
   * this adapter for it. Core refuses, when the extensions load, an entry whose `providerOptions`
   * fail it, naming the route.
   */
  routeOptionsSchema?: Readonly<Record<string, ZodType>>;
  create(c: AdapterContext): GenerationProvider;
}

/** The parts of a provider's billing an adapter takes from settings. */
function billingFrom(c: AdapterContext): Pick<Billing, "providerId" | "limit"> {
  return {
    providerId: c.providerId,
    ...(c.settings.limit !== undefined && { limit: c.settings.limit }),
  };
}

export const cloudflareAdapter: ProviderAdapter = {
  id: "cloudflare",
  capabilities: ["image", "edit", "vision", "decide", "audio", "speech", "video"],
  defaultKeyEnv: "CLOUDFLARE_API_TOKEN",
  account: {
    vendor: "Cloudflare",
    signUpUrl: "https://dash.cloudflare.com/sign-up",
    keyUrl: "https://dash.cloudflare.com/profile/api-tokens",
    limitKinds: ["prepaid"],
  },
  fixedHosts: [new URL(CLOUDFLARE_BASE_URL).host, ...MEDIA_HOSTS],
  endpointFromSettings: false,
  routesUpstream: true,
  defaultRoutes: CLOUDFLARE_DEFAULT_ROUTES,
  modelRoutes: CLOUDFLARE_MODEL_ROUTES,
  audioParameters: ["durationS", "promptInfluence"],
  create: (c) =>
    new CloudflareProvider({
      apiKey: c.apiKey,
      accountId: c.accountId,
      ...(c.keyEnv !== undefined && { keyEnv: c.keyEnv }),
      ...(c.settings.accountIdEnv !== undefined && { accountIdEnv: c.settings.accountIdEnv }),
      fetch: c.fetch,
      billing: {
        adapter: "cloudflare",
        paid: true,
        settle: "reported",
        reconcile: "unavailable",
        ...billingFrom(c),
      },
    }),
};

export const gatewayAdapter: ProviderAdapter = {
  id: "vercel-ai-gateway",
  capabilities: ["image", "edit", "vision", "decide", "mask", "speech", "video"],
  defaultKeyEnv: "VERCEL_AI_GATEWAY_API_KEY",
  account: {
    vendor: "Vercel",
    signUpUrl: "https://vercel.com/signup",
    keyUrl: "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys",
    limitKinds: ["key-budget", "team-budget", "prepaid"],
  },
  fixedHosts: [new URL(VercelGateway.defaultBaseURL).host],
  endpointFromSettings: true,
  keyAttachable: true,
  routesUpstream: true,
  defaultRoutes: GATEWAY_DEFAULT_ROUTES,
  // Gemini image models, served as language models that return images.
  modelRoutes: GATEWAY_MODEL_ROUTES,
  // Only Nano Banana 3 takes an opaque base and a binary mask (`bench/nb3-mask/`).
  masksModel: (model) => MASKED_IMAGE_MODELS.has(model),
  create: (c) =>
    new VercelGateway({
      apiKey: c.apiKey,
      ...(c.keyAttached === true && { keyAttached: true }),
      ...(c.keyEnv !== undefined && { keyEnv: c.keyEnv }),
      ...(c.baseURL !== undefined && { baseURL: c.baseURL }),
      billing: {
        adapter: "vercel-ai-gateway",
        paid: true,
        settle: "reported",
        reconcile: "lookup",
        ...billingFrom(c),
      },
    }),
};

/**
 * OpenRouter, a peer of the gateway through its official SDK (src/gateway/openrouter.ts):
 * still images, edits and references, vision, typed decisions and audio (sound effects and ambience
 * on Seed Audio, music tracks on Lyria 4 as a model route). Paid; each call settles at the cost OpenRouter reports, else the generation's
 * recorded cost, which `spend reconcile` also looks up. Its `key-budget` limit is verified against
 * the key's own limit (`GET /key`).
 */
export const openrouterAdapter: ProviderAdapter = {
  id: "openrouter",
  capabilities: ["image", "edit", "vision", "decide", "audio", "speech"],
  defaultKeyEnv: "OPENROUTER_API_KEY",
  account: {
    vendor: "OpenRouter",
    signUpUrl: "https://openrouter.ai/sign-up",
    keyUrl: "https://openrouter.ai/settings/keys",
    limitKinds: ["key-budget"],
  },
  fixedHosts: [new URL(OPENROUTER_BASE_URL).host],
  endpointFromSettings: false,
  keyAttachable: true,
  routesUpstream: true,
  defaultRoutes: OPENROUTER_DEFAULT_ROUTES,
  modelRoutes: OPENROUTER_MODEL_ROUTES,
  audioParameters: ["durationS"],
  create: (c) =>
    new OpenRouterProvider({
      apiKey: c.apiKey,
      ...(c.keyAttached === true && { keyAttached: true }),
      ...(c.keyEnv !== undefined && { keyEnv: c.keyEnv }),
      fetch: c.fetch,
      billing: {
        adapter: "openrouter",
        paid: true,
        settle: "reported",
        reconcile: "lookup",
        ...billingFrom(c),
      },
    }),
};

/**
 * Anthropic's API on its fixed endpoint: vision, decisions (structured output) and planning. Paid;
 * its limit is declared only, and an ordinary key reports no usage (`reconcile: "unavailable"`).
 */
export const anthropicAdapter: ProviderAdapter = {
  id: "anthropic",
  capabilities: ["vision", "decide"],
  defaultKeyEnv: "ANTHROPIC_API_KEY",
  account: {
    vendor: "Anthropic",
    signUpUrl: "https://platform.claude.com/",
    keyUrl: "https://platform.claude.com/keys/api-keys",
    limitKinds: ["workspace-limit"],
  },
  fixedHosts: [new URL(ANTHROPIC_BASE_URL).host],
  endpointFromSettings: false,
  defaultRoutes: ANTHROPIC_DEFAULT_ROUTES,
  create: (c) =>
    new AnthropicProvider({
      apiKey: c.apiKey,
      ...(c.keyEnv !== undefined && { keyEnv: c.keyEnv }),
      billing: {
        adapter: "anthropic",
        paid: true,
        settle: "declared",
        reconcile: "unavailable",
        ...billingFrom(c),
      },
    }),
};

/**
 * OpenAI's API on its fixed endpoint: every 2D role, decisions through structured output. Paid;
 * its limit is declared only, and an ordinary key reports no usage (`reconcile: "unavailable"`).
 */
export const openaiAdapter: ProviderAdapter = {
  id: "openai",
  capabilities: ["image", "edit", "vision", "decide", "mask"],
  defaultKeyEnv: "OPENAI_API_KEY",
  account: {
    vendor: "OpenAI",
    keyUrl: "https://platform.openai.com/api-keys",
    limitKinds: ["key-budget", "project-hard-limit", "prepaid"],
  },
  fixedHosts: [new URL(OPENAI_BASE_URL).host],
  endpointFromSettings: false,
  keyAttachable: true,
  defaultRoutes: OPENAI_DEFAULT_ROUTES,
  create: (c) =>
    new OpenAIProvider({
      apiKey: c.apiKey,
      ...(c.keyAttached === true && { keyAttached: true }),
      ...(c.keyEnv !== undefined && { keyEnv: c.keyEnv }),
      billing: {
        adapter: "openai",
        paid: true,
        settle: "declared",
        reconcile: "unavailable",
        ...billingFrom(c),
      },
    }),
};

export const tripoAdapter: ProviderAdapter = {
  id: "tripo",
  credits: {},
  capabilities: ["model", "rig", "animate"],
  defaultKeyEnv: "TRIPO_API_KEY",
  // Tripo's console is one page: an account is opened and a key made on it.
  account: {
    vendor: "Tripo",
    signUpUrl: "https://developers.tripo3d.ai/en/keys",
    keyUrl: "https://developers.tripo3d.ai/en/keys",
    limitKinds: ["prepaid"],
  },
  fixedHosts: [new URL(TRIPO_BASE_URL).host, ...TRIPO_DOWNLOAD_HOSTS],
  endpointFromSettings: false,
  keyAttachable: true,
  defaultRoutes: TRIPO_DEFAULT_ROUTES,
  modelRoutes: {
    [`tripo/${TRIPO_GAME}`]: { ...TRIPO_DEFAULT_ROUTES["model3d"]!, model: `tripo/${TRIPO_GAME}` },
    [`tripo/${TRIPO_P2}`]: {
      ...TRIPO_DEFAULT_ROUTES["model3d"]!,
      model: `tripo/${TRIPO_P2}`,
      estimatedCostUsd: 1.1,
    },
  },
  create: (c) =>
    new TripoProvider({
      apiKey: c.apiKey,
      ...(c.keyAttached === true && { keyAttached: true }),
      ...(c.keyEnv !== undefined && { keyEnv: c.keyEnv }),
      ...(c.settings.usdPerCredit !== undefined && { usdPerCredit: c.settings.usdPerCredit }),
      billing: {
        adapter: "tripo",
        paid: true,
        settle: "reported",
        reconcile: "lookup",
        ...billingFrom(c),
      },
    }),
};

/**
 * Stability's REST API on its fixed endpoint (docs/settings.md): Stable Audio 2.5 by
 * default, 3.0 as a model route served as a journaled job. Stability publishes no official
 * JavaScript SDK, so the provider speaks its REST API over the guarded `fetch`
 * (src/gateway/stability.ts, docs/decisions/audio.md#audio-adapters-elevenlabs-through-its-sdk-stability-over-rest). Paid at 8 credits a successful generation through
 * `usdPerCredit` (the published $0.01 when unset), reported on the result.
 */
export const stabilityAdapter: ProviderAdapter = {
  id: "stability",
  credits: { defaultUsdPerCredit: DEFAULT_USD_PER_CREDIT },
  capabilities: ["audio"],
  defaultKeyEnv: "STABILITY_API_KEY",
  account: {
    vendor: "Stability AI",
    keyUrl: "https://platform.stability.ai/dashboard/api-keys",
    limitKinds: ["prepaid"],
  },
  fixedHosts: [new URL(STABILITY_BASE_URL).host],
  endpointFromSettings: false,
  keyAttachable: true,
  defaultRoutes: STABILITY_DEFAULT_ROUTES,
  modelRoutes: STABILITY_MODEL_ROUTES,
  audioParameters: ["durationS"],
  create: (c) =>
    new StabilityProvider({
      apiKey: c.apiKey,
      ...(c.keyAttached === true && { keyAttached: true }),
      ...(c.keyEnv !== undefined && { keyEnv: c.keyEnv }),
      ...(c.settings.usdPerCredit !== undefined && { usdPerCredit: c.settings.usdPerCredit }),
      fetch: c.fetch,
      billing: {
        adapter: "stability",
        paid: true,
        settle: "reported",
        reconcile: "unavailable",
        ...billingFrom(c),
      },
    }),
};

/**
 * ElevenLabs Sound Effects through its official SDK, `@elevenlabs/elevenlabs-js`, given the
 * guarded `fetch` and no retries (src/gateway/elevenlabs.ts). The account's tier is read at
 * `doctor`, at plan and at each call: a free tier, or a sample rate the tier doesn't allow, is
 * refused, and each call records the tier as its grant's plan. Paid: the published $0.12 a minute
 * times the requested duration is reserved and settled.
 */
export const elevenlabsAdapter: ProviderAdapter = {
  id: "elevenlabs",
  capabilities: ["audio"],
  defaultKeyEnv: "ELEVENLABS_API_KEY",
  account: {
    vendor: "ElevenLabs",
    signUpUrl: "https://elevenlabs.io/app/sign-up",
    keyUrl: "https://elevenlabs.io/app/api/api-keys",
    limitKinds: ["key-budget"],
  },
  fixedHosts: [new URL(ELEVENLABS_BASE_URL).host],
  endpointFromSettings: false,
  defaultRoutes: ELEVENLABS_DEFAULT_ROUTES,
  audioParameters: ["durationS", "promptInfluence"],
  create: (c) =>
    new ElevenLabsProvider({
      apiKey: c.apiKey,
      ...(c.keyEnv !== undefined && { keyEnv: c.keyEnv }),
      fetch: c.fetch,
      billing: {
        adapter: "elevenlabs",
        paid: true,
        settle: "declared",
        reconcile: "unavailable",
        ...billingFrom(c),
      },
    }),
};

/**
 * Any OpenAI-compatible endpoint at the settings' `baseURL` (a loopback image or chat server, or a
 * hosted one). It serves what the server offers, so it has no default routes: settings route each
 * operation to it, with the grant the server's terms give. Paid unless the entry is `free` (a
 * loopback endpoint only); the key, when the server takes one, comes from `keyEnv`.
 */
export const openaiCompatibleAdapter: ProviderAdapter = {
  id: "openai-compatible",
  capabilities: ["image", "edit", "vision", "decide"],
  fixedHosts: [],
  endpointFromSettings: true,
  create: (c) => {
    if (c.baseURL === undefined) {
      throw new SettingsError(
        `providers.${c.providerId} uses the openai-compatible adapter, which needs a baseURL.`,
      );
    }
    return new OpenAICompatibleProvider({
      baseURL: c.baseURL,
      ...(c.apiKey !== undefined && { apiKey: c.apiKey }),
      billing: {
        adapter: "openai-compatible",
        paid: c.settings.free !== true,
        settle: "declared",
        reconcile: "unavailable",
        ...billingFrom(c),
      },
    });
  },
};

/** Answers nothing: the scripted provider before a `--provider-script` module is given. */
const NO_SCRIPT: Script = {
  image: () => {
    throw new Error("the scripted provider has no --provider-script module");
  },
  vision: () => {
    throw new Error("the scripted provider has no --provider-script module");
  },
};

export const scriptedAdapter: ProviderAdapter = {
  id: "scripted",
  capabilities: [
    "image",
    "edit",
    "vision",
    "decide",
    "model",
    "rig",
    "animate",
    "mask",
    "audio",
    "speech",
    "video",
  ],
  fixedHosts: [],
  endpointFromSettings: false,
  defaultRoutes,
  // The stand-in takes the gateway's and OpenRouter's model routes too, so a test routes to them
  // without a key.
  modelRoutes: { ...GATEWAY_MODEL_ROUTES, ...OPENROUTER_MODEL_ROUTES },
  parameters: [...CALL_PARAMETERS],
  audioParameters: [...AUDIO_PARAMETERS],
  create: (c) =>
    new ScriptedProvider(c.script ?? NO_SCRIPT, {
      settle: "reported",
      reconcile: "unavailable",
      ...billingFrom(c),
    }),
};

const soundAdapter: ProviderAdapter = {
  id: "codex-sound",
  capabilities: ["audio", "speech"],
  fixedHosts: SOUND_HOSTS,
  endpointFromSettings: false,
  audioParameters: ["durationS", "seed", "sections", "audioGuidance"],
  modelRoutes: {
    sound: {
      model: "sound",
      codexSound: true,
      supportsSeed: true,
      estimatedCostUsd: 0,
      providerTerms: "OpenAI Sound via ChatGPT plan. Provider adds SynthID.",
    },
  },
  create: (c) => soundProvider(c.providerId, c.stateDir, c.fetch),
};

/** The core adapters, by id. */
export const CORE_ADAPTERS: readonly ProviderAdapter[] = [
  gatewayAdapter,
  openrouterAdapter,
  cloudflareAdapter,
  anthropicAdapter,
  openaiAdapter,
  tripoAdapter,
  stabilityAdapter,
  elevenlabsAdapter,
  soundAdapter,
  openaiCompatibleAdapter,
  scriptedAdapter,
];

/** A provider entry of the settings, resolved to its adapter, with its instance. */
export interface ConfiguredProvider {
  id: string;
  adapter: ProviderAdapter;
  settings: ProviderSettings;
  /** The variable its key is read from, when the adapter takes a key. */
  keyEnv?: string;
  /** Whether the key is set in its variable, or attached by the platform (`keyAttached`). */
  keyPresent: boolean;
  accountIdEnv?: string;
  accountIdPresent?: boolean;
  /** The entry's `keyAttached`: no key is read; the platform attaches it to each request. */
  keyAttached: boolean;
  provider: GenerationProvider;
}

/**
 * Whether this process holds a key a configured provider sends: an entry without `keyAttached`
 * whose key variable (`keyEnv`, else its adapter's default) is set. Only then can a proxy or CA
 * variable redirect a key (`EnvUses.keysHeld`, src/env.ts); a `keyAttached` key is added by the
 * platform after the request leaves. Reads whether each variable is set, never its value.
 */
export function holdsKey(
  settings: Pick<Settings, "providers">,
  env?: Env,
  adapters: readonly ProviderAdapter[] = CORE_ADAPTERS,
): boolean {
  return Object.entries(settings.providers).some(([id, entry]) => {
    if (entry.keyAttached === true) return false;
    const keyEnv = entry.keyEnv ?? adapterOf(id, entry, adapters)?.defaultKeyEnv;
    return keyEnv !== undefined && (keyValue(keyEnv, env) ?? "") !== "";
  });
}

/** The adapter a settings entry names: its `adapter` field, else its id. */
export function adapterOf(
  id: string,
  entry: ProviderSettings,
  adapters: readonly ProviderAdapter[] = CORE_ADAPTERS,
): ProviderAdapter | undefined {
  const name = entry.adapter ?? id;
  return adapters.find((a) => a.id === name);
}

/**
 * Whether a provider's calls are paid, decided by core and never by its adapter: paid unless the
 * settings entry says `free` and its `baseURL` passes core's own loopback check (`isLoopback`). A
 * pack cannot declare itself free.
 */
export function corePaid(entry: ProviderSettings): boolean {
  if (entry.free !== true || entry.baseURL === undefined) return true;
  let host: string;
  try {
    host = new URL(entry.baseURL).hostname;
  } catch {
    return true;
  }
  return !isLoopback(host);
}

/**
 * Puts core's `paid` on every billing a provider reports: `billing`, each kind's `billingFor` and
 * the `parts` of a provider made of several adapters. Whatever the adapter set is replaced.
 */
function withCorePaid(provider: GenerationProvider, paid: boolean): GenerationProvider {
  const mark = (billing: Billing): Billing => ({ ...billing, paid });
  const define = (name: string, value: unknown): void => {
    Object.defineProperty(provider, name, {
      value,
      configurable: true,
      enumerable: true,
      writable: false,
    });
  };
  define("billing", mark(provider.billing));
  const billingFor = provider.billingFor?.bind(provider);
  if (billingFor !== undefined) define("billingFor", (kind: CallKind) => mark(billingFor(kind)));
  const parts = (provider as { parts?: readonly Billing[] }).parts;
  if (parts !== undefined) define("parts", parts.map(mark));
  return provider;
}

/**
 * The fields of a provider entry beyond core's, parsed by its adapter's `providerSettingsSchema`.
 * Throws `SettingsError` (exit 2 `settings_invalid`) naming the provider and each field when they
 * fail it, or when the adapter declares no schema and the entry has any.
 */
function checkedAdapterSettings(
  id: string,
  entry: ProviderSettings,
  adapter: ProviderAdapter,
  where: string,
): Record<string, unknown> {
  const extras = providerExtras(entry, adapter.id);
  const schema = adapter.providerSettingsSchema;
  if (schema === undefined) {
    const [field] = Object.keys(extras);
    if (field !== undefined)
      throw new SettingsError(
        `${where}providers.${id}.${field} is not a field core or the ${adapter.id} adapter declares.`,
      );
    return {};
  }
  const parsed = schema.safeParse(extras);
  if (!parsed.success)
    throw new SettingsError(
      `${where}providers.${id} is refused by the ${adapter.id} adapter's settings: ${parsed.error.issues
        .map(
          (issue) =>
            `providers.${id}${issue.path.map((p) => `.${String(p)}`).join("")}: ${issue.message}`,
        )
        .join("; ")}`,
      { cause: parsed.error },
    );
  const value: unknown = parsed.data;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new SettingsError(
      `${where}providers.${id}: the ${adapter.id} adapter's providerSettingsSchema must give an object.`,
    );
  return value as Record<string, unknown>;
}

/**
 * Makes one provider from a settings entry. Throws `SettingsError` (exit 2 `settings_invalid`)
 * for an unknown adapter, or a `baseURL` on an adapter whose endpoint is fixed. A missing key is
 * not refused here: the provider's calls fail with a provider error naming the variable.
 */
export function createProvider(
  id: string,
  entry: ProviderSettings,
  options: {
    env?: Env;
    script?: Script;
    path?: string;
    stateDir?: string;
    adapters?: readonly ProviderAdapter[];
    toolScope?: Omit<ToolScope, "pack">;
  } = {},
): ConfiguredProvider {
  const adapters = options.adapters ?? CORE_ADAPTERS;
  const where = options.path !== undefined ? `${options.path}: ` : "";
  const adapter = adapterOf(id, entry, adapters);
  if (adapter === undefined) {
    const name = entry.adapter ?? id;
    if (extensionOf(name) !== undefined)
      throw unavailableId(name, `providers.${id} names adapter`, options.path);
    throw new SettingsError(
      `${where}providers.${id} names adapter "${entry.adapter ?? id}", which is not a known adapter (${adapters.map((a) => a.id).join(", ")}).`,
    );
  }
  if (entry.baseURL !== undefined && !adapter.endpointFromSettings) {
    throw new SettingsError(
      `${where}providers.${id}.baseURL is not accepted: the ${adapter.id} adapter's endpoint is fixed (${adapter.fixedHosts.join(", ") || "none"}).`,
    );
  }
  const adapterSettings = checkedAdapterSettings(id, entry, adapter, where);
  const keyAttached = entry.keyAttached === true;
  if (keyAttached && adapter.keyAttachable !== true)
    throw new SettingsError(
      `${where}providers.${id}.keyAttached is not accepted: the ${adapter.id} adapter cannot run with a key the platform attaches (only ${adapters
        .filter((a) => a.keyAttachable === true)
        .map((a) => a.id)
        .join(", ")} can).`,
    );
  const keyEnv = entry.keyEnv ?? adapter.defaultKeyEnv;
  // An attached key is never read: the process runs without it in its environment.
  const apiKey =
    keyEnv !== undefined && !keyAttached ? keyValue(keyEnv, options.env) || undefined : undefined;
  const accountIdEnv = accountIdVariable(id, entry);
  const accountId =
    accountIdEnv === undefined ? undefined : keyValue(accountIdEnv, options.env) || undefined;
  const created = adapter.create({
    ...(adapter === soundAdapter && options.stateDir && { stateDir: options.stateDir }),
    ...(accountId !== undefined && { accountId }),
    ...(options.toolScope && {
      run: toolRunner({ ...options.toolScope, pack: extensionOf(adapter.id) }),
    }),
    providerId: id,
    settings: entry,
    adapterSettings,
    fetch: guardedFetch({ adapter: adapter.id, hosts: allowedHosts(adapter, entry.baseURL) }),
    ...(apiKey !== undefined && { apiKey }),
    ...(keyEnv !== undefined && { keyEnv }),
    ...(keyAttached && { keyAttached }),
    ...(entry.baseURL !== undefined && { baseURL: entry.baseURL }),
    ...(options.script !== undefined && { script: options.script }),
  });
  // A billing must answer both questions: one that does not is refused here rather than settled
  // at the reservation unseen.
  const declared = (billing: Billing): void => {
    const settle: unknown = billing.settle;
    const reconcile: unknown = billing.reconcile;
    if (settle === "reported" || settle === "declared") {
      if (reconcile === "lookup" || reconcile === "unavailable") return;
    }
    throw new SettingsError(
      `${where}providers.${id}: the ${adapter.id} adapter's billing declares settle ${JSON.stringify(settle) ?? "(none)"} and reconcile ${JSON.stringify(reconcile) ?? "(none)"}; billing must declare settle "reported" or "declared" and reconcile "lookup" or "unavailable" (docs/settings.md#billing).`,
    );
  };
  declared(created.billing);
  for (const part of (created as { parts?: readonly Billing[] }).parts ?? []) declared(part);
  // Paid-ness is core's: only the scripted stand-in, which reaches no host, keeps its script's.
  const provider =
    adapter === scriptedAdapter
      ? created
      : withCorePaid(created, adapter !== soundAdapter && corePaid(entry));
  // A kind's own billing is checked when a call asks for it.
  const perKind = provider.billingFor?.bind(provider);
  if (perKind !== undefined)
    Object.defineProperty(provider, "billingFor", {
      value: (kind: CallKind): Billing => {
        const billing = perKind(kind);
        declared(billing);
        return billing;
      },
      configurable: true,
      enumerable: true,
      writable: false,
    });
  return {
    id,
    adapter,
    settings: entry,
    ...(keyEnv !== undefined && { keyEnv }),
    keyPresent: apiKey !== undefined || keyAttached,
    ...(accountIdEnv !== undefined && { accountIdEnv, accountIdPresent: accountId !== undefined }),
    keyAttached,
    provider,
  };
}

/**
 * Every provider of the settings, in id order, each made by its adapter: core's, or `adapters`
 * (core's and the loaded extensions', src/extensions/registry.ts).
 */
export function createProviders(
  settings: Pick<Settings, "providers" | "path"> & { stateDir?: string },
  options: {
    env?: Env;
    script?: Script;
    adapters?: readonly ProviderAdapter[];
    toolScope?: Omit<ToolScope, "pack">;
    /**
     * Leaves out a provider whose adapter is not among `adapters` instead of refusing it: a
     * tolerant pack load (`doctor`) left out the pack that may supply it.
     */
    skipUnknownAdapters?: boolean;
  } = {},
): ConfiguredProvider[] {
  const { skipUnknownAdapters, ...rest } = options;
  const adapters = options.adapters ?? CORE_ADAPTERS;
  return Object.keys(settings.providers)
    .sort()
    .filter(
      (id) =>
        !skipUnknownAdapters || adapterOf(id, settings.providers[id]!, adapters) !== undefined,
    )
    .map((id) =>
      createProvider(id, settings.providers[id]!, {
        ...rest,
        path: settings.path,
        ...(settings.stateDir && { stateDir: settings.stateDir }),
      }),
    );
}

/**
 * One adapter's provider, for `spend check` with a provider script and no scripted entry: the
 * entry whose id is the adapter's id, else the first entry (by id) of that adapter, else an
 * instance of the adapter with no settings, under the adapter's id, with no declared limit. Calls
 * are never routed through it; routes come from settings (src/providers/set.ts).
 */
export function providerOfAdapter(
  settings: Pick<Settings, "providers" | "path"> & { stateDir?: string },
  adapterId: string,
  options: { env?: Env; script?: Script } = {},
): ConfiguredProvider {
  const own = settings.providers[adapterId];
  if (own !== undefined && adapterOf(adapterId, own)?.id === adapterId)
    return createProvider(adapterId, own, { ...options, path: settings.path });
  const id = Object.keys(settings.providers)
    .sort()
    .find((key) => adapterOf(key, settings.providers[key]!)?.id === adapterId);
  if (id !== undefined)
    return createProvider(id, settings.providers[id]!, { ...options, path: settings.path });
  return createProvider(adapterId, { adapter: adapterId }, options);
}
