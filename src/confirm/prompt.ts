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
  /**
   * The decision in one plain sentence, a question ("Spend about $1.07 on Vercel?"): the first line
   * of every form and of the terminal prompt. No hash, path, URI, run id or digest.
   */
  question?: string;
  /**
   * The few short plain lines a form shows under the question: what each choice is, the price,
   * what it replaces ("replaces crate version 1"). No hash, path, URI, run id or digest.
   */
  points?: string[];
  /**
   * The lines that tell the choices apart (the candidate, what it replaces, the labels, a proxy's
   * host): a form shows them after the question and never folds them. Plain words, as `points`.
   */
  facts?: string[];
  /**
   * The supplier terms the person agrees to, one line per supplier: a form never folds them; when
   * they do not fit, it says so in one line and the tool's result has them in full.
   */
  terms?: string[];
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
  /** For a pick: whether its form's `final` can approve what it writes (see `PickFinal`). */
  final?: PickFinal;
}

/**
 * "offered" when the pick writes a version into a target, so its form's `final` approves it;
 * otherwise why it cannot be final: a turnaround pick sets an identity lock, and selecting an
 * existing version writes nothing.
 */
export type PickFinal = "offered" | "turnaround" | "existing-version";

/** The line that says a pick is not final, and why; undefined when `final` is offered or absent. */
export function notFinalLine(final: PickFinal | undefined): string | undefined {
  if (final === "turnaround") return "Final: no, the views set an identity lock";
  if (final === "existing-version") return "Final: no, its review stays unchanged";
  return undefined;
}

/** One entry of a batch pick request: its named candidate, or null, and the ids it offers. */
export interface BatchEntryChoice {
  candidate: string | null;
  choices: string[];
  /** Whether this entry's form `final` can approve it; a batch's own `final` is offered if any is. */
  final?: PickFinal;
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

/** A form message's line budget: about one phone screen. */
export const FORM_MAX_LINES = 6;
/** A form message's character budget: about one phone screen. */
export const FORM_MAX_CHARS = 480;

/** An amount of USD as a person reads it: two decimals, four when it is under a cent. */
export function dollars(usd: number): string {
  return `$${usd > 0 && usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;
}

/**
 * A URI: a scheme then a colon and no space, with `//` (`https://host`) or without (`urn:x:y`,
 * `mailto:a@b`). A word ending in a colon before a space ("Choices: c1") is not one.
 */
export const URI = /\b[a-z][a-z0-9+.-]*:(?:\/\/|[^\s\d/\\$])\S*/gi;
/** A run of 12 or more hex characters anywhere, even inside a word: a hash, a digest, a run id. */
export const HEX_RUN = /[0-9a-f]{12,}/gi;
/** The most characters a form's question has: it is never cut again when the form is fitted. */
export const QUESTION_MAX_CHARS = 160;

/** A question cut to `QUESTION_MAX_CHARS`, ending with "…" when it was longer. */
function bounded(question: string): string {
  return question.length <= QUESTION_MAX_CHARS
    ? question
    : `${question.slice(0, QUESTION_MAX_CHARS - 1).trimEnd()}…`;
}

/**
 * Text safe for a form: no URI, no hex run of 12 or more characters (a hash, a digest, a run id), a
 * path reduced to its file name, control characters escaped.
 */
export function plainText(text: string): string {
  const plain = text
    .replace(URI, "")
    .replace(/\S*[\\/]\S*/g, (token) => token.split(/[\\/]/).filter(Boolean).pop() ?? "")
    .replace(HEX_RUN, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return scalarText(plain);
}

/** The decision in one plain sentence: the request's `question`, else a default for its kind. */
export function questionOf(request: ConfirmRequest): string {
  if (request.question !== undefined && request.question.trim() !== "")
    return bounded(plainText(request.question));
  switch (request.kind) {
    case "spend": {
      const forecast = request.body?.["forecastUsd"];
      return typeof forecast === "number" ? `Spend about ${dollars(forecast)}?` : "Spend this?";
    }
    case "pick":
      return request.entries !== undefined ? "Pick these entries?" : "Pick a candidate?";
    case "write":
      return "Write these files?";
    case "policy":
      return "Go on with this request?";
    case "command":
      return "Run this command?";
    case "settings":
      return "Change these settings?";
  }
}

/** The one line saying previews of what this picks were sent above, with caption and file name. */
function previewSentence(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const items = value as Array<{ caption?: unknown; path?: unknown }>;
  if (!items.every((p) => typeof p?.caption === "string" && typeof p.path === "string"))
    return undefined;
  const each = items.map((p) => {
    const name = (p.path as string).split(/[\\/]/).pop() ?? "";
    return `${plainText(p.caption as string)} (${plainText(name)})`;
  });
  return `- ${items.length} preview${items.length === 1 ? "" : "s"} of what this picks sent to you above: ${each.join(", ")}`;
}

/** The one line a form shows in place of supplier terms too long for it; the result has them all. */
export const TERMS_FOLDED =
  "- The supplier terms you agree to are too long for this form: the tool's result lists them in full";

/**
 * A form's lines, whether its supplier terms were too long to show (see `formMessage`), and
 * whether it `fits`: every fact and every term shown whole. A form that does not fit is never
 * asked (src/mcp.ts): the call ends as for a client without forms, its result carrying the whole
 * request, so what tells the choices apart and the terms agreed to are never cut from what a
 * person confirms.
 */
export function formLines(request: ConfirmRequest): {
  lines: string[];
  termsFolded: boolean;
  fits: boolean;
} {
  const led = (items: string[] | undefined) => (items ?? []).map((p) => `- ${plainText(p)}`);
  let facts = led(request.facts);
  const terms = led(request.terms);
  const points = led(request.points);
  const sent = previewSentence(request.details["previews"]);
  const room = FORM_MAX_LINES - 1 - (sent !== undefined ? 1 : 0);
  let termsFolded = terms.length > 0 && facts.length + terms.length > room;
  const termLines = () => (termsFolded ? [TERMS_FOLDED] : terms);
  // Facts never fold: past the room they share one line, so the line budget still holds.
  const factRoom = Math.max(room - termLines().length, 1);
  if (facts.length > factRoom)
    facts = [
      ...facts.slice(0, factRoom - 1),
      `- ${facts
        .slice(factRoom - 1)
        .map((f) => f.slice(2))
        .join("; ")}`,
    ];
  // Points fold first, last first, into "- and N more".
  const free = () => Math.max(room - facts.length - termLines().length, 0);
  let shownPoints = points.length <= free() ? points.length : Math.max(free() - 1, 0);
  const build = () => {
    const folded = points.length - shownPoints;
    return [
      questionOf(request),
      ...facts,
      ...termLines(),
      ...points.slice(0, shownPoints),
      ...(folded > 0 && free() > shownPoints ? [`- and ${folded} more`] : []),
      ...(sent !== undefined ? [sent] : []),
    ];
  };
  const size = (lines: string[]) =>
    lines.reduce((n, line) => n + line.length, 0) + lines.length - 1;
  let lines = build();
  // Over the character budget: fold points, cut the previews line, show the terms' one line, then
  // cut the longest lines.
  while (size(lines) > FORM_MAX_CHARS && shownPoints > 0) {
    shownPoints -= 1;
    lines = build();
  }
  // The previews line is cut next, down to its count: the terms it would crowd out never fold.
  const last = lines.length - 1;
  if (size(lines) > FORM_MAX_CHARS && sent !== undefined) {
    const keep = Math.max(sent.indexOf(":") + 1, sent.length - (size(lines) - FORM_MAX_CHARS) - 1);
    if (keep < sent.length) lines[last] = `${sent.slice(0, keep).trimEnd()}…`;
  }
  if (size(lines) > FORM_MAX_CHARS && terms.length > 0 && !termsFolded) {
    termsFolded = true;
    lines = build();
  }
  // The question (line 0) is bounded once by questionOf and never cut here, so the form opens
  // with the same sentence as the terminal prompt.
  while (size(lines) > FORM_MAX_CHARS && lines.length > 1) {
    let at = 1;
    for (const [i, line] of lines.entries()) if (i > 0 && line.length > lines[at]!.length) at = i;
    const line = lines[at]!;
    if (line.length <= 10) break;
    const keep = Math.max(10, line.length - (size(lines) - FORM_MAX_CHARS) - 1);
    lines[at] = `${line.slice(0, keep).trimEnd()}…`;
  }
  const text = lines.join("\n");
  const whole = [...led(request.facts), ...led(request.terms)].every((line) =>
    text.includes(line.slice(2)),
  );
  return { lines, termsFolded, fits: whole && !termsFolded };
}

/**
 * The request as a phone's form shows it: the question; the request's `facts`, which never fold;
 * its `terms`, which never fold either (when they do not fit, one line says so and the tool's
 * result has them); its `points`, which fold first into "- and N more"; then one line on the
 * previews sent above. At most `FORM_MAX_LINES` lines and `FORM_MAX_CHARS` characters.
 * Never the id, and every line passes `plainText`.
 */
export function formMessage(request: ConfirmRequest): string {
  return formLines(request).lines.join("\n");
}

/**
 * The request's lines as the GitHub request file and the terminal list them: the summary, then the
 * request's `lines` when it has them, else each detail but an empty one and the id; last, the id
 * shortened (a command's hash, any other request's digest). Each item after the summary is led by
 * `- `. The GitHub request file is made from these alone, so it reads as it did before the
 * question was added (an approval pull request already open for a digest still matches).
 */
export function requestLines(request: ConfirmRequest): string[] {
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
  return [request.summary, ...[...items, id].map((line) => `- ${line}`)];
}

/**
 * The request as a person reads it in a terminal: the question on the first line, then
 * `requestLines`, each led by `- ` so the items stay apart when line breaks are dropped.
 */
export function describeRequest(request: ConfirmRequest): string {
  const [summary, ...items] = requestLines(request);
  return [questionOf(request), `- ${summary}`, ...items].join("\n");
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
