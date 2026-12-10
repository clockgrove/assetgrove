/** The embed script with every embed answer held until all of them are in flight together. */
import { hold } from "../../../../test/fixtures/overlap.ts";
import script from "./embed-script.ts";

export default { ...script, embed: hold(script.embed) };
