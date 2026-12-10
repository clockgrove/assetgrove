import script from "./describe-script.ts";
import { hold } from "./overlap.ts";

/** The describe script with each vision call held until its concurrent peers are in flight. */
export default { ...script, vision: hold(script.vision) };
