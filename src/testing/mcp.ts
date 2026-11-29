/**
 * The tests' MCP session (issue #574): an official MCP client connected to core's `serveMcp` in
 * this process, over a pair of in-memory streams framed as stdio frames them, so a test reaches
 * every tool and resource `assetgrove mcp` serves without starting a process. Tests only: core's
 * CLI and MCP server never load it.
 */
import { PassThrough } from "node:stream";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/server";
import type { JSONRPCMessage, Transport } from "@modelcontextprotocol/server";
import { createRunContext, settingsScope } from "../commands/context.ts";
import type { Env } from "../env.ts";
import { serveMcp } from "../mcp.ts";

/** What `assetgrove mcp` takes on its command line, and the server's environment and log. */
export interface McpServerOptions {
  /** `--provider-script`: every model call is answered by this module. */
  providerScript?: string;
  /** `--work-item`: the work item the spend ledger counts against. */
  workItem?: string;
  /** `--target`: the project whose library is served as resources. */
  target?: string;
  /** `--read-only`: only the read-only tools. */
  readOnly?: boolean;
  /** The environment settings and keys are read from; the process environment when absent. */
  env?: Env;
  /** Receives the server's log lines (a spawned server's stderr); dropped when absent. */
  log?: (message: string) => void;
}

/** The client side of the stream pair: messages written to the server, answers read back. */
class StreamClientTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  readonly #buffer = new ReadBuffer();
  readonly toServer: PassThrough;
  readonly fromServer: PassThrough;
  readonly served: Promise<void>;

  constructor(toServer: PassThrough, fromServer: PassThrough, served: Promise<void>) {
    this.toServer = toServer;
    this.fromServer = fromServer;
    this.served = served;
  }

  async start(): Promise<void> {
    this.fromServer.on("data", (chunk: Buffer) => {
      this.#buffer.append(chunk);
      for (;;) {
        let message: JSONRPCMessage | null;
        try {
          message = this.#buffer.readMessage();
        } catch (error) {
          this.onerror?.(error as Error);
          continue;
        }
        if (message === null) break;
        this.onmessage?.(message);
      }
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    this.toServer.write(serializeMessage(message));
  }

  /** Ends the server's input and waits until the server has closed. */
  async close(): Promise<void> {
    this.toServer.end();
    await this.served.catch(() => {});
    this.#buffer.clear();
    this.onclose?.();
  }
}

/**
 * Serves core's MCP server in this process, as `assetgrove mcp` with these options would, and
 * connects `client` to it. `client.close()` ends the server and waits for it. A server that refuses
 * to start (exit 2 on the CLI) rejects with its error.
 */
export async function connectMcp(
  client: { connect(transport: Transport): Promise<void> },
  options: McpServerOptions = {},
): Promise<void> {
  const ctx = await createRunContext({
    log: options.log ?? (() => {}),
    ...(options.env && { env: options.env }),
    ...settingsScope({ target: options.target, providerScript: options.providerScript }),
    ...(options.providerScript !== undefined && { providerScript: options.providerScript }),
    ...(options.workItem !== undefined && { workItem: options.workItem }),
  });
  const toServer = new PassThrough();
  const fromServer = new PassThrough();
  const served = serveMcp(ctx, toServer, fromServer, {
    ...(options.target !== undefined && { target: options.target }),
    ...(options.readOnly && { readOnly: true }),
  });
  // A refusal at start settles `served` before any answer arrives.
  await Promise.race([
    client.connect(new StreamClientTransport(toServer, fromServer, served)),
    served.then(() => {
      throw new Error("the MCP server ended before the client connected");
    }),
  ]);
}
