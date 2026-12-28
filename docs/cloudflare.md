# Cloudflare AI Gateway

The `cloudflare` adapter calls the [model catalog](https://developers.cloudflare.com/ai/models/) through Cloudflare's default gateway. It offers image, language, decision, audio and video routes alongside [Vercel](models.md) and [OpenRouter](openrouter.md).

## Setup

1. Add prepaid credit for [Unified Billing](https://developers.cloudflare.com/ai-gateway/features/unified-billing/). Use Cloudflare-managed credentials and keep stored provider keys off the gateway. For Jev and Lyria 4, enable Zero Data Retention on the default gateway and grant your token AI Gateway Read access.
2. Give the server a [Cloudflare API token](https://dash.cloudflare.com/profile/api-tokens) and the account ID. Run `npx assetgrove keys --providers cloudflare` in your own terminal ([keys](keys.md)). After reconnecting, `doctor --providers cloudflare` reports a separate `keySeen` for each variable.
3. In [developer settings](settings.md), declare your prepaid amount. This example uses the default variable names. Change `keyEnv` and `accountIdEnv` to use different names. Keep both values out of settings. Cloudflare refuses `keyAttached` and `baseURL` overrides.

```json
{
  "format": "assetgrove-settings/2",
  "providers": {
    "cloudflare": {
      "keyEnv": "CLOUDFLARE_API_TOKEN",
      "accountIdEnv": "CLOUDFLARE_ACCOUNT_ID",
      "limit": { "kind": "prepaid", "usd": 10 }
    }
  },
  "roles": {
    "image": { "provider": "cloudflare", "model": "google/nano-banana-3" }
  },
  "routes": {
    "compiler": { "provider": "cloudflare", "model": "openai/gpt-6-luna" }
  }
}
```

Before planning with prompt text, route `prompt-policy` to a configured provider with a measured cut, or supply a cut measured for `cloudflare:typesafe/jev` in `promptPolicy.cuts` ([prompt policy](prompt-policy.md#the-cut-per-route-and-the-middle-band)). The package has no measurement for Jev.

## Routes

| Role                 | Default model                        | Limits                                    |
| -------------------- | ------------------------------------ | ----------------------------------------- |
| `image`, `edit`      | `google/nano-banana-3`               | PNG, up to 14 references, no mask         |
| `vision`, `planning` | `openai/gpt-6-luna`                  | Text and images                           |
| `decisions`          | `typesafe/jev`                       | Boolean, choice and score                 |
| `audio`              | `elevenlabs/eleven-text-to-sound-v3` | Effects and ambience, 0.5–30 seconds      |
| `video`              | `klingai/kling-v4`                   | First frame and optional last frame, 720p |

For background removal, set an edit route to `bria/rmbg-3.0` and supply exactly one reference image with the prompt `remove background`. Bria refuses other edits and variations. For music, set `roles.audio` to `{"provider":"cloudflare","model":"google/lyria-4"}`. Tracks run 45–307 seconds. One optional input clip can run 3–307 seconds. Eleven Music remains excluded under the game licensing rules. Check the output grants before use. Assetgrove assumes no commercial grant for Bria, ElevenLabs sound or Jev.

These routes take no seed. Unsupported models and operations are refused. Keep 3D generation, rigging and animation on Tripo.

## Privacy and network

Every model request sets `cf-aig-collect-log: false`. Zero retention is separate. [Catalog requests ignore the ZDR header](https://developers.cloudflare.com/agents/models/ai-sdk/). Protection depends on the gateway setting, Cloudflare-managed credentials and the model's listed support. Assetgrove reads the [default gateway settings](https://developers.cloudflare.com/api/ai-gateway/gateways/methods/get/) before each call to [Lyria 4](https://developers.cloudflare.com/ai/models/google/lyria-4/) and [Jev](https://developers.cloudflare.com/ai/models/typesafe/jev/). If the check fails or `result.zdr` is not true, Assetgrove sends no model input and records zero cost. Other models run without this check and may retain inputs.

Requests go to `api.cloudflare.com`. Media links are fetched without credentials over HTTPS from that host, `examples.aig.cloudflare.com` or `pub-04a6d208d361438ea01b797e6973bd19.r2.dev`. Other hosts and redirects are refused. The download hosts come from catalog examples and may differ on a live account.

## Spend

Each call reserves against the caps and ledger before dispatch. The call records the model, route and Cloudflare's `Cf-Aig-Log-Id` when returned, including on failed requests. Reported cost takes precedence. Complete token counts settle at [catalog prices](prices.md), even above the forecast. Missing usage falls back to the estimate. Luna costs $0.10 per million input tokens and $0.50 per million output tokens at short context, $0.20 and $0.75 at long context. Without a reported cost, Assetgrove conservatively uses long rates above 4,929 input tokens. Bria costs $0.018 per image and Lyria $0.10 per song. The 5% credit purchase fee is separate. `spend check` cannot verify the prepaid balance and `spend reconcile` cannot look up calls.
