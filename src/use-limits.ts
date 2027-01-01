import { z } from "zod";

export const useLimitSchema = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .regex(/^[^\p{Cc}\p{Cf}\u2028\u2029]+$/u),
  url: z.url({ protocol: /^https?$/ }),
  asOf: z.iso.date(),
});
export type UseLimit = z.infer<typeof useLimitSchema>;

export function useLimitLines(records: readonly { model: string; useLimits?: UseLimit[] }[]) {
  return [
    ...new Set(
      records.flatMap(({ model, useLimits }) =>
        (useLimits ?? []).map(({ text, url, asOf }) => `${model}: ${text} (${url}, ${asOf})`),
      ),
    ),
  ];
}
