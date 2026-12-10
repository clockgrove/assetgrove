import script, { SUMMARY } from "./describe-script.ts";
import { hold } from "./overlap.ts";

/** The describe script, each vision call held until its peers are in flight and naming its subject. */
export default {
  ...script,
  vision: hold(({ prompt }: { prompt: string }) => {
    const description = `${/subject (.+)\.$/m.exec(prompt)?.[1]}: ${SUMMARY.description}`;
    return { text: JSON.stringify({ ...SUMMARY, description }), costUsd: 0.001 };
  }),
};
