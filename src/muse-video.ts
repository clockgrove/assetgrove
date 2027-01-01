import type { Route } from "./routes.ts";
import { InputError } from "./errors.ts";

const asOf = "2026-12-31";
export const museVideo: Route = {
  model: "meta/muse-video-2.0",
  estimatedCostUsd: 0.4,
  providerTerms: "Meta Model API Terms of Service, via Vercel AI Gateway (as of 2026-12-31)",
  providerTermsAsOf: asOf,
  outputGrant: { license: "LicenseRef-meta-api", plan: "api", commercial: true, relabel: true },
  useLimits: [
    {
      text: "Meta does not offer Muse Video 2 in Illinois, Texas or its restricted territories.",
      url: "https://dev.meta.ai/legal/geographic-use-policy",
      asOf,
    },
    {
      text: "Meta restricts making outputs available outside permitted regions.",
      url: "https://dev.meta.ai/legal/terms-of-service",
      asOf,
    },
  ],
};

export function checkLastFrame(model: string, last: unknown) {
  if (model === museVideo.model && last !== undefined)
    throw new InputError(
      "Muse Video 2 cannot use a last frame. Omit --last-frame or choose klingai/kling-v2.6-i2v.",
    );
}

export function museAspect(width: number, height: number) {
  const aspects = [
    [16, 9],
    [9, 16],
    [4, 3],
    [3, 4],
    [1, 1],
    [21, 9],
  ] as const;
  const distance = ([w, h]: readonly [number, number]) => Math.abs(w / h - width / height);
  return aspects.reduce((best, next) => (distance(next) < distance(best) ? next : best));
}
