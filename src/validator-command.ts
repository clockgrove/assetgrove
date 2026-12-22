import { execFile } from "node:child_process";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { CORE_ADAPTERS } from "./providers/adapter.ts";
import type { ValidatorContext } from "./validator-decision.ts";
import { accountIdVariable, loadSettings } from "./settings.ts";
import { withoutVariables } from "./env.ts";
import { keyFreeEnv, redact } from "./redact.ts";
import type { DecisionAnswer } from "./gateway/provider.ts";

const run = promisify(execFile);
const prefix = "ASSETGROVE_DECIDE ";
type Reply = { answer: DecisionAnswer } | { refusal: string };

function parseQuestion(json: string): string | undefined {
  try {
    const body: unknown = JSON.parse(json);
    if (
      body &&
      typeof body === "object" &&
      "shape" in body &&
      body.shape === "boolean" &&
      "question" in body &&
      typeof body.question === "string" &&
      body.question.trim()
    )
      return body.question;
  } catch {
    // A malformed request consumes the same single slot.
  }
  return undefined;
}

/** execFile bounds the output, including protocol lines. Queue replies in request order. */
export async function validatorCommand(
  program: string,
  args: string[],
  cwd: string,
  decide?: (question: string) => Promise<Reply>,
  context: ValidatorContext = {},
): Promise<{ accepted: boolean; output: string }> {
  let pending = Promise.resolve();
  try {
    // Direct picks can run without the CLI context that registers custom key names.
    const names = (context.extensions?.adapters ?? CORE_ADAPTERS).flatMap((adapter) =>
      adapter.defaultKeyEnv ? [adapter.defaultKeyEnv] : [],
    );
    if (decide) {
      const settings = loadSettings(context.env ? { env: context.env } : {});
      for (const [id, provider] of Object.entries(settings.providers)) {
        if (provider.keyEnv) names.push(provider.keyEnv);
        const account = accountIdVariable(id, provider);
        if (account) names.push(account);
      }
    }
    const running = run(program, args, { cwd, env: withoutVariables(names, keyFreeEnv()) });
    const { stdin, stdout } = running.child;
    if (decide && stdin && stdout) {
      let asked = false;
      // A validator can close its input or exit before the provider replies.
      stdin.on("error", () => stdin.destroy());
      const lines = createInterface({ input: stdout, crlfDelay: Infinity });
      lines.on("line", (line) => {
        if (!line.startsWith(prefix)) return;
        pending = pending.then(async () => {
          let reply: Reply = { refusal: "limit_reached" };
          if (!asked) {
            asked = true;
            const question = parseQuestion(line.slice(prefix.length));
            reply =
              question === undefined
                ? { refusal: "invalid_request" }
                : await decide(question).catch(() => ({ refusal: "provider_error" }));
          }
          if (stdin.writable) stdin.write(JSON.stringify(reply) + "\n");
        });
      });
    }
    const result = await running;
    return { accepted: true, output: redact(`${result.stdout}${result.stderr}`.trim()) };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message: string };
    return {
      accepted: false,
      output: redact(`${e.stdout ?? ""}${e.stderr ?? ""}`.trim() || e.message),
    };
  } finally {
    await pending;
  }
}
