import {
  TRIPO_GAME,
  TRIPO_P2,
  TRIPO_STANDARD,
  TRIPO_GAME_LIMIT,
  TRIPO_RIG,
} from "./tripo-models.ts";
import { decodeAs } from "../image/decode.ts";
import { encodePng } from "../image/raster.ts";
import { LocalJobRefusal, ProviderError, retryAfterMs } from "../errors.ts";
import { parseGlb } from "../model3d/glb.ts";
import { movingAnimations } from "../model3d/scene.ts";
import { JOB_POLL, nextPollDelay, type PollSchedule } from "./poll.ts";
import { isQuotaRefusal, ProviderQuotaError } from "./failure.ts";
import type {
  AnimateRequest,
  GenerationProvider,
  ImageResult,
  VisionResult,
  Billing,
  LimitReading,
  ImageInput,
  ModelRequest,
  ModelResult,
  RigRequest,
  JobStatus,
  ProviderJobs,
} from "./provider.ts";

/** Tripo's fixed endpoint; settings never move it. */
export const TRIPO_BASE_URL = "https://openapi.tripo3d.ai/v3";
/**
 * The hosts Tripo's task output URLs (the model to download) have been seen on, beside the API:
 * the signed links carry no key. Tripo documents no list; a download from a host not named here
 * fails naming its host, which then goes here.
 */
export const TRIPO_DOWNLOAD_HOSTS: readonly string[] = ["openapi-dl.data.tripo3d.com"];
const FILE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
};

type Json = Record<string, unknown>;
type Options = Record<string, unknown>;

function tripoOptions(providerOptions: Record<string, Options> | undefined): Options {
  return providerOptions?.["tripo"] ?? {};
}

function fileType(mediaType: string): string {
  const type = FILE_TYPES[mediaType.toLowerCase()];
  if (type === undefined) throw new LocalJobRefusal(`tripo: unsupported image type ${mediaType}`);
  return type;
}

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The Tripo image-to-3D adapter: model generation, rigging and animation retargeting. A call's
 * cost is the task's reported credits × `usdPerCredit` from settings; without a rate it is unset
 * and the route's estimate stands.
 */
export class TripoProvider implements GenerationProvider {
  readonly billing: Billing;
  readonly #apiKey: string | undefined;
  /** The entry's `keyAttached`: no key is held or sent; the platform's proxy attaches it. */
  readonly #keyAttached: boolean;
  readonly #keyEnv: string;
  readonly #usdPerCredit: number | undefined;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #polling: PollSchedule;
  readonly #timeoutMs: number;

  constructor(options: {
    apiKey: string | undefined;
    keyAttached?: boolean;
    keyEnv?: string;
    /** USD per Tripo credit, from settings (`providers.<id>.usdPerCredit`). */
    usdPerCredit?: number;
    billing?: Omit<Billing, "hosts" | "readLimit" | "callCost" | "callCredits">;
    /** Tests only: a loopback fixture. Settings never set it. */
    baseUrl?: string;
    fetch?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    polling?: Partial<PollSchedule>;
    timeoutMs?: number;
  }) {
    this.#keyAttached = options.keyAttached === true;
    this.#apiKey = this.#keyAttached ? undefined : options.apiKey || undefined;
    this.#keyEnv = options.keyEnv ?? "TRIPO_API_KEY";
    this.#usdPerCredit = options.usdPerCredit;
    this.#baseUrl = (options.baseUrl ?? TRIPO_BASE_URL).replace(/\/+$/, "");
    this.billing = {
      adapter: "tripo",
      providerId: "tripo",
      paid: true,
      settle: "reported",
      reconcile: "lookup",
      ...options.billing,
      hosts: [new URL(this.#baseUrl).host, ...TRIPO_DOWNLOAD_HOSTS],
      readLimit: () => this.limitReading(),
      callCost: (taskId) => this.callCost(taskId),
      callCredits: (taskId) => this.callCredits(taskId),
    };
    this.#fetch = options.fetch ?? fetch;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#polling = { ...JOB_POLL, ...options.polling };
    this.#timeoutMs = options.timeoutMs ?? 15 * 60 * 1000;
  }

  generateImage(): Promise<ImageResult> {
    return Promise.reject(new ProviderError("tripo cannot generate images"));
  }

  analyzeImages(): Promise<VisionResult> {
    return Promise.reject(new ProviderError("tripo cannot analyze images"));
  }

  /** The account's credit balance; spends nothing. */
  async balance(): Promise<number> {
    const data = await this.#call("balance", "GET", "/account/balance");
    const balance = data["balance"];
    if (typeof balance !== "number") throw new ProviderError("tripo balance: no balance returned");
    return balance;
  }

  /** The balance as a limit reading: credits, and USD when settings give `usdPerCredit`. */
  async limitReading(): Promise<LimitReading> {
    const balance = await this.balance();
    return {
      balance,
      unit: "credits",
      ...(this.#usdPerCredit !== undefined && { balanceUsd: balance * this.#usdPerCredit }),
      source: "tripo balance",
    };
  }

  /**
   * One task's cost in USD by its task ID (the journaled request ID); spends nothing. Undefined
   * while the task is queued or running or reports no credits yet; 0 for a task that consumed
   * exactly 0 credits, at any rate; null when no `usdPerCredit` prices it, a task that ended
   * without a credit count, or a task ID Tripo rejects (it answered with an error code other than
   * an auth, rate or server failure). A transport failure, or an auth, rate or server refusal, is
   * thrown: it says nothing about this one task.
   */
  async callCost(taskId: string): Promise<number | null | undefined> {
    let task: Json;
    try {
      task = await this.#call("task", "GET", `/tasks/${encodeURIComponent(taskId)}`);
    } catch (error) {
      if (rejectsTask(error)) return null;
      throw error;
    }
    const status = task["status"];
    const credits = task["credits_consumed"];
    if (status === "queued" || status === "running" || status === "unknown") return undefined;
    if (typeof credits !== "number") return status === "success" ? undefined : null;
    if (credits === 0) return 0;
    return this.#usdPerCredit === undefined ? null : credits * this.#usdPerCredit;
  }

  /**
   * The credits one task consumed, by its task ID; spends nothing. Undefined while the task is
   * queued or running or a successful task reports no count yet; null for a task that ended
   * without one or a task ID Tripo rejects. Other failures are thrown, as in `callCost`.
   */
  async callCredits(taskId: string): Promise<number | null | undefined> {
    let task: Json;
    try {
      task = await this.#call("task", "GET", `/tasks/${encodeURIComponent(taskId)}`);
    } catch (error) {
      if (rejectsTask(error)) return null;
      throw error;
    }
    const status = task["status"];
    const credits = task["credits_consumed"];
    if (status === "queued" || status === "running" || status === "unknown") return undefined;
    if (typeof credits !== "number") return status === "success" ? undefined : null;
    return credits;
  }

  /**
   * Tripo's calls as jobs: submit a task, read its status, fetch its result. Tripo takes no
   * idempotency key and cannot look a task up by one, and a task cannot be cancelled, so none of
   * those are declared.
   */
  readonly jobs: ProviderJobs = {
    model: {
      journalVersion: "tripo-v3",
      // The key is unused: Tripo has nowhere to put it.
      submit: async (request) => this.#generate(request),
      status: (handle) => this.#status(handle),
      result: async (handle, request) =>
        this.#modelResult(await this.#successful("model", handle), request),
    },
    rig: {
      journalVersion: "tripo-v3",
      submit: (request) => this.#create("/animations/rig", this.#rigBody(request)),
      status: (handle) => this.#status(handle),
      result: async (handle) => this.#rigResult(await this.#successful("rig", handle)),
    },
    animate: {
      journalVersion: "tripo-v3",
      submit: (request) => this.#create("/animations/retarget", this.#animateBody(request)),
      status: (handle) => this.#status(handle),
      result: async (handle, request) =>
        this.#animateResult(await this.#successful("animate", handle), request),
    },
  };

  async generateModel(request: ModelRequest): Promise<ModelResult> {
    const task = await this.#await(await this.#generate(request), "model");
    return this.#modelResult(task, request);
  }

  async rigModel(request: RigRequest): Promise<ModelResult> {
    const task = await this.#await(
      await this.#create("/animations/rig", this.#rigBody(request)),
      "rig",
    );
    return this.#rigResult(task);
  }

  async animateModel(request: AnimateRequest): Promise<ModelResult> {
    const task = await this.#await(
      await this.#create("/animations/retarget", this.#animateBody(request)),
      "animate",
    );
    return this.#animateResult(task, request);
  }

  async #generate(request: ModelRequest): Promise<string> {
    const opts = tripoOptions(request.providerOptions);
    const byView = new Map<string, ImageInput>();
    for (const v of request.views) if (!byView.has(v.view)) byView.set(v.view, v);
    const front = byView.get("front");
    const multi = front !== undefined && ["left", "back", "right"].some((v) => byView.has(v));
    const limit = request.maxTriangles;
    // Direct adapter calls may name just the provider. Resolved routes carry the selected model.
    const model =
      opts["modelVersion"] ??
      (request.model === "tripo"
        ? limit !== undefined && limit <= TRIPO_GAME_LIMIT
          ? TRIPO_GAME
          : TRIPO_STANDARD
        : request.model.replace(/^tripo\//, ""));
    const lowPoly = model === TRIPO_GAME && limit !== undefined && limit <= TRIPO_GAME_LIMIT;
    if (
      limit !== undefined &&
      ((lowPoly && limit < 500) ||
        (model === TRIPO_P2 && (limit < 48 || limit > 50000)) ||
        (model === TRIPO_GAME && limit > 1500000) ||
        (model === TRIPO_STANDARD && limit > 2000000))
    )
      throw new LocalJobRefusal(
        `tripo: face limit ${limit} is outside the supported range for ${model}`,
      );
    const common: Json = {
      model,
      ...(opts["texture"] !== undefined && { texture: opts["texture"] }),
      ...(opts["pbr"] !== undefined && { pbr: opts["pbr"] }),
      ...(request.seed !== undefined && { model_seed: request.seed }),
      // Tripo's faces are triangles unless `quad` is set; without a limit it returns ~400K.
      ...(request.maxTriangles !== undefined && { face_limit: request.maxTriangles }),
      ...(lowPoly && { smart_low_poly: true }),
    };
    if (multi) {
      const inputs: Json[] = [];
      for (const name of ["front", "left", "back", "right"]) {
        const image = byView.get(name);
        if (image) inputs.push({ [name]: await this.#file(image) });
      }
      return this.#create("/generation/multiview-to-model", { inputs, ...common });
    }
    const image = front ?? request.views[0];
    if (image === undefined) throw new LocalJobRefusal("tripo: no reference views given");
    return this.#create("/generation/image-to-model", {
      input: await this.#file(image),
      ...common,
    });
  }

  /** Explicit per-type pins take precedence over a shared rig model. */
  #rigBody(request: RigRequest): Json {
    const opts = tripoOptions(request.providerOptions);
    const byType = isRecord(opts["rigVersions"]) ? opts["rigVersions"][request.rigType] : undefined;
    return {
      input: request.source,
      model:
        byType ??
        opts["modelVersion"] ??
        (request.rigType === "quadruped" ? TRIPO_RIG.quadruped : TRIPO_RIG.biped),
      out_format: "glb",
      rig_type: request.rigType,
      spec: opts["spec"] ?? "tripo",
    };
  }

  #animateBody(request: AnimateRequest): Json {
    if (request.clips.length < 1 || request.clips.length > 5)
      throw new LocalJobRefusal("tripo: retarget takes one to five clips");
    return {
      input: request.source,
      out_format: "glb",
      animations: request.clips,
      export_with_geometry: true,
    };
  }

  async #modelResult(task: Json, request: ModelRequest): Promise<ModelResult> {
    const { credits, ...result } = await this.#finish("model", task);
    return {
      ...result,
      ...(request.seed !== undefined && { seed: request.seed }),
      ...this.#cost(credits),
      credits,
    };
  }

  async #rigResult(task: Json): Promise<ModelResult> {
    const { credits, ...result } = await this.#finish("rig", task);
    return { ...result, ...this.#cost(credits), credits };
  }

  async #animateResult(task: Json, request: AnimateRequest): Promise<ModelResult> {
    const { credits, ...result } = await this.#finish("animate", task);
    const tied = request.clips.length === 1 ? tieClip(request.clips[0]!, result.glb) : undefined;
    return {
      ...result,
      ...(tied && { animations: tied }),
      ...this.#cost(credits),
      credits,
    };
  }

  #cost(credits: number | null): { costUsd?: number } {
    const rate = this.#usdPerCredit;
    return credits !== null && rate !== undefined ? { costUsd: credits * rate } : {};
  }

  async #file(image: ImageInput): Promise<string> {
    if (image.mediaType.toLowerCase() === "image/webp")
      image = {
        mediaType: "image/png",
        bytes: encodePng(await decodeAs(image.bytes, "image/webp", "Tripo view")),
      };
    if (image.bytes.byteLength > 20 * 1024 * 1024)
      throw new LocalJobRefusal("tripo: a view exceeds 20 MB");
    const type = fileType(image.mediaType);
    const form = new FormData();
    form.append(
      "file",
      new Blob([image.bytes as Uint8Array<ArrayBuffer>], { type: image.mediaType }),
      `view.${type}`,
    );
    const data = await this.#call("upload", "POST", "/files", form);
    const token = data["file_token"];
    if (typeof token !== "string") throw new ProviderError("tripo upload: no file token returned");
    return token;
  }

  async #call(label: string, method: string, path: string, body?: FormData | Json): Promise<Json> {
    if (this.#apiKey === undefined && !this.#keyAttached)
      throw new ProviderError(`tripo ${label}: ${this.#keyEnv} is not set`);
    const headers: Record<string, string> =
      this.#apiKey === undefined ? {} : { Authorization: `Bearer ${this.#apiKey}` };
    let payload: FormData | string | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}${path}`, {
        method,
        headers,
        ...(payload !== undefined && { body: payload }),
      });
    } catch (error) {
      throw new ProviderError(`tripo ${label}: request failed`, { cause: error });
    }
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new ProviderError(`tripo ${label}: HTTP ${response.status} with no JSON body`);
    }
    if (!isRecord(json))
      throw new ProviderError(`tripo ${label}: unexpected response (HTTP ${response.status})`);
    const code = json["code"];
    if (code !== 0) {
      // Only the provider's message, the status and its code; never the rest of the body.
      const message =
        guidance(code) ??
        (typeof json["message"] === "string" ? json["message"] : "request failed");
      const text = `tripo ${label}: ${message} (HTTP ${response.status}, code ${String(code)})`;
      if (code === 2010 || isQuotaRefusal({ message, status: response.status }))
        throw new ProviderQuotaError(`refused: ${text}`, response.status, String(code));
      // A 429 (code 2000: the task category's concurrency is full) says when to try again.
      const wait = retryAfterMs(response.headers.get("retry-after"));
      throw new ProviderError(text, {
        status: response.status,
        providerCode: String(code),
        ...(wait !== undefined && { retryAfterMs: wait }),
      });
    }
    return isRecord(json["data"]) ? json["data"] : {};
  }

  /** Creates a task and returns its ID. */
  async #create(path: string, body: Json): Promise<string> {
    const created = await this.#call(path, "POST", path, body);
    const taskId = created["task_id"];
    if (typeof taskId !== "string") throw new ProviderError(`tripo ${path}: no task id returned`);
    return taskId;
  }

  async #readTask(taskId: string): Promise<Json> {
    const task = await this.#call("task", "GET", `/tasks/${encodeURIComponent(taskId)}`);
    const code = task["files_expired"] === true ? 2006 : task["error_code"];
    const advice = guidance(code);
    if (advice)
      throw new ProviderError(`tripo task ${taskId}: ${advice}`, { providerCode: String(code) });
    return task;
  }

  async #status(taskId: string): Promise<JobStatus> {
    return jobStatus((await this.#readTask(taskId))["status"]);
  }

  /** The task, read once, when it succeeded; any other state is an error. */
  async #successful(label: string, taskId: string): Promise<Json> {
    const task = await this.#readTask(taskId);
    if (task["status"] !== "success")
      throw new ProviderError(
        `tripo ${label}: task ${taskId} is ${String(task["status"])}, not success`,
      );
    return { ...task, task_id: taskId };
  }

  /** Polls a task until it succeeds, for direct callers; the job path polls through the core. */
  async #await(taskId: string, label: string): Promise<Json> {
    let waited = 0;
    let delay = this.#polling.firstMs;
    for (;;) {
      const task = await this.#readTask(taskId);
      const status = jobStatus(task["status"]);
      if (status === "done") return { ...task, task_id: taskId };
      if (status === "failed") {
        const code = task["error_code"];
        throw new ProviderError(
          `tripo ${label}: task ${taskId} ${String(task["status"])}${code !== undefined ? ` (error_code ${String(code)})` : ""}`,
        );
      }
      if (status === "unknown")
        throw new ProviderError(
          `tripo ${label}: task ${taskId} is in an unknown state; a person must check it`,
        );
      if (waited >= this.#timeoutMs) {
        throw new ProviderError(`tripo ${label}: task ${taskId} timed out after ${waited} ms`);
      }
      await this.#sleep(delay);
      waited += delay;
      delay = nextPollDelay(delay, this.#polling);
    }
  }

  /** The task's model, with its consumed credits: null when Tripo reported no count for it. */
  async #finish(type: string, task: Json): Promise<ModelResult & { credits: number | null }> {
    const taskId = String(task["task_id"]);
    const output = isRecord(task["output"]) ? task["output"] : {};
    const url = output["model_url"];
    if (typeof url !== "string" || !url)
      throw new ProviderError(`tripo ${type}: task ${taskId} has no model output`);
    // The model is served from Tripo's storage, not the API host: name the host, which a sandbox
    // or a cloud environment's network access has to allow.
    let host: string;
    try {
      host = new URL(url).host;
    } catch {
      throw new ProviderError(`tripo ${type}: task ${taskId} has no valid model URL`);
    }
    if (!this.billing.hosts.includes(host))
      throw new ProviderError(`tripo: undeclared download host ${host}`);
    let response: Response;
    try {
      response = await this.#fetch(url, { redirect: "error" });
    } catch (error) {
      throw new ProviderError(`tripo ${type}: model download from ${host} failed`, {
        cause: error,
      });
    }
    if (!response.ok) {
      throw new ProviderError(
        `tripo ${type}: model download from ${host} failed (HTTP ${response.status})`,
      );
    }
    const glb = new Uint8Array(await response.arrayBuffer());
    if (new TextDecoder().decode(glb.subarray(0, 4)) !== "glTF") {
      throw new ProviderError(`tripo ${type}: downloaded model is not a binary glTF`);
    }
    const credits = task["credits_consumed"];
    return {
      handle: taskId,
      glb,
      requestId: taskId,
      requestIdSource: "provider",
      credits: typeof credits === "number" ? credits : null,
    };
  }
}

function guidance(code: unknown): string | undefined {
  if (code === 2006)
    return "The source task is invalid or its files have expired. Make the model again.";
  if (code === 2015) return "This model version was retired. Choose a current model.";
  return undefined;
}

/** Tripo's task status as a job status: anything but queued, running, success or unknown ended badly. */
function jobStatus(status: unknown): JobStatus {
  if (status === "queued" || status === "running") return status;
  if (status === "success") return "done";
  if (status === "unknown") return "unknown";
  return "failed";
}

/**
 * Which animation of a one-clip retarget is the clip: the one animation that moves. A bind or
 * T-pose take Tripo adds holds still, and names are never read. Undefined when the model does not
 * parse or not exactly one animation moves; the caller then names the clip unmatched.
 */
function tieClip(clip: string, glb: Uint8Array): Record<string, number> | undefined {
  let moving: number[];
  try {
    moving = movingAnimations(parseGlb(glb));
  } catch {
    return undefined;
  }
  return moving.length === 1 ? { [clip]: moving[0]! } : undefined;
}

/** Whether Tripo answered a task lookup with an error about that task, not about the account or itself. */
function rejectsTask(error: unknown): boolean {
  if (!(error instanceof ProviderError) || error.providerCode === undefined) return false;
  const status = error.status ?? 0;
  return status < 500 && ![401, 403, 408, 429].includes(status);
}
