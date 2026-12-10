/** The staleness script with its decisions held: see `hold` in overlap.ts. */
import { hold } from "./overlap.ts";
import base from "./staleness-script.ts";

export default { ...base, decide: hold(base.decide) };
