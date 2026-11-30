/**
 * Delegated confirmations (docs/settings.md, "Delegation"): a person present but not answering
 * every confirmation sets `delegation` in the developer settings, outside the repository. Within
 * its scopes, a confirmation that would otherwise ask a person (a form, the inline prompt or exit 8)
 * is answered by the agent's call and recorded as method `delegated`, naming who delegated it, the
 * scope and the client. Nothing here is ever recorded as `tty`, `elicitation` or `headless`.
 */
import type { Delegation, DelegationScope, Settings } from "../settings.ts";
import type { ConfirmRequest } from "./prompt.ts";

/** The client a record names when no MCP client reported its name: the CLI. */
export const CLI_CLIENT = "cli";

/** The delegation when its settings delegate `scope`; undefined otherwise. */
export function delegationFor(
  settings: Pick<Settings, "delegation">,
  scope: DelegationScope,
): Delegation | undefined {
  const delegation = settings.delegation;
  return delegation?.scopes.includes(scope) ? delegation : undefined;
}

/** Commands whose requests are kind `pick` without being a pick: approvals and acceptances. */
const NOT_PICKS: ReadonlySet<unknown> = new Set(["approve", "library adopt", "card accept"]);

/**
 * The scope a request falls in: `spend` for a spend, `pick` for a pick (a single, batch or
 * turnaround pick). An approval, an adoption, a suggestion's acceptance, a write or a policy
 * clearance is in none, and delegation never answers it.
 */
export function scopeOf(
  request: Pick<ConfirmRequest, "kind" | "body">,
): DelegationScope | undefined {
  if (request.kind === "spend") return "spend";
  if (request.kind === "pick" && !NOT_PICKS.has(request.body?.["command"])) return "pick";
  return undefined;
}

/** What a delegated record says of its delegation. */
export interface DelegatedFields {
  delegatedBy: string;
  scope: DelegationScope;
  client: string;
  selfReported: true;
}

/** The fields of a confirmation answered by `delegation` in `scope`, through `client`. */
export function delegatedFields(
  delegation: Delegation,
  scope: DelegationScope,
  client: string | undefined,
): DelegatedFields {
  return { delegatedBy: delegation.by, scope, client: client ?? CLI_CLIENT, selfReported: true };
}

/** The line `init` and `doctor` show for a delegation, naming its person and scopes. */
export function delegationLine(delegation: Delegation): string {
  const scopes = delegation.scopes.length > 0 ? delegation.scopes.join(", ") : "none";
  const note = delegation.note !== undefined ? ` (${delegation.note})` : "";
  return `Delegation: ${delegation.by} delegated confirmations to the agents acting for them; scopes: ${scopes}${note}. Each is recorded as method delegated, never as a person's answer.`;
}
