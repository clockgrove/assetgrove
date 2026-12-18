/**
 * Look-dev's stop before the repaint (exit 2 `invalid_input`), with its cause as a field so a
 * caller tells an unreadable locate reply from a part the locate left unmasked without reading
 * the message.
 */
import { InputError } from "../../errors.ts";

/** One part the stop names: a bare part with no mask texel, or one eye with no texture texel. */
export interface LookDevStopPart {
  /** `eyes`, `nose` or `paw pads`. */
  part: "eyes" | "nose" | "paw pads";
  /** For a single eye: its 1-based number in the locate reply. */
  eye?: number;
  /** `not-located`: the locate call named none; `no-texel`: no texel falls inside it. */
  why: "not-located" | "no-texel";
}

/** `error.lookdevStop`: why look-dev stopped before the repaint, and the files to look at. */
export type LookDevStop =
  | { cause: "locate-unreadable"; reply: string; render: string }
  | { cause: "parts-unmasked"; render: string; parts: LookDevStopPart[] };

export class LookDevStopError extends InputError {
  readonly lookdevStop: LookDevStop;

  constructor(message: string, stop: LookDevStop) {
    super(message);
    this.name = "LookDevStopError";
    this.lookdevStop = stop;
  }
}
