/**
 * The confirmation port: how Assetgrove asks a person. The CLI's port prompts inline when stdin and
 * stderr are both a TTY; tests inject their own. A port answers yes or no, or names a choice, and
 * never decides alone.
 */
import { createInterface } from "node:readline/promises";

/** The kinds of confirmation a person gives (design section 7). */
export type ConfirmKind = "spend" | "pick" | "write" | "policy" | "command" | "settings";

/** What a person is asked to confirm (design section 7). */
export interface ConfirmRequest {
  kind: ConfirmKind;
  /** The request's id: a command's hash, or a spend, pick, write or settings request's digest. */
  id: string;
  /** One line naming what is asked. */
  summary: string;
  /** The flat fields of the request, in order; a person is shown each unless `lines` is set. */
  details: Record<string, unknown>;
  /**
   * What a person reads under the summary, one line each, when that is not each detail in turn
   * (a spend shows one line per cost); made from the same body as the details.
   */
  lines?: string[];
  /**
   * For spend, pick, write and settings: the request body whose sha256 of canonical JSON is `id`, so
   * `assetgrove confirm` can check a pending request names what its id hashes.
   */
  body?: Record<string, unknown>;
  /** For a pick that names no candidate: the ids a person chooses among (`none` declines). */
  choices?: string[];
  /**
   * For a batch pick: each entry's named candidate (null when the person chooses) and the ids it
   * offers, in the batch's order.
   */
  entries?: BatchEntryChoice[];
}

/** One entry of a batch pick request: its named candidate, or null, and the ids it offers. */
export interface BatchEntryChoice {
  candidate: string | null;
  choices: string[];
}

/** The candidate of each entry of a batch request when every entry names one; else undefined. */
export function namedBatch(request: ConfirmRequest): string[] | undefined {
  const entries = request.entries ?? [];
  return entries.every((e) => e.candidate !== null)
    ? entries.map((e) => e.candidate as string)
    : undefined;
}

/** What a channel reports about itself for a record: the client, its protocol, the tool mark. */
export interface ChannelFields {
  client?: string;
  protocolVersion?: string;
  toolMarkedRequiresUser: boolean;
  /** A pick form's `final` answer; only a form that offered `final` sets it. */
  approved?: boolean;
}

/** A channel that can ask a person. */
export interface ConfirmPort {
  /** How an accept is recorded: `tty` for an inline prompt, `elicitation` for an MCP form. */
  method: "tty" | "elicitation";
  /** What the channel adds to the record of `request` it answered; absent on the TTY. */
  recordFields?(request: ConfirmRequest): ChannelFields;
  /** True when the person accepts. */
  confirm(request: ConfirmRequest): Promise<boolean>;
  /** The choice a person names among `request.choices`; `none` or undefined declines. */
  choose?(request: ConfirmRequest): Promise<string | undefined>;
  /**
   * For a batch pick with an entry that names no candidate: every entry's candidate, in order,
   * once the person chose each unnamed one and accepted the batch; undefined declines.
   */
  chooseBatch?(request: ConfirmRequest): Promise<string[] | undefined>;
  /**
   * For a settings request: the values the person accepted in a form that showed the proposed
   * ones; undefined declines.
   */
  edit?(request: ConfirmRequest): Promise<Record<string, unknown> | undefined>;
  /** A value typed without echo, trimmed; undefined when the person cancels. */
  secret?(label: string): Promise<string | undefined>;
}

/**
 * How many leading characters of a request's id a person is shown. What is confirmed is still the
 * whole id: a form's sealed state, a record and `assetgrove confirm <id>` each carry all of it.
 */
export const SHOWN_ID_LENGTH = 12;

/** A request's id as a person reads it: its first `SHOWN_ID_LENGTH` characters. */
export function shownId(id: string): string {
  return id.length > SHOWN_ID_LENGTH ? `${id.slice(0, SHOWN_ID_LENGTH)}…` : id;
}

type Scalar = string | number | boolean;

function isScalar(value: unknown): value is Scalar {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/**
 * A scalar as text: a number without floating-point noise (0.32200000000000006 reads 0.322); a
 * string with each control or format character escaped, so no value breaks or redraws a line.
 */
function scalarText(value: Scalar): string {
  if (typeof value === "number") return String(Number(value.toPrecision(10)));
  return String(value).replace(
    /[\p{Cc}\p{Cf}\u2028\u2029]/gu,
    (c) => `\\u${c.codePointAt(0)!.toString(16).padStart(4, "0")}`,
  );
}

/** A value on one line: a list comma-separated, an object as `name value` pairs, no JSON quoting. */
function valueText(value: unknown): string {
  if (isScalar(value)) return scalarText(value);
  if (Array.isArray(value)) return value.map(valueText).join(", ");
  if (value !== null && typeof value === "object")
    return Object.entries(value)
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([k, v]) =>
        isScalar(v) || (Array.isArray(v) && v.every(isScalar))
          ? `${k} ${valueText(v)}`
          : `${k} ${JSON.stringify(v)}`,
      )
      .join(", ");
  return "";
}

/** One detail's lines: a list of objects gives one line per item, numbered from 1. */
function detailLines(name: string, value: unknown): string[] {
  if (Array.isArray(value) && !value.every(isScalar))
    return value.map((item, i) => `${name} ${i + 1}: ${valueText(item)}`);
  return [`${name}: ${valueText(value)}`];
}

/**
 * A pick's `previews` as a person reads them (#1079): how many of those the agent sent above are
 * of what it picks, then each one's caption and file name, as the run's result gave them; no
 * position, since the agent sent every candidate's. Undefined when the value is not a list of
 * captioned files.
 */
function previewLines(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const items = value as Array<{ caption?: unknown; path?: unknown; sha256?: unknown }>;
  if (!items.every((p) => typeof p?.caption === "string" && typeof p.path === "string"))
    return undefined;
  return [
    `${items.length} preview${items.length === 1 ? "" : "s"} of what this picks, sent to you above, captioned:`,
    ...items.map((p) => {
      const name = (p.path as string).split(/[\\/]/).pop() ?? "";
      // An audio master is the staged file itself: its sha256 is what the digest covers.
      const sha = typeof p.sha256 === "string" ? `, sha256 ${p.sha256}` : "";
      return `${scalarText(p.caption as string)} (${scalarText(name)}${scalarText(sha)})`;
    }),
  ];
}

/**
 * The request as a person reads it, in a terminal or in a narrow plain-text card (a phone's form,
 * which may drop line breaks): the summary on the first line, then one line per item, each led by
 * `- ` so the items stay apart when line breaks are dropped. The items are the request's `lines`
 * when it has them, else each detail but an empty one and the id; last, the id shortened (a
 * command's hash, any other request's digest).
 */
export function describeRequest(request: ConfirmRequest): string {
  const items =
    request.lines?.map(scalarText) ??
    Object.entries(request.details)
      .filter(([, value]) => value !== null && value !== undefined && value !== request.id)
      .flatMap(([name, value]) =>
        name === "previews"
          ? (previewLines(value) ?? detailLines(name, value))
          : detailLines(name, value),
      );
  const id = `${request.kind === "command" ? "hash" : "digest"}: ${shownId(request.id)}`;
  return [request.summary, ...items, id]
    .map((line, i) => (i === 0 ? line : `- ${line}`))
    .join("\n");
}

/**
 * The inline prompt of a CLI whose stdin and stderr are both a TTY; undefined otherwise. It reads
 * one answer from stdin and writes the question to stderr, so stdout keeps only the result.
 */
export function ttyPort(
  stdin: NodeJS.ReadStream = process.stdin,
  stderr: NodeJS.WriteStream = process.stderr,
): ConfirmPort | undefined {
  if (!stdin.isTTY || !stderr.isTTY) return undefined;
  const ask = async (question: string): Promise<string> => {
    const rl = createInterface({ input: stdin, output: stderr });
    try {
      return (await rl.question(question)).trim();
    } catch {
      // Ctrl+D, Ctrl+C or closed input: an empty answer, which declines.
      return "";
    } finally {
      rl.close();
    }
  };
  const secret = (label: string): Promise<string | undefined> =>
    new Promise((done) => {
      const wasRaw = stdin.isRaw;
      let typed = "";
      stderr.write(label);
      stdin.setRawMode(true);
      stdin.resume();
      const finish = (value: string | undefined) => {
        stdin.off("data", onData);
        stdin.setRawMode(wasRaw);
        stdin.pause();
        stderr.write("\n");
        done(value === undefined ? undefined : value.trim());
      };
      const onData = (chunk: Buffer | string) => {
        for (const ch of chunk.toString("utf8")) {
          if (ch === "\r" || ch === "\n") return finish(typed);
          if (ch === "\x03" || ch === "\x04") return finish(undefined);
          if (ch === "\x7f" || ch === "\b") typed = typed.slice(0, -1);
          else if (!/\p{Cc}/u.test(ch)) typed += ch;
        }
      };
      stdin.on("data", onData);
    });
  return {
    method: "tty",
    secret,
    async confirm(request) {
      return /^y(es)?$/i.test(await ask(`${describeRequest(request)}\nApprove? [y/N] `));
    },
    async choose(request) {
      const choices = request.choices ?? [];
      const answer = await ask(
        `${describeRequest(request)}\nChoose one of ${[...choices, "none"].join(", ")}: `,
      );
      return choices.includes(answer) ? answer : undefined;
    },
    async chooseBatch(request) {
      const chosen: string[] = [];
      stderr.write(`${describeRequest(request)}\n`);
      for (const [i, entry] of (request.entries ?? []).entries()) {
        if (entry.candidate !== null) {
          chosen.push(entry.candidate);
          continue;
        }
        const answer = await ask(
          `Entry ${i + 1}: choose one of ${[...entry.choices, "none"].join(", ")}: `,
        );
        if (!entry.choices.includes(answer)) return undefined;
        chosen.push(answer);
      }
      return /^y(es)?$/i.test(await ask(`Pick ${chosen.join(", ")}? [y/N] `)) ? chosen : undefined;
    },
  };
}
