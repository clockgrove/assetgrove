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
import { bindingWords } from "../env.ts";
import { PlanChangedError } from "../planning.ts";
import { LIMIT_KINDS } from "../settings.ts";
import { limitField, limitFormField, packLabel } from "../settings-write.ts";
import type { SettingsChange } from "../settings-write.ts";
import { describeRequest } from "./prompt.ts";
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
}

/** The person's response to a form. */
export interface FormAnswer {
  action: "accept" | "decline" | "cancel";
  content?: Record<string, unknown>;
}

/**
 * How a call's confirmation form ended, as its tool result's `form` says: `accepted` when the
 * person submitted it and confirmed; `declined` when they declined it, or submitted it without
 * confirming (`approve` false, candidate `none`); `cancelled` when they dismissed it; `unavailable`
 * when a person had to confirm and no form could be shown (a client without form elicitation, or a
 * form left unanswered past the wait). Absent when the call asked no one.
 */
export const FORM_OUTCOMES = ["accepted", "declined", "cancelled", "unavailable"] as const;
export type FormOutcome = (typeof FORM_OUTCOMES)[number];

/**
 * The `form` of a call's result: from the answer the call was given, and the error the command
 * ended with (`confirmation_declined` for a submitted form that confirmed nothing,
 * `confirmation_required` with no answer when no form was shown).
 */
export function formOutcome(
  answer: FormAnswer | undefined,
  errorCode: string | undefined,
): FormOutcome | undefined {
  if (answer === undefined)
    return errorCode === "confirmation_required" || errorCode === "github_approval_pending"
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

/** An MCP port: it also reports the first request it could not answer. */
export interface ElicitationPort extends ConfirmPort {
  method: "elicitation";
  /** The request to ask the person in a form, once a call reached one no answer covers. */
  asked(): ConfirmRequest | undefined;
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

/** The candidates a pick form offers: the named one, or every passing one; and `none`. */
function pickChoices(request: ConfirmRequest): string[] {
  const named = request.body?.["candidate"];
  return [...(typeof named === "string" ? [named] : (request.choices ?? [])), "none"];
}

/** The `final` field of a pick form: approving the picked version in the same confirmation. */
const FINAL_FIELD = {
  type: "boolean",
  title: "Final: approve it",
  description:
    "approve the picked version as kept, in this form; turn off when the pick is not final, so review stays pending",
  default: true,
} as const;

/**
 * Whether a pick's form offers `final`: it writes a version into a target. Selecting an existing
 * version writes nothing, so its form offers no `final`.
 */
export function offersFinal(request: ConfirmRequest): boolean {
  if (request.kind !== "pick") return false;
  const body = request.body;
  if (request.entries !== undefined) {
    const entries = body?.["entries"];
    return (
      Array.isArray(entries) &&
      entries.some((e) => (e as { target?: unknown })?.target !== undefined)
    );
  }
  return (
    body?.["command"] === "pick" &&
    body["target"] !== undefined &&
    body["existingVersion"] === undefined
  );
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
  for (const [field, value] of Object.entries(change.caps ?? {})) {
    properties[field] = {
      type: "number",
      title: `caps.${field}`,
      description: `the ${field} cap in USD`,
      minimum: 0,
      default: value,
    };
  }
  for (const [i, { provider, limit }] of (change.limits ?? []).entries()) {
    const path = limitField(provider);
    properties[limitFormField(i, "Kind")] = {
      type: "string",
      title: `${provider}: limit kind`,
      description: `the kind of limit the ${provider} key carries (${path}.kind)`,
      enum: [...LIMIT_KINDS],
      default: limit.kind,
    };
    if (limit.usd !== undefined)
      properties[limitFormField(i, "Usd")] = {
        type: "number",
        title: `${provider}: limit amount in USD`,
        description: `the ${provider} limit in USD (${path}.usd)`,
        minimum: 0,
        default: limit.usd,
      };
    if (limit.period !== undefined)
      properties[limitFormField(i, "Period")] = {
        type: "string",
        title: `${provider}: limit period`,
        description: `the period the ${provider} limit resets on, one word such as monthly (${path}.period)`,
        default: limit.period,
      };
    properties[limitFormField(i, "AcceptUnlimited")] = {
      type: "boolean",
      title: `${provider}: accept a key with no limit`,
      description: `kind "unlimited" is written for ${provider} only when true (${path}.acceptUnlimited)`,
      default: limit.acceptUnlimited === true,
    };
  }
  if (change.allowEnvironment !== undefined)
    properties["allowEnvironment"] = {
      type: "string",
      title: "environment.allow",
      description:
        "the variables to allow, each for the value shown (a proxy without credentials, a file's path and sha256), comma-separated; whoever runs the proxy or certificate they name can read every key sent through it; a different value is refused again; remove one to keep refusing it",
      default: change.allowEnvironment.map(bindingWords).join(", "),
    };
  if (change.acknowledgeHolds !== undefined)
    properties["acknowledgeHolds"] = {
      type: "string",
      title: "spend.acknowledgedHolds",
      description: "the spend holds to acknowledge, comma-separated; remove one to leave it open",
      default: change.acknowledgeHolds.join(", "),
    };
  if (change.acknowledgeBlobs !== undefined)
    properties["acknowledgeBlobs"] = {
      type: "string",
      title: "keyGuard.acknowledgedBlobs",
      description:
        "the tracked file contents (blob ids) a person has checked hold no live key, comma-separated",
      default: change.acknowledgeBlobs.join(", "),
    };
  if (change.extensions !== undefined)
    properties["extensions"] = {
      type: "string",
      title: "extensions",
      description:
        "the extension packages to add, each with the version that resolves from the project, comma-separated; remove one to leave it out",
      default: change.extensions.map(packLabel).join(", "),
    };
  return properties;
}

/**
 * The flat form of a request. The message shows the request's fields, one per line. A pick asks
 * `{candidate: enum(ids + "none"), note?, final?}`; a batch pick `{approve, entry<N>?, final?}`, an
 * `entry<N>` enum for each entry that names no candidate; `final` (default true) approves the
 * picked version in the same confirmation, and is offered when the pick writes into a target (not a
 * turnaround pick, not an approve); a settings change shows its proposed values filled in;
 * spend, write and command ask a Boolean `approve`.
 */
export function confirmForm(request: ConfirmRequest): ElicitRequestFormParams {
  const message = describeRequest(request);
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
          description: `the candidate to pick for entry ${i + 1}`,
          enum: entry.choices,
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
            title: "Candidate",
            description: "the candidate to pick; none declines",
            enum: pickChoices(request),
          },
          note: {
            type: "string",
            title: "Note",
            description: "a note for the person's own reference; the record does not store it",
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
          description: `approve this ${request.kind} request`,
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
  let approved: boolean | undefined;
  const answerFor = (request: ConfirmRequest): FormAnswer => {
    if (pending !== undefined && pending.kind === request.kind) {
      if (pending.id !== request.id) {
        throw new PlanChangedError(
          `the ${request.kind} request changed while the person answered its form (was ${pending.id}, now ${request.id}); call the tool again`,
        );
      }
      pending = undefined;
      if (options.answer !== undefined) {
        if (offersFinal(request))
          approved =
            options.answer.action === "accept" && options.answer.content?.["final"] === true;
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
    asked: () => asked,
    async confirm(request) {
      const answer = answerFor(request);
      if (answer.action !== "accept") return false;
      if (request.kind === "pick" && request.entries !== undefined)
        return answer.content?.["approve"] === true;
      if (request.kind === "pick")
        return answer.content?.["candidate"] === request.body?.["candidate"];
      return answer.content?.["approve"] === true;
    },
    async choose(request) {
      const answer = answerFor(request);
      const candidate = answer.content?.["candidate"];
      if (answer.action !== "accept" || typeof candidate !== "string") return undefined;
      return candidate === "none" || (request.choices ?? []).includes(candidate)
        ? candidate
        : undefined;
    },
    async chooseBatch(request) {
      const answer = answerFor(request);
      if (answer.action !== "accept" || answer.content?.["approve"] !== true) return undefined;
      const chosen: string[] = [];
      for (const [i, entry] of (request.entries ?? []).entries()) {
        const candidate = entry.candidate ?? answer.content[batchField(i)];
        if (typeof candidate !== "string" || !entry.choices.includes(candidate)) return undefined;
        chosen.push(candidate);
      }
      return chosen;
    },
    async edit(request) {
      const answer = answerFor(request);
      return answer.action === "accept" ? (answer.content ?? {}) : undefined;
    },
    recordFields: () => ({ ...options.fields, ...(approved !== undefined && { approved }) }),
  };
}
