export const KEY = "tsk_secret_key_123";
export const GLB = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]);

export interface Call {
  url: string;
  method: string;
  auth: string | null;
  body: unknown;
}

export function reply(json: unknown, status = 200): Response {
  return new Response(JSON.stringify(json), { status });
}

const consumedOf = (credits: Array<number | undefined>, n: number) =>
  credits[(n - 1) % credits.length];

export function fake(options: {
  statuses?: string[];
  output?: Record<string, unknown>;
  credit?: number;
  /** Consumed credits per task, `undefined` for a task that reports none; each create opens a new task. */
  credits?: Array<number | undefined>;
  createReply?: unknown;
  errorCode?: number;
  expired?: boolean;
  glb?: Uint8Array;
}) {
  const calls: Call[] = [];
  const statuses = [...(options.statuses ?? ["success"])];
  let uploads = 0;
  let tasks = 0;
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body =
      init?.body instanceof FormData
        ? init.body
        : init?.body
          ? JSON.parse(String(init.body))
          : undefined;
    calls.push({ url, method: init?.method ?? "GET", auth: headers.get("authorization"), body });
    if (url.endsWith("/files")) return reply({ code: 0, data: { file_token: `tok${++uploads}` } });
    if (url.endsWith("/account/balance")) return reply({ code: 0, data: { balance: 12.5 } });
    if (
      [
        "/generation/image-to-model",
        "/generation/multiview-to-model",
        "/animations/rig",
        "/animations/retarget",
      ].some((path) => url.endsWith(path))
    ) {
      return reply(
        options.createReply ?? {
          code: 0,
          data: { task_id: options.credits ? `task-${++tasks}` : "task-1" },
        },
      );
    }
    const task = /\/tasks\/(task-(\d+))/.exec(url);
    if (task) {
      const consumed = options.credits
        ? consumedOf(options.credits, Number(task[2]))
        : (options.credit ?? 30);
      const status = statuses.length > 1 ? statuses.shift() : statuses[0];
      return reply({
        code: 0,
        data: {
          task_id: task[1],
          status,
          ...(consumed !== undefined && { credits_consumed: consumed }),
          ...(options.errorCode !== undefined && { error_code: options.errorCode }),
          ...(options.expired
            ? { files_expired: true }
            : {
                output: options.output ?? {
                  model_url: "https://tripo-data.rg1.data.tripo3d.com/m.glb?sig=1",
                },
              }),
        },
      });
    }
    if (url.startsWith("https://tripo-data.rg1.data.tripo3d.com/"))
      return new Response(options.glb ?? GLB);
    return reply({ code: 2001, message: "unexpected" }, 404);
  };
  return { calls, fetch: impl as typeof fetch };
}
