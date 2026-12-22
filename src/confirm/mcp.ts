/**
 * Confirmation through an MCP client's form (design section 7). A tool call whose client declares
 * form elicitation gets a port that answers the one request the call's sealed `requestState` names,
 * from the person's response to the form. Any other request it is asked is recorded and exits 8 as
 * before; the server then returns that request as `inputRequired` with its form and a new sealed
 * state, and the client calls the tool again. On re-entry the command recomputes its request: one of
 * the sealed kind under another digest exits 2 `plan_changed`. Accepting writes the same record the
 * terminal writes, with method `elicitation`, the client's name and protocol version.
 */
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import type { ClientCapabilities, ElicitRequestFormParams } from "@modelcontextprotocol/server";
import { ConfirmationError } from "../approvals.ts";
import { PlanChangedError } from "../planning.ts";
import { LIMIT_KINDS } from "../settings.ts";
import {
  CAP_FIELDS,
  CAP_WORDS,
  limitFormField,
  packLabel,
  plainBinding,
  rateField,
  rateFormField,
  shortIds,
} from "../settings-write.ts";
import type { SettingsChange } from "../settings-write.ts";
import { formMessage, formText } from "./prompt.ts";
import type { ChannelFields, ConfirmKind, ConfirmPort, ConfirmRequest } from "./prompt.ts";

/** What a tool call's `requestState` seals: the call, and the request its form asks. */
export interface SealedRequest {
  /** The tool called. */
  tool: string;
  /** The sha256 of the call's canonical arguments. */
  args: string;
  kind: ConfirmKind;
  /** The request's digest, or a command's hash. */
  id: string;
  /**
   * Lines left out of every form this call has sent, this one's included: sealed when the form is
   * sent, so the result lists them however the call ends.
   */
  unshown?: string[];
  /** Digest of the pick or write record from an earlier form of this same call. */
  formAssetDigest?: string;
}

/** The person's response to a form. */
export interface FormAnswer {
  action: "accept" | "decline" | "cancel";
  content?: Record<string, unknown>;
}

/**
 * How a call's confirmation form ended, as its tool result's `form` says: `accepted` when the
 * person submitted it and confirmed; `declined` when they declined it, or submitted it without
 * confirming (`approve` false, candidate `none`); `cancelled` when they dismissed it; `unanswered`
 * when the client shows forms and the person did not answer one in time (or the call asked more
 * forms than it may); `unavailable` when a person had to confirm and the client has no form
 * elicitation. Absent when the call asked no one.
 */
export const FORM_OUTCOMES = [
  "accepted",
  "declined",
  "cancelled",
  "unanswered",
  "unavailable",
] as const;
export type FormOutcome = (typeof FORM_OUTCOMES)[number];

/**
 * The `form` of a call's result: from the answer the call was given, and the error the command
 * ended with (`confirmation_declined` for a submitted form that confirmed nothing,
 * `confirmation_required` with no answer when no form could be shown). `formable` is true when
 * the call could ask a form: one that asked none (a headless refusal) has no `form`, so a client
 * that supports forms never reads `unavailable`.
 */
export function formOutcome(
  answer: FormAnswer | undefined,
  errorCode: string | undefined,
  formable = false,
): FormOutcome | undefined {
  if (answer === undefined)
    return !formable &&
      (errorCode === "confirmation_required" || errorCode === "github_approval_pending")
      ? "unavailable"
      : undefined;
  if (answer.action === "cancel") return "cancelled";
  if (answer.action === "decline" || errorCode === "confirmation_declined") return "declined";
  return "accepted";
}

/** The client of a tool call, as the record names it. */
export interface McpClient {
  /** True when the client declares form elicitation. */
  form: boolean;
  name?: string;
  protocolVersion?: string;
}

export type PendingForm = ConfirmRequest & Pick<SealedRequest, "formAssetDigest">;

/** An MCP port: it also reports the first request it could not answer. */
export interface ElicitationPort extends ConfirmPort {
  method: "elicitation";
  /** The request to ask the person in a form, once a call reached one no answer covers. */
  asked(): PendingForm | undefined;
}

/**
 * Whether capabilities declare form elicitation: `elicitation.form`, or an `elicitation` that names
 * neither mode (the form mode, for clients that predate modes).
 */
export function declaresForm(capabilities: ClientCapabilities | undefined): boolean {
  const elicitation = capabilities?.elicitation as Record<string, unknown> | undefined;
  if (elicitation === undefined || elicitation === null) return false;
  return "form" in elicitation || !("url" in elicitation);
}

/**
 * The client of a request: the per-request envelope on 2026-07-28 requests, else what the
 * connection's `initialize` declared.
 */
export function clientOf(
  envelope: Record<string, unknown> | undefined,
  connection: {
    capabilities?: ClientCapabilities;
    name?: string;
    protocolVersion?: string;
  },
): McpClient {
  const info = envelope?.[CLIENT_INFO_META_KEY] as { name?: unknown } | undefined;
  const version = envelope?.[PROTOCOL_VERSION_META_KEY];
  const capabilities =
    envelope !== undefined && CLIENT_CAPABILITIES_META_KEY in envelope
      ? (envelope[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities)
      : connection.capabilities;
  const name = typeof info?.name === "string" ? info.name : connection.name;
  const protocolVersion = typeof version === "string" ? version : connection.protocolVersion;
  return {
    form: declaresForm(capabilities),
    ...(name !== undefined && { name }),
    ...(protocolVersion !== undefined && { protocolVersion }),
  };
}

/** The form field that chooses the candidate of a batch's entry `i` (from 0). */
function batchField(i: number): string {
  return `entry${i + 1}`;
}

/** One choice a form offers: the real id, the plain token shown and answered, and its label. */
interface Offer {
  id: string;
  token: string;
  label: string;
}

/** True when an id can be shown as it is: no hex run of 12 or more characters, path or URI. */
function isPlainId(id: string): boolean {
  return (
    !/[0-9a-f]{12,}/i.test(id) &&
    !/^[a-z][a-z0-9+.-]*:/i.test(id) &&
    !/[\\/]/.test(id) &&
    !/[\p{Cc}\p{Cf}]/u.test(id)
  );
}

/**
 * The choices a form offers for `ids`, then `none`. An id that is not plain is offered as
 * `this-version` when it is the one named candidate, else `choice-<n>` (from 1). The form and the
 * port both read this, so a token always maps back to the real id.
 */
function offers(ids: string[], named: boolean): Offer[] {
  const list = ids.map((id, i): Offer => {
    if (isPlainId(id)) return { id, token: id, label: `Candidate ${id}` };
    return named
      ? { id, token: "this-version", label: "This version" }
      : { id, token: `choice-${i + 1}`, label: `Candidate ${i + 1}` };
  });
  return [...list, { id: "none", token: "none", label: "None of these" }];
}

/** The offers of a single pick: the named candidate, or every passing one. */
function pickOffers(request: ConfirmRequest): Offer[] {
  const named = request.body?.["candidate"];
  return typeof named === "string" ? offers([named], true) : offers(request.choices ?? [], false);
}

/** The real id an answer names among `offered`, by token or by the plain id; else undefined. */
function idOf(offered: Offer[], answer: unknown): string | undefined {
  if (typeof answer !== "string") return undefined;
  return offered.find((o) => o.token === answer || o.id === answer)?.id;
}

/** The titled options of a choice field: the current schema's `oneOf` of `{const, title}`. */
const oneOfOffers = (offered: Offer[]) => ({
  oneOf: offered.map((o) => ({ const: o.token, title: o.label })),
});

/** The `final` field of a pick form: approving the picked version in the same confirmation. */
const FINAL_FIELD = {
  type: "boolean",
  title: "Final: approve it",
  description:
    "approve the picked version as kept, in this form; turn off when the pick is not final, so review stays pending",
  default: true,
} as const;

/** Whether a pick's form offers `final`: the request says it writes a version into a target. */
export function offersFinal(request: ConfirmRequest): boolean {
  return request.kind === "pick" && request.final === "offered";
}

type FormProperties = ElicitRequestFormParams["requestedSchema"]["properties"];

/**
 * The settings form's fields: each proposed value filled in as its default; for each provider's
 * limit, in the request's order, its kind (an enum), amount, period and `acceptUnlimited` (its own
 * Boolean) as `limit<N>Kind`, `limit<N>Usd`, `limit<N>Period` and `limit<N>AcceptUnlimited`, each
 * titled with the provider; and the holds to acknowledge as comma-separated ids.
 */
function settingsFields(change: SettingsChange): FormProperties {
  const properties: FormProperties = {};
  for (const field of CAP_FIELDS) {
    const value = change.caps?.[field];
    if (value === undefined) continue;
    const words = CAP_WORDS[field];
    properties[field] = {
      type: "number",
      title: `${words.charAt(0).toUpperCase()}${words.slice(1)} (USD)`,
      description: `the most the ${words} allows, in USD`,
      minimum: 0,
      default: value,
    };
  }
  if (change.ffmpeg !== undefined)
    properties["ffmpeg"] = {
      type: "string",
      title: "audio.ffmpeg",
      description: "the absolute path of the FFmpeg executable",
      default: change.ffmpeg,
    };
  for (const [i, { provider, limit }] of (change.limits ?? []).entries()) {
    const name = formText(provider);
    properties[limitFormField(i, "Kind")] = {
      type: "string",
      title: `${name} limit kind`,
      description: `the kind of limit the ${name} key carries`,
      enum: [...LIMIT_KINDS],
      default: limit.kind,
    };
    if (limit.usd !== undefined)
      properties[limitFormField(i, "Usd")] = {
        type: "number",
        title: `${name} limit amount (USD)`,
        description: `the ${name} limit, in USD`,
        minimum: 0,
        default: limit.usd,
      };
    if (limit.period !== undefined)
      properties[limitFormField(i, "Period")] = {
        type: "string",
        title: `${name} limit period`,
        description: `how often the ${name} limit resets, one word such as monthly`,
        // A period with a control character is not shown; left empty, the form keeps the proposed
        // period (editedChange).
        ...(formText(limit.period) === limit.period && { default: limit.period }),
      };
    properties[limitFormField(i, "AcceptUnlimited")] = {
      type: "boolean",
      title: `${name} accept a key with no limit`,
      description: `a limit of kind unlimited is saved for ${name} only when this is on`,
      default: limit.acceptUnlimited === true,
    };
  }
  for (const [i, { provider, usdPerCredit }] of (change.rates ?? []).entries())
    properties[rateFormField(i)] = {
      type: "number",
      title: `${provider}: USD per credit`,
      description: `the USD price of one ${provider} credit (${rateField(provider)}); leave blank to leave it unset, and spend is then reported in credits`,
      minimum: 0.000001,
      ...(usdPerCredit !== undefined && { default: usdPerCredit }),
    };
  if (change.allowEnvironment !== undefined)
    properties["allowEnvironment"] = {
      type: "string",
      title: "Variables to allow",
      description: `the variables to allow, comma-separated: ${formText(change.allowEnvironment.map(plainBinding).join(", "))}; whoever runs the proxy or certificate they name can read every key sent through it; remove one to keep refusing it`,
      default: change.allowEnvironment.map((entry) => entry.name).join(", "),
    };
  if (change.acknowledgeHolds !== undefined)
    properties["acknowledgeHolds"] = {
      type: "string",
      title: "Spend holds to acknowledge",
      description: "the spend holds to acknowledge, comma-separated; remove one to leave it open",
      default: shortIds(change.acknowledgeHolds).join(", "),
    };
  if (change.acknowledgeBlobs !== undefined)
    properties["acknowledgeBlobs"] = {
      type: "string",
      title: "Tracked files checked for keys",
      description:
        "the tracked files a person has checked hold no live key, comma-separated; remove one to leave it unchecked",
      default: shortIds(change.acknowledgeBlobs).join(", "),
    };
  if (change.extensions !== undefined)
    properties["extensions"] = {
      type: "string",
      title: "Extensions to add",
      description: "the extension packages to add, comma-separated; remove one to leave it out",
      default: change.extensions.map(packLabel).join(", "),
    };
  return properties;
}

/** What approving each kind of request does, in words for the form. */
const APPROVE_WORDS: Record<ConfirmKind, string> = {
  spend: "spend this money",
  pick: "pick as listed",
  write: "write these files",
  policy: "go on with this request",
  command: "run this command",
  settings: "save these settings",
};

/**
 * The flat form of a request. The message is `formMessage`: the question, a few plain lines and
 * the previews sent above. A pick asks `{candidate: titled choice of plain tokens + "none", note?,
 * final?}`; a batch pick `{approve, entry<N>?, final?}`, an `entry<N>` titled choice for each entry
 * that names no candidate; `final` (default true) approves the picked version in the same
 * confirmation, and is offered when the pick writes into a target (not a turnaround pick, not an
 * approve); a settings change shows its proposed values filled in; spend, write and command ask a
 * Boolean `approve`. A choice that is not plain (a hash, a path) is offered as a token and read back
 * as the real id.
 */
export function confirmForm(request: ConfirmRequest): ElicitRequestFormParams {
  const message = formMessage(request);
  if (request.kind === "settings") {
    const change = (request.body?.["change"] ?? {}) as SettingsChange;
    return {
      mode: "form",
      message,
      requestedSchema: { type: "object", properties: settingsFields(change) },
    };
  }
  if (request.kind === "pick" && request.entries !== undefined) {
    // A batch: one Boolean accepts every entry; an entry that names no candidate is chosen here.
    const properties: FormProperties = {
      approve: {
        type: "boolean",
        title: "Pick every entry",
        description: `pick the ${request.entries.length} entries listed, as listed`,
      },
    };
    for (const [i, entry] of request.entries.entries())
      if (entry.candidate === null)
        properties[batchField(i)] = {
          type: "string",
          title: `Entry ${i + 1}`,
          description: `which candidate to pick for entry ${i + 1}`,
          ...oneOfOffers(offers(entry.choices, false)),
        };
    if (offersFinal(request)) properties["final"] = FINAL_FIELD;
    return {
      mode: "form",
      message,
      requestedSchema: {
        type: "object",
        properties,
        required: Object.keys(properties).filter((k) => k !== "final"),
      },
    };
  }
  if (request.kind === "pick") {
    return {
      mode: "form",
      message,
      requestedSchema: {
        type: "object",
        properties: {
          candidate: {
            type: "string",
            title: "Your choice",
            description: "the candidate to pick, or none to decline",
            ...oneOfOffers(pickOffers(request)),
          },
          note: {
            type: "string",
            title: "Note",
            description: "a note for your own reference; it is not saved",
          },
          ...(offersFinal(request) && { final: FINAL_FIELD }),
        },
        required: ["candidate"],
      },
    };
  }
  return {
    mode: "form",
    message,
    requestedSchema: {
      type: "object",
      properties: {
        approve: {
          type: "boolean",
          title: "Approve",
          description: APPROVE_WORDS[request.kind],
        },
      },
      required: ["approve"],
    },
  };
}

/**
 * The port of one tool call. `sealed` and `answer` are the request this call's state names and the
 * person's response to its form; `fields` what the record says of the client and the tool.
 */
export function elicitationPort(options: {
  sealed?: SealedRequest;
  answer?: FormAnswer;
  fields: ChannelFields;
}): ElicitationPort {
  let pending = options.sealed;
  let asked: ConfirmRequest | undefined;
  let approved: { id: string; final: boolean } | undefined;
  const checkDigest = (request: Pick<ConfirmRequest, "kind" | "id">) => {
    if (pending?.kind === request.kind && pending.id !== request.id) {
      throw new PlanChangedError(
        `the ${request.kind} request changed while the person answered its form (was ${pending.id}, now ${request.id}); call the tool again`,
      );
    }
  };
  const answerFor = (request: ConfirmRequest): FormAnswer => {
    checkDigest(request);
    if (pending !== undefined && pending.kind === request.kind) {
      pending = undefined;
      if (options.answer !== undefined) {
        if (offersFinal(request))
          approved = {
            id: request.id,
            final: options.answer.action === "accept" && options.answer.content?.["final"] === true,
          };
        return options.answer;
      }
    }
    asked ??= request;
    throw new ConfirmationError(
      "confirmation_required",
      `${request.summary} needs a person's confirmation`,
    );
  };
  return {
    method: "elicitation",
    ...(options.sealed?.formAssetDigest && { formAssetDigest: options.sealed.formAssetDigest }),
    asked() {
      return asked && this.formAssetDigest
        ? { ...asked, formAssetDigest: this.formAssetDigest }
        : asked;
    },
    checkDigest,
    async confirm(request) {
      const answer = answerFor(request);
      if (answer.action !== "accept") return false;
      if (request.kind === "pick" && request.entries !== undefined)
        return answer.content?.["approve"] === true;
      if (request.kind === "pick")
        return (
          idOf(pickOffers(request), answer.content?.["candidate"]) === request.body?.["candidate"]
        );
      return answer.content?.["approve"] === true;
    },
    async choose(request) {
      const answer = answerFor(request);
      if (answer.action !== "accept") return undefined;
      return idOf(pickOffers(request), answer.content?.["candidate"]);
    },
    async chooseBatch(request) {
      const answer = answerFor(request);
      if (answer.action !== "accept" || answer.content?.["approve"] !== true) return undefined;
      const chosen: string[] = [];
      for (const [i, entry] of (request.entries ?? []).entries()) {
        const candidate =
          entry.candidate ?? idOf(offers(entry.choices, false), answer.content[batchField(i)]);
        if (typeof candidate !== "string" || !entry.choices.includes(candidate)) return undefined;
        chosen.push(candidate);
      }
      return chosen;
    },
    async edit(request) {
      const answer = answerFor(request);
      return answer.action === "accept" ? (answer.content ?? {}) : undefined;
    },
    recordFields: (request) => ({
      ...options.fields,
      ...(approved?.id === request.id && { approved: approved.final }),
    }),
  };
}
