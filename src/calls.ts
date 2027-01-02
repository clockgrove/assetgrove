import { EmptyImageError } from "./gateway/empty-image.ts";
import type { VideoDecode } from "./silent-video.ts";
import { checkLastFrame, museVideo } from "./muse-video.ts";
import { checkAudioDuration } from "./audio/duration.ts";
import { retryDelay } from "./picture-check.ts";
import { speechPrice } from "./audio/speech-price.ts";
import { voiceSchema, direction } from "./speech.ts";
import { audioRequest, callMedia, imageRequest, visionRequest } from "./make-call.ts";
import { modelDeclarationRecord } from "./model-declarations.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve, isAbsolute } from "node:path";
import { requireInsideProject } from "./bible.ts";
import { checkAudioParameters } from "./audio-parameters.ts";
import { mp3Signature } from "./audio/mp3.ts";
import type { AudioParameters } from "./audio-parameters.ts";
import { checkCallParameters } from "./call-parameters.ts";
import type { CallParameters, KeyedCallParameters } from "./call-parameters.ts";
import { Budget } from "./budget.ts";
import type { Reservation, SettleCeiling } from "./budget.ts";
import { ConfirmationError } from "./approvals.ts";
import { runConcurrently, throwIfStopped } from "./concurrent.ts";
import type { ConcurrentOptions } from "./concurrent.ts";
import {
  ConcurrentStopError,
  InputError,
  JobStoppedError,
  LocalJobRefusal,
  ProviderError,
} from "./errors.ts";
import { leaving } from "./image/sent.ts";
import { extensionModelReference } from "./extension/reference.ts";
import { currentCommand, refuseLocal, localImageNamed } from "./local-use.ts";
import { BudgetExceededError, EstimateAboveCeilingError } from "./budget.ts";
import { assertLimitDeclared, billingOf } from "./limits.ts";
import type {
  AudioResult,
  VideoResult,
  CallKind,
  CallTypes,
  DecisionQuestion,
  AudioInputFile,
  DecisionResult,
  GenerationProvider,
  ImageInput,
  ImageOutputParameters,
  ImagePart,
  JobProvider,
  JobStatus,
  ModelResult,
  ProviderResult,
} from "./gateway/provider.ts";
import { ProviderQuotaError } from "./gateway/failure.ts";
import { JOB_POLL, nextPollDelay } from "./gateway/poll.ts";
import { MASK_LABEL, imageForecastUsd, languageImageSettings, sendsMask } from "./image-model.ts";
import {
  compareOutput,
  imagePricingForecastUsd,
  nativeAlphaRoute,
  raiseOutputMismatches,
  requestedOutput,
  returnedImage,
} from "./image-output.ts";
import type { OutputRecord } from "./image-output.ts";
import type { LanguageImageSettings } from "./image-model.ts";
import { ProviderSet } from "./providers/set.ts";
import { currentRunScope, jobKey } from "./runs/journal.ts";
import type { JobEntry, Journal, PriorReading } from "./runs/journal.ts";
import {
  roleOf,
  routeName,
  shapedImageRoute,
  meshRoute,
  OPERATION_SENDS,
  RouteUnavailableError,
  visionForecastUsd,
} from "./routes.ts";
import type { Route, Routes } from "./routes.ts";
import type { CallRecord, DecisionLog, LoadedReference } from "./types.ts";
import { opaqueRoute } from "./full-frame.ts";
import {
  plainLayout,
  STYLE_REFERENCE_CLOSE,
  STYLE_REFERENCE_LABEL,
  STYLE_REFERENCE_LEAD,
  STYLE_REFERENCE_PLAIN_LEAD,
} from "./request.ts";
import type { LayoutLabel, PromptLayout } from "./request.ts";

/** A crop or mask does not grant access to the entire source picture. */
function recordedReference({ role, path, sha256, region }: LoadedReference) {
  return {
    role,
    path,
    sha256,
    ...(region && !region.selector && !region.mask && { sourceSha256: region.sha256 }),
  };
}

/** A reference as a request carries it. */
const bytesOf = (ref: LoadedReference) => ({ mediaType: ref.mediaType, bytes: ref.bytes });

/**
 * Budgeted, recorded provider calls. Each call reserves its route's estimate (the ceiling), or the
 * provider's lower `estimate`, against the run's cap (and the budget's cross-run spend ledger,
 * src/spend.ts) before it reaches the provider, then settles as its billing declares (`reported`:
 * the provider's cost; `declared`: what was reserved) and appends a provenance record. A paid call
 * settled above its route's estimate appends a spend hold.
 *
 * Inside a paid command's run (src/runs/execute.ts) each call first checks the run's journal
 * (`calls/<callKey>.json`): a hit reserves nothing, counts its recorded cost against the run's
 * cap and returns the stored result; an answered call is journaled before it is returned.
 *
 * A paid call (its adapter's `billing.paid`) that is not a journal hit needs the run's clearance,
 * which only the executor builds from a verified confirmation; without one it exits 8.
 *
 * A call its provider serves as a queued job (`GenerationProvider.jobs`) is journaled before it is
 * submitted and again with its handle, so a resumed run collects the same job (see `job`).
 */
export class Caller {
  readonly records: CallRecord[] = [];
  private readonly provider: GenerationProvider;
  private readonly providerName: string | undefined;
  private readonly budget: Budget;
  private readonly routes: Routes;
  private readonly now: () => Date;
  private readonly log: (message: string) => void;
  /** The candidate or frame index these calls are for, part of each call's journal key. */
  readonly index: number | undefined;
  private readonly videoDecode: VideoDecode | undefined;
  private readonly onAnswer: ((operation: string, ceilingUsd: number) => void) | undefined;
  private readonly beforeOptionalCall: ((amountUsd: number) => void) | undefined;
  private readonly replayFailures: boolean;
  private readonly polling: Required<JobPolling>;
  private readonly plannedCalls: Map<string, number> | undefined;
  private readonly styleReferences:
    | { operations: readonly string[]; references: readonly LoadedReference[] }
    | undefined;

  constructor(options: {
    /** A `ProviderSet` serves each call on its route's provider; any other provider serves all. */
    provider: GenerationProvider;
    /** The id a single provider's calls are recorded under; a set records each route's provider. */
    providerName?: string;
    budget: Budget;
    routes: Routes;
    now?: () => Date;
    /** Receives one line per typed decision call: label, confidence, latency and cost. */
    log?: (message: string) => void;
    /** The candidate or frame index these calls are for, part of each call's journal key. */
    index?: number;
    /** When given, the confirmed per-operation call counts for this candidate. */
    plannedCalls?: ReadonlyMap<string, number>;
    /** How a queued job is polled; tests shorten it. */
    jobPolling?: JobPolling;
    /** Only for optional calls whose provider failure selects a paid fallback. */
    replayFailures?: boolean;
    /** Retire a forecast cost once per answer, including journal hits and adopted jobs. */
    onAnswer?: (operation: string, ceilingUsd: number) => void;
    /** Check optional work immediately before a fresh reservation, including retries. */
    beforeOptionalCall?: (amountUsd: number) => void;
    videoDecode?: VideoDecode;
    /** The request's chosen style references, ranked; sent on `image` calls of these operations only. */
    styleReferences?: { operations: readonly string[]; references: readonly LoadedReference[] };
  }) {
    this.onAnswer = options.onAnswer;
    this.beforeOptionalCall = options.beforeOptionalCall;
    this.replayFailures = options.replayFailures ?? false;
    this.videoDecode = options.videoDecode;
    this.styleReferences = options.styleReferences;
    this.provider = options.provider;
    this.providerName = options.providerName;
    this.budget = options.budget;
    this.routes = options.routes;
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? (() => {});
    this.index = options.index;
    this.plannedCalls = options.plannedCalls && new Map(options.plannedCalls);
    this.polling = {
      ...JOB_POLL,
      deadlineMs: 15 * 60 * 1000,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      ...options.jobPolling,
    };
  }

  route(operation: string): Route {
    const route = this.routes[operation];
    if (!route) {
      throw new RouteUnavailableError(
        operation,
        `route unavailable: no model route for operation "${operation}"`,
      );
    }
    return route;
  }

  /** A journaled metered call's credits, counted in the run's credits as its USD is in `addPrior`. */
  private priorCredits(provider: string, record: CallRecord): void {
    if (record.credits === undefined) return;
    this.budget.addPriorCredits(provider, record.costUsd ?? 0, {
      credits: record.credits,
      estimated: record.costSource === "estimate",
    });
  }

  /** The provider that serves a route, and the id its call is recorded under. */
  private serve(route: Route, operation: string): { provider: GenerationProvider; id: string } {
    if (this.provider instanceof ProviderSet) return this.provider.serve(route, operation);
    return { provider: this.provider, id: this.providerName ?? route.provider ?? "provider" };
  }

  private async record<K extends CallKind>(
    kind: K,
    operation: string,
    prompt: string,
    references: LoadedReference[],
    parameters: Record<string, unknown>,
    seed: number | undefined,
    /** Builds the request; `sent` is `references` as they leave (`leaving`), in the same order. */
    request: (route: Route, sent: LoadedReference[]) => CallTypes[K][0],
    direct: (provider: GenerationProvider, request: CallTypes[K][0]) => Promise<CallTypes[K][1]>,
    keyedParameters?: KeyedCallParameters | AudioParameters | { voice: import("./make.ts").Voice },
    accept?: (
      result: CallTypes[K][1],
      previous: CallRecord,
      prior: PriorReading[],
    ) => boolean | { forecastUsd?: number; priorReadings?: PriorReading[] },
    styleSent?: LoadedReference[],
    /** The call's own forecast, in place of its route's estimate (`visionForecastUsd`). */
    forecastUsd?: number,
    /** An image call's prompt layout, recorded in its provenance. */
    promptLayout?: "flat" | "labelled",
    /** An image call's asked, reported and returned output settings, recorded likewise. */
    outputOf?: (result: CallTypes[K][1]) => OutputRecord,
    /** An audio call's input audio and edit: keyed and recorded, never sent as images. */
    audioInputs?: { files: AudioInputFile[]; edit?: Record<string, unknown> },
  ): Promise<{ result: CallTypes[K][1]; record: CallRecord }> {
    type Result = CallTypes[K][1];
    if (this.plannedCalls !== undefined) {
      const remaining = this.plannedCalls.get(operation) ?? 0;
      if (remaining === 0)
        throw new CallRefusedError(
          operation,
          "the candidate's confirmed plan has no call left for this operation",
        );
      this.plannedCalls.set(operation, remaining - 1);
    }
    const base = this.route(operation);
    const route =
      kind === "model" ? meshRoute(base, parameters["maxTriangles"] as number | undefined) : base;
    if (kind === "animate" && route.perClip && Array.isArray(parameters["clips"]))
      forecastUsd = route.estimatedCostUsd * parameters["clips"].length;
    if (
      (kind === "image" || kind === "model" || kind === "audio" || kind === "video") &&
      this.provider instanceof ProviderSet
    )
      this.provider.checkPrompt(prompt, operation);
    const served = this.serve(route, operation);
    const name = routeName(served.id, operation, route.model);
    // The backstop for an image or sound no plan step declared: refused before it is reserved.
    const local = new Map(
      [...references, ...(styleSent ?? [])].flatMap((r) => {
        // A reference named by its file, or as a frame of it (`walk.png#frame-2`), is looked up
        // too, should its maker have lost the mark.
        const image = r.local ?? (isAbsolute(r.path) ? localImageNamed(r.path) : undefined);
        return image ? [[`${image.sha256}\0${image.path}`, image] as const] : [];
      }),
    );
    for (const { path } of audioInputs?.files ?? []) {
      const sound = localImageNamed(path);
      if (sound) local.set(`${sound.sha256}\0${sound.path}`, sound);
    }
    refuseLocal(
      [...local.values()].map((image) => ({
        ...image,
        command: currentCommand() ?? "the command",
        route: name,
      })),
    );
    // A photo leaves only on an operation declared to carry one, so what init says of a
    // provider (`providerFacts`) holds for every call.
    if (references.some((r) => r.photo) && !OPERATION_SENDS[operation]?.includes("photos"))
      throw new CallRefusedError(
        operation,
        "it carries a photo, and OPERATION_SENDS (src/routes.ts) does not list photos for it",
      );
    const scope = currentRunScope();
    const journal = scope?.journal;
    const callKey = journal?.key({
      operation,
      provider: served.id,
      model: route.model,
      prompt,
      referenceHashes: [
        ...references.map((r) => r.sha256),
        ...(audioInputs?.files.map((f) => f.sha256) ?? []),
      ],
      ...(audioInputs?.edit !== undefined && { edit: audioInputs.edit }),
      ...(seed !== undefined && { seed }),
      ...(this.index !== undefined && { index: this.index }),
      ...(route.keyedProviderOptions !== undefined && {
        providerOptions: route.keyedProviderOptions,
      }),
      ...(route.keyedRouteOptions !== undefined && { routeOptions: route.keyedRouteOptions }),
      ...(keyedParameters !== undefined && { parameters: keyedParameters }),
    });
    const journaled = callKey === undefined ? undefined : journal?.read(callKey);
    const replay =
      journaled && accept
        ? accept(journaled.result as Result, journaled.record, journaled.priorReadings ?? [])
        : true;
    if (journaled !== undefined && replay !== true) {
      if (replay && replay.forecastUsd !== undefined) forecastUsd = replay.forecastUsd;
      // The ledger's per-key reconciliation subtracts the journal's recorded cost, so the refused
      // answer's spend would otherwise go uncounted in this run.
      this.budget.addPrior(
        journaled.record.costUsd ?? 0,
        `the refused journaled ${operation} call`,
      );
      this.priorCredits(served.id, journaled.record);
    } else if (journaled !== undefined) {
      // Answered before in this run: nothing is reserved or paid again. A job record a crash left
      // beside the answer has served its purpose.
      journal?.removeJob(callKey!);
      this.budget.addPrior(journaled.record.costUsd ?? 0, `the journaled ${operation} call`);
      this.priorCredits(served.id, journaled.record);
      if (journaled.emptyAttempt) this.keep(journaled.emptyAttempt);
      this.keep(journaled.record);
      this.onAnswer?.(operation, forecastUsd ?? route.estimatedCostUsd);
      scope?.onCall?.({ operation, reused: true });
      return { result: journaled.result as Result, record: journaled.record };
    }
    if (this.replayFailures && callKey) {
      const failure = journal?.failure(callKey);
      if (failure) {
        for (const record of failure.attempts ?? []) this.keep(record);
        if (failure.emptyImage)
          throw EmptyImageError.replay(failure.emptyImage, failure.attempts?.at(-1));
        throw new ProviderError(`The optional ${operation} call failed earlier in this run`);
      }
    }
    // Paid-ness is the adapter's: only a paid call needs a declared limit and reaches the ledger.
    const billing = billingOf(served.provider, kind);
    assertLimitDeclared(billing);
    // Checked where money is spent: a paid call needs the clearance the executor built (exit 8).
    if (billing.paid && scope?.clearance === undefined)
      throw new ConfirmationError(
        "confirmation_required",
        `refused: the paid ${operation} call has no confirmed spend; run it through its command, which asks a person or reads their confirmation`,
      );
    // The route's estimate, or the call's own forecast, is the ceiling: the most one call may cost.
    const ceilingUsd = forecastUsd ?? route.estimatedCostUsd;
    // The one place a request is built: no image reaches it but through `leaving`, which
    // is waited for only when an image must be decoded, so calls keep the order they start in.
    const leave = references.map(leaving);
    const sent = request(
      route,
      leave.some((ref) => ref instanceof Promise)
        ? await Promise.all(leave)
        : (leave as LoadedReference[]),
    );
    let estimated: number | undefined;
    // After confirmation and before reserving: the provider's own estimate may only lower it.
    const amount = async (): Promise<number> => {
      const estimate = served.provider.estimate?.bind(served.provider);
      if (estimate === undefined) return ceilingUsd;
      if (estimated === undefined) {
        let value: number;
        try {
          value = await estimate(sent, kind);
        } catch (error) {
          throw providerError(operation, error);
        }
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
          throw new ProviderError(
            `provider "${served.id}" estimated the ${operation} call at ${String(value)}, not a cost in USD`,
          );
        if (value > ceilingUsd + 1e-9)
          throw new EstimateAboveCeilingError(name, operation, value, ceilingUsd);
        estimated = value;
      }
      return Math.min(estimated, ceilingUsd);
    };
    let firstFailure: ProviderError | undefined;
    const reserve = async (): Promise<Reservation> => {
      const amountUsd = await amount();
      // No call starts after a fatal error in the `runConcurrently` it runs in: checked after the
      // estimate is awaited, right before the synchronous reservation.
      throwIfStopped();
      throwIfCancelled(scope?.signal, operation);
      // A run let in past a spend hold only collects the jobs it had submitted.
      if (billing.paid && scope?.spendHold !== undefined) throw scope.spendHold;
      try {
        this.beforeOptionalCall?.(amountUsd);
        return this.budget.reserve(
          amountUsd,
          `the ${operation} call`,
          billing.paid ? name : undefined,
          {
            provider: served.id,
            ...(journal !== undefined && { runId: journal.runId }),
            ...(callKey !== undefined && { callKey }),
            ceilingUsd,
          },
        );
      } catch (error) {
        // A billed failure can exhaust the cap. No retry was sent, so retain its cause.
        if (!this.beforeOptionalCall && firstFailure && error instanceof BudgetExceededError)
          throw firstFailure;
        throw error;
      }
    };
    const offered = served.provider.jobs?.[kind] as
      | JobProvider<CallTypes[K][0], Result>
      | undefined;
    // A provider whose models differ (Stable Audio 2.5 direct, 3.0 queued) declines a request.
    const jobs = offered?.serves?.(sent) === false ? undefined : offered;
    let startedAt = this.now().toISOString();
    const makeRecord = (
      result: Result,
      costUsd: number,
      reported: number | undefined,
      overrun?: CallRecord["overrun"],
    ): CallRecord => {
      const usedSeed = result.seed ?? seed;
      const output = outputOf?.(result);
      return {
        modelDeclarations: modelDeclarationRecord(route.modelDeclarations),
        ...(route.useLimits && { useLimits: structuredClone(route.useLimits) }),
        operation,
        ...(roleOf(operation) === undefined && {
          makesMedia: kind !== "vision" && kind !== "decide",
        }),
        model: route.model,
        route: name,
        prompt,
        parameters,
        referenceHashes: references.map((r) => r.sha256),
        ...(audioInputs !== undefined &&
          audioInputs.files.length > 0 && {
            inputAudio: audioInputs.files.map((f) => ({
              role: f.role,
              sha256: f.sha256,
              mediaType: f.mediaType,
            })),
          }),
        ...(audioInputs?.edit !== undefined && { edit: audioInputs.edit }),
        ...(styleSent !== undefined &&
          styleSent.length > 0 && {
            styleReferences: styleSent.map(recordedReference),
          }),
        ...(promptLayout !== undefined && { promptLayout }),
        ...(output !== undefined && { output }),
        ...(usedSeed !== undefined && { seed: usedSeed }),
        requestId: result.requestId,
        requestIdSource: result.requestIdSource ?? "provider",
        startedAt,
        finishedAt: this.now().toISOString(),
        costUsd: !billing.paid && route.codexSound ? null : costUsd,
        costSource:
          !billing.paid && route.codexSound
            ? "plan"
            : reported === undefined
              ? "estimate"
              : "provider",
        ...(result.sound && { sound: result.sound }),
        ...(result.credits !== undefined && { credits: result.credits }),
        ...(result.tokens !== undefined && { tokens: result.tokens }),
        ...(result.upstream !== undefined && { upstream: result.upstream }),
        ...(result.description !== undefined && { description: result.description }),
        ...(overrun !== undefined && { overrun }),
        ...(route.providerTerms !== undefined && { providerTerms: route.providerTerms }),
        ...(route.providerTermsAsOf !== undefined && {
          providerTermsAsOf: route.providerTermsAsOf,
        }),
        ...(route.outputGrant !== undefined && {
          // The plan the account was on when it made the output (an ElevenLabs tier) is the grant's.
          outputGrant: {
            ...structuredClone(route.outputGrant),
            ...(result.plan !== undefined && { plan: result.plan }),
          },
        }),
        ...(route.trainingOptOut !== undefined && {
          trainingOptOut: { ...route.trainingOptOut, source: "declared by the developer" as const },
        }),
      };
    };
    const emptyAttempts: CallRecord[] = [];
    let result: Result;
    let reservation: Reservation;
    try {
      if (jobs !== undefined) {
        ({ result, reservation } = await this.job(jobs, sent, {
          operation,
          provider: served.id,
          reserve,
          ...(callKey !== undefined && { callKey }),
          ...(journal !== undefined && { journal }),
          ...(scope?.signal !== undefined && { signal: scope.signal }),
          ...(scope?.spendHold !== undefined && billing.paid && { spendHold: scope.spendHold }),
          ...(billing.reconcile === "lookup" &&
            billing.callCost !== undefined && { failedCost: billing.callCost }),
          ...(billing.callCredits !== undefined && { failedCredits: billing.callCredits }),
          settlesReported: billing.settle === "reported",
          ceiling: billing.paid ? { ceilingUsd, provider: served.id, route: name } : undefined,
        }));
      } else {
        for (let attempt = 0; ; attempt++) {
          if (attempt > 0) startedAt = this.now().toISOString();
          reservation = await reserve();
          try {
            result = await direct(served.provider, sent);
            if (kind === "image" && !(result as CallTypes["image"][1]).images.length)
              throw new EmptyImageError(`the ${operation} call`, result);
            break;
          } catch (error) {
            // A failed call may still have been billed: it settles at the cost the provider reports for
            // it where the adapter settles at reported cost, else at what was reserved, so the cap stays
            // safe. A rate-limit refusal did no work, and is not counted. The provider's ID for the
            // failed request goes with it, so reconcile can look its cost up; a cost above the route's
            // estimate holds later paid runs as a successful call's does.
            const failed = error instanceof ProviderError ? error : undefined;
            const failedCost = billing.settle === "reported" ? failed?.costUsd : undefined;
            const spent = rateLimited(error) ? 0 : (failedCost ?? reservation.amountUsd);
            const hold = this.budget.settle(reservation, spent, {
              requestId: error instanceof ProviderQuotaError ? error.requestId : failed?.requestId,
              ceiling: billing.paid ? { ceilingUsd, provider: served.id, route: name } : undefined,
            });
            if (hold !== undefined)
              this.log(
                `spend hold ${hold.id}: ${hold.why}; paid runs are refused until it is acknowledged`,
              );
            if (kind === "image" && error instanceof EmptyImageError) {
              const receipt: CallTypes["image"][1] = {
                images: [],
                requestId: error.requestId ?? randomUUID(),
                requestIdSource: error.requestId === undefined ? "local" : "provider",
              };
              const record = makeRecord(receipt as Result, spent, failedCost);
              emptyAttempts.push(record);
              this.keep(record);
              if (attempt !== 0 || !error.retryable) throw error;
              firstFailure = error;
              continue;
            }
            const failure = providerError(operation, error);
            if (!(failure instanceof ProviderError) || (kind !== "vision" && kind !== "decide"))
              throw failure;
            const delay = retryDelay(failure, attempt);
            if (delay === undefined) throw failure;
            firstFailure ??= failure;
            await this.polling.sleep(delay);
          }
        }
      }
    } catch (error) {
      if (this.replayFailures && error instanceof ProviderError && journal && callKey) {
        journal.markFailed(
          callKey,
          emptyAttempts.length
            ? {
                attempts: emptyAttempts,
                emptyImage: error instanceof EmptyImageError ? error.failure : undefined,
              }
            : undefined,
        );
        await scope?.checkpoint?.(`calls/${callKey}.failed`);
      }
      throw error;
    }
    // `reported` settles at the cost in the result, `declared` (or none reported) at the reservation.
    const reported = billing.settle === "reported" ? result.costUsd : undefined;
    // Else the adapter's own figure, if it gives one, never above what was reserved.
    const ownEstimate =
      result.estimateUsd !== undefined && Number.isFinite(result.estimateUsd)
        ? Math.min(Math.max(result.estimateUsd, 0), reservation.amountUsd)
        : reservation.amountUsd;
    const costUsd = reported ?? ownEstimate;
    // The provider's own request ID ties the ledger entry to the provider's usage (reconcile).
    const providerId = result.requestIdSource === "local" ? undefined : result.requestId;
    // A paid call settled above its estimate holds later paid runs only when it breaks a confirmed cap.
    const hold = this.budget.settle(reservation, costUsd, {
      requestId: providerId,
      ceiling: billing.paid ? { ceilingUsd, provider: served.id, route: name } : undefined,
      credits:
        result.credits !== undefined
          ? { credits: result.credits, estimated: reported === undefined }
          : undefined,
    });
    if (hold !== undefined)
      this.log(
        `spend hold ${hold.id}: ${hold.why}; paid runs are refused until it is acknowledged`,
      );
    // Settled above its reservation: the route's forecast is wrong (docs/decisions/billing.md#billing-separates-where-cost-comes-from-and-whether-it-can-be-looked-up-core-decides-what-is-paid).
    const overrun =
      costUsd > reservation.amountUsd + 1e-9
        ? { model: route.model, reservedUsd: reservation.amountUsd, settledUsd: costUsd }
        : undefined;
    if (overrun !== undefined)
      this.log(
        `overrun: the ${operation} call on ${overrun.model} settled at $${costUsd.toFixed(4)}, above its $${overrun.reservedUsd.toFixed(4)} reservation; route ${name}'s forecast is wrong`,
      );
    const record = makeRecord(result, costUsd, reported, overrun);
    if (kind === "video" && route.model === museVideo.model) {
      const clip = (result as VideoResult).video;
      const { silentVideo } = await import("./silent-video.ts");
      // Only a completed remux can rule out video. Local failures leave the job resumable.
      const video = await silentVideo(clip.bytes, this.videoDecode);
      if (video) {
        result = { ...result, video };
      } else {
        parameters["unreadableVideoSha256"] = createHash("sha256").update(clip.bytes).digest("hex");
        result = { ...result, video: { mediaType: clip.mediaType, bytes: new Uint8Array() } };
      }
    }
    this.keep(record);
    if (journal !== undefined && callKey !== undefined) {
      journal.write({
        callKey,
        operation,
        provider: served.id,
        model: route.model,
        record,
        emptyAttempt: emptyAttempts[0],
        ...(replay &&
          replay !== true &&
          replay.priorReadings && { priorReadings: replay.priorReadings }),
        result,
      });
      // The answer is journaled: the job's record has served its purpose.
      if (jobs !== undefined) {
        const key = jobs.releaseReceipt && journal.readJob(callKey)?.key;
        journal.removeJob(callKey);
        if (key) await jobs.releaseReceipt?.(key).catch(() => {});
      }
      await scope?.checkpoint?.(`calls/${callKey}.json`);
      scope?.onCall?.({ operation, reused: false });
    }
    this.onAnswer?.(operation, ceilingUsd);
    return { result, record };
  }

  /**
   * Appends a call's record here and to every `collectCalls` scope the call was made in. Inside a
   * `concurrentCalls` task the record goes to the scopes inside the task at once and is held for
   * the rest, which receive it when the task's records are released in input order.
   */
  private keep(record: CallRecord): void {
    for (let sink = collecting.getStore(); sink !== undefined; sink = sink.outer) {
      if (sink.held !== undefined) {
        sink.held.push(() => this.keep(record));
        return;
      }
      sink.into.push(record);
    }
    this.records.push(record);
  }

  /**
   * A call served as a queued job (design section 9): reserve, journal the intent (key, ledger
   * reservation, attempt), submit, journal the handle, poll with backoff up to the deadline, and
   * return the result with the reservation for the caller to settle. A resumed run adopts the
   * journaled job and its reservation; a failed job is retried with a new attempt key. Stopping
   * (a kill, the deadline, `unknown`) leaves the job journaled and its reservation open.
   */
  private async job<Request, Result extends ProviderResult>(
    jobs: JobProvider<Request, Result>,
    request: Request,
    call: {
      operation: string;
      provider: string;
      reserve: () => Promise<Reservation>;
      callKey?: string;
      journal?: Journal;
      signal?: AbortSignal;
      spendHold?: Error;
      /** What the provider charged a failed job, when it looks that up (`reconcile: "lookup"`). */
      failedCost?: (handle: string) => Promise<number | null | undefined>;
      /** The credits a failed job consumed, for a provider that meters in credits. */
      failedCredits?: (handle: string) => Promise<number | null | undefined>;
      /** The paid route's ceiling: a failed job's settle is checked against the caps as any is. */
      ceiling?: SettleCeiling | undefined;
      /** The adapter settles at reported cost: a looked-up charge above $0 is then the cost. */
      settlesReported?: boolean;
    },
  ): Promise<{ result: Result; reservation: Reservation }> {
    const { operation, journal, callKey } = call;
    const journaling = journal !== undefined && callKey !== undefined;
    if (jobs.journalVersion) journal?.checkJobVersion(call.provider, jobs.journalVersion);
    const runId = journal?.runId ?? `unjournaled-${randomUUID()}`;
    const save = async (entry: JobEntry): Promise<JobEntry> => {
      if (journaling) {
        journal.writeJob(entry);
        await currentRunScope()?.checkpoint?.(`calls/${entry.callKey}.job.json`);
      }
      return entry;
    };
    const where = journaling ? ` (${join(journal.dir, `${callKey}.job.json`)})` : "";
    // Reserve, journal the intent, submit, journal the handle.
    const submit = async (attempt: number): Promise<[JobEntry, Reservation]> => {
      const reserved = await call.reserve();
      // Equal requests in different projects can share a run id and state directory.
      const key = jobKey(jobs.releaseReceipt ? randomUUID() : runId, callKey ?? operation, attempt);
      const intent = await save({
        callKey: callKey ?? "",
        operation,
        provider: call.provider,
        ...(jobs.journalVersion && { journalVersion: jobs.journalVersion }),
        attempt,
        key,
        ...(reserved.ledgerId !== undefined && { reservationId: reserved.ledgerId }),
        reservedUsd: reserved.amountUsd,
      });
      let handle: string;
      try {
        handle = await this.submitPaced(jobs, request, key, call.signal);
      } catch (error) {
        if (error instanceof LocalJobRefusal || refusedSubmit(error)) {
          // A provider can bill a refusal. Local checks and rate limits did no paid work.
          const free = error instanceof LocalJobRefusal || rateLimited(error);
          this.budget.settle(reserved, free ? 0 : reserved.amountUsd);
          await save({ ...intent, failed: true });
          throw providerError(operation, error);
        }
        // Lost on the way (no answer, no task id, a server error): the provider may hold the job.
        // The intent stays journaled with its reservation open, like a crash before the handle.
        throw lostSubmit(key, error);
      }
      return [await save({ ...intent, handle, submittedAt: this.now().toISOString() }), reserved];
    };
    const lostSubmit = (key: string, cause?: unknown): JobStoppedError => {
      const detail = cause instanceof Error ? `: ${cause.message}` : "";
      if (jobs.find === undefined && jobs.dedupesByKey !== true)
        return new JobStoppedError(
          `stopped: the ${operation} call's job (key ${key}) may have reached provider "${call.provider}" with no handle journaled${detail}, and the provider can neither find a job by its key nor deduplicate one, so submitting again could pay twice. A person checks the provider's own jobs, then deletes the job record${where} to submit it again`,
          { cause },
        );
      return new JobStoppedError(
        `stopped: the ${operation} call's job (key ${key}) may have reached provider "${call.provider}" with no handle journaled${detail}; it stays journaled with its reservation: repeat the request to find it by its key or submit it again under the same key`,
        { cause },
      );
    };

    let entry = journaling
      ? journal.readJob(callKey, jobs.releaseReceipt ? call : undefined)
      : undefined;
    let reservation: Reservation;
    if (entry !== undefined && entry.failed !== true) {
      // An earlier attempt of this run reserved and journaled this job: adopt both.
      const { key } = entry;
      if (entry.handle === undefined && jobs.find === undefined && jobs.dedupesByKey !== true)
        throw lostSubmit(key);
      reservation = this.budget.adopt(entry.reservedUsd, entry.reservationId);
      if (entry.handle === undefined) {
        let handle: string | undefined;
        try {
          handle = await jobs.find?.(key);
        } catch (error) {
          throw lostSubmit(key, error);
        }
        if (handle === undefined) {
          if (call.spendHold !== undefined) throw call.spendHold;
          // A cancelled run submits nothing more: the intent stays journaled with its reservation.
          throwIfCancelled(call.signal, operation);
          // Never accepted (find names none), or accepted and deduplicated by its key.
          try {
            handle = await jobs.submit(request, { key });
          } catch (error) {
            throw lostSubmit(key, error);
          }
        }
        entry = await save({ ...entry, handle, submittedAt: this.now().toISOString() });
      }
    } else {
      [entry, reservation] = await submit((entry?.attempt ?? 0) + 1);
    }
    for (;;) {
      const handle = entry.handle as string;
      const status = await this.poll(jobs, handle, operation, where, call.signal);
      if (status === "done") {
        try {
          return { result: await jobs.result(handle, request), reservation };
        } catch (error) {
          throw collectStop(operation, handle, where, error);
        }
      }
      // A failed job may still have been billed: it settles at $0 when the provider looks up its
      // cost as $0, at the looked-up cost where the adapter settles at reported cost, else at what
      // was reserved, so the cap stays safe. A metered job keeps the credits it consumed, its
      // dollars an estimate when no lookup priced them.
      const charged = await call.failedCost?.(handle).catch(() => undefined);
      const priced =
        charged === 0 ||
        (call.settlesReported === true &&
          typeof charged === "number" &&
          Number.isFinite(charged) &&
          charged > 0);
      const credits = await call.failedCredits?.(handle).catch(() => undefined);
      const hold = this.budget.settle(reservation, priced ? charged : reservation.amountUsd, {
        requestId: priced ? handle : undefined,
        ceiling: call.ceiling,
        credits: credits !== undefined ? { credits, estimated: !priced } : undefined,
      });
      if (hold !== undefined)
        this.log(
          `spend hold ${hold.id}: ${hold.why}; paid runs are refused until it is acknowledged`,
        );
      entry = await save({ ...entry, failed: true });
      if (entry.attempt >= JOB_ATTEMPTS)
        throw new ProviderError(
          `the ${operation} call's job failed ${entry.attempt} times (last ${handle}); repeating the request submits it again`,
        );
      [entry, reservation] = await submit(entry.attempt + 1);
    }
  }

  /**
   * Submits a job, and while the provider refuses it for a rate limit (a 429 that is no quota
   * refusal: Tripo's concurrency limit, code 2000) waits and submits it again under the same key and
   * reservation: the refusal made no job. Each wait is the provider's `Retry-After`, else a backoff
   * from 5 s doubling to 60 s; at most `SUBMIT_PACING.tries` submits within `totalMs` of waiting,
   * after which the last refusal is thrown. A run stopped meanwhile stops here, submitting nothing.
   */
  private async submitPaced<Request, Result>(
    jobs: JobProvider<Request, Result>,
    request: Request,
    key: string,
    signal?: AbortSignal,
  ): Promise<string> {
    let waited = 0;
    let backoff = SUBMIT_PACING.firstMs;
    for (let tries = 1; ; tries++) {
      try {
        return await jobs.submit(request, { key });
      } catch (error) {
        if (!rateLimited(error) || tries >= SUBMIT_PACING.tries) throw error;
        const wait = (error as ProviderError).retryAfterMs ?? backoff;
        if (waited + wait > SUBMIT_PACING.totalMs) throw error;
        await this.polling.sleep(wait);
        waited += wait;
        backoff = Math.min(SUBMIT_PACING.maxMs, backoff * 2);
        try {
          throwIfStopped();
        } catch {
          // Stopped by another task's failure: the refusal stands, with nothing submitted.
          throw error;
        }
        // Cancelled while it waited (a stopped task): the refusal stands, its reservation settles
        // at $0, and nothing is submitted after the cancel.
        if (signal?.aborted) throw error;
      }
    }
  }

  /**
   * Polls a job until it is done or failed, waiting longer between checks up to the deadline.
   * `unknown` stops for a person and the deadline stops resumable; both leave the job journaled.
   */
  private async poll<Request, Result>(
    jobs: JobProvider<Request, Result>,
    handle: string,
    operation: string,
    where: string,
    signal?: AbortSignal,
  ): Promise<"done" | "failed"> {
    const { firstMs, maxMs, deadlineMs, sleep } = this.polling;
    let waited = 0;
    let delay = firstMs;
    for (;;) {
      let status: JobStatus;
      try {
        status = await jobs.status(handle);
      } catch (error) {
        throw collectStop(operation, handle, where, error);
      }
      if (status === "done" || status === "failed") return status;
      if (status === "unknown")
        throw new JobStoppedError(
          `stopped: the provider reports the ${operation} call's job ${handle} in an unknown state. A person checks it with the provider; repeating the request collects it once the provider knows it, and deleting the job record${where} submits it again`,
        );
      if (status !== "queued" && status !== "running")
        throw new ProviderError(
          `the ${operation} call's job ${handle} reported status ${String(status)}`,
        );
      if (waited >= deadlineMs)
        throw new JobStoppedError(
          `the ${operation} call's job ${handle} is still ${status} after ${Math.round(waited / 1000)} s; it stays journaled with its reservation: repeat the request to collect it without paying again`,
        );
      if (signal?.aborted)
        throw new JobStoppedError(
          `stopped: the run was cancelled with the ${operation} call's job ${handle} still ${status}; it stays journaled with its reservation: repeat the request to collect it without paying again`,
        );
      const wait = Math.min(delay, deadlineMs - waited);
      await sleep(wait);
      waited += wait;
      delay = nextPollDelay(delay, { firstMs, maxMs });
    }
  }
  /**
   * The typed parameters of an image call, checked before anything is looked up, reserved or sent:
   * each passed one must be mapped by the serving provider's adapter, and the palette must lie
   * inside the project and be readable. Undefined when none is passed.
   */
  private async output(
    operation: string,
    route: Route,
    given: CallParameters | undefined,
  ): Promise<{ keyed: KeyedCallParameters; sent: ImageOutputParameters } | undefined> {
    const passed = checkCallParameters(given, operation);
    if (passed.length === 0 || given === undefined) return undefined;
    const served = this.serve(route, operation);
    let supported: readonly string[] | undefined;
    let adapter: string;
    if (this.provider instanceof ProviderSet) {
      const configured = this.provider.get(served.id);
      supported = configured?.adapter.parameters;
      adapter = configured?.adapter.id ?? "";
    } else {
      supported = served.provider.parameters;
      adapter = served.provider.billing.adapter;
    }
    for (const name of passed)
      if (!(supported ?? []).includes(name))
        throw new RouteUnavailableError(
          operation,
          `route unavailable: the ${operation} call passes ${name}, which provider "${served.id}" (${adapter} adapter) does not map; route ${operation} to a provider whose adapter declares it`,
        );
    const { size, tiling, palette } = given;
    let file: { path: string; sha256: string; bytes: Uint8Array } | undefined;
    if (palette !== undefined) {
      requireInsideProject([palette.path], palette.dir, `the ${operation} call's palette`);
      const full = resolve(palette.dir, palette.path);
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await readFile(full));
      } catch (error) {
        throw new InputError(`the ${operation} call's palette ${full} cannot be read`, {
          cause: error,
        });
      }
      file = {
        path: palette.path,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        bytes,
      };
    }
    return {
      keyed: {
        ...(size !== undefined && { size: { ...size } }),
        ...(tiling !== undefined && { tiling: { ...tiling } }),
        ...(file !== undefined && { palette: { path: file.path, sha256: file.sha256 } }),
      },
      sent: {
        ...(size !== undefined && { size: { ...size } }),
        ...(tiling !== undefined && { tiling: { ...tiling } }),
        ...(file !== undefined && { palette: file }),
      },
    };
  }

  /**
   * `image`, with the prompt the file's provenance records: on the labelled layout the text
   * the call sent, else `prompt` as given.
   */
  async imageSent(
    ...args: Parameters<Caller["image"]>
  ): Promise<{ image: ImageInput; prompt: string }> {
    const calls: CallRecord[] = [];
    const image = await collectCalls(calls, () => this.image(...args));
    const record = calls.at(-1);
    return { image, prompt: record?.promptLayout === "labelled" ? record.prompt : args[1] };
  }

  /** An image generation or reference-guided edit; references are sent in order. */
  async image(
    operation: string,
    prompt: string,
    references: LoadedReference[],
    seed?: number,
    options: {
      reserveAtLeastUsd?: number;
      mask?: LoadedReference;
      parameters?: CallParameters;
      /**
       * The labelled layout, one label per reference: used only on a route to a Gemini
       * image model (`Route.imageModel`), where a call without one gets `plainLayout`; every other
       * route sends `prompt` and `references` flat.
       */
      layout?: PromptLayout;
      frame?: { width: number; height: number };
      /** A full-frame still: the route's `background` options ask `opaque` for this call. */
      opaque?: boolean;
      /** A lighting edit takes its style from the finished scene alone. */
      omitStyleReferences?: boolean;
      /**
       * A cut-out: on a route with `nativeAlpha` whose model draws a transparent
       * background, ask for one (`nativeAlphaRoute`); any other route asks as it always did. An
       * opaque answer is no mismatch: the caller removes the background itself.
       */
      transparent?: boolean;
    } = {},
  ): Promise<ImageInput> {
    const { mask } = options;
    const own = shapedImageRoute(this.route(operation), options.frame);
    const native =
      options.transparent === true && options.opaque !== true ? nativeAlphaRoute(own) : undefined;
    const route = options.opaque === true ? opaqueRoute(own) : (native ?? own);
    // The provider options the request sends on the route the call is served on.
    const sentOptions = (r: Route) =>
      (options.opaque === true
        ? opaqueRoute(r)
        : native !== undefined
          ? (nativeAlphaRoute(r) ?? r)
          : r
      ).providerOptions;
    /** The call's own first reference: the image an edit changes, before any style reference. */
    const edited = references[0];
    const layout =
      route.imageModel === undefined
        ? undefined
        : (options.layout ?? plainLayout(prompt, references));
    if (layout !== undefined && layout.labels.length !== references.length)
      throw new Error(
        `the ${operation} call's layout labels ${layout.labels.length} references of ${references.length}`,
      );
    const used = new Set([...references, ...(mask ? [mask] : [])].map((r) => r.sha256));
    // Leave room for the edit's inputs before appending optional style images.
    const maskImages = mask === undefined ? 0 : 1;
    const remaining =
      (route.imagePricing?.maxReferences ?? Infinity) - references.length - maskImages;
    if (remaining < 0)
      throw new RouteUnavailableError(
        operation,
        `route unavailable: ${route.model} takes at most ${route.imagePricing?.maxReferences} reference images`,
      );
    const styleSent: LoadedReference[] = [];
    if (
      !options.omitStyleReferences &&
      this.styleReferences?.operations.includes(operation) &&
      (route.styleReferences ?? 0) > 0
    ) {
      for (const ref of this.styleReferences.references) {
        if (styleSent.length >= Math.min(remaining, route.styleReferences ?? 0)) break;
        if (used.has(ref.sha256)) continue;
        used.add(ref.sha256);
        styleSent.push(ref);
      }
    }
    let parts: ImagePart[] | undefined;
    if (layout !== undefined) {
      // The look first, each image just after its label, the subject last; the prompt is the
      // text parts joined. The call's own references go before the style references, so the
      // images nearest the subject text are the game's art, not a subject reference's rendering, and a styled call closes by restating where the rendering comes from.
      const own = references;
      references = [...own, ...styleSent];
      const intro = layout.style === "" ? STYLE_REFERENCE_PLAIN_LEAD : STYLE_REFERENCE_LEAD;
      const lead = styleSent.length > 0 ? [layout.style, intro] : [layout.style];
      const label = (l: LayoutLabel): string =>
        typeof l === "string" ? l : styleSent.length > 0 ? l.styled : l.plain;
      parts = [
        ...(lead.some((t) => t !== "") ? [{ text: lead.filter((t) => t !== "").join("\n") }] : []),
        ...own.flatMap((_r, i) => [{ text: label(layout.labels[i]!) }, { reference: i }]),
        ...styleSent.flatMap((_r, i) => [
          { text: STYLE_REFERENCE_LABEL },
          { reference: own.length + i },
        ]),
        {
          text:
            styleSent.length > 0 ? `${layout.subject}\n${STYLE_REFERENCE_CLOSE}` : layout.subject,
        },
      ];
      prompt = parts.flatMap((p) => ("text" in p ? [p.text] : [])).join("\n");
    } else if (styleSent.length > 0) {
      const first = references.length + 1;
      const last = references.length + styleSent.length;
      const which =
        first === last ? `Reference image ${first} is` : `Reference images ${first} to ${last} are`;
      prompt = `${prompt}\n${which} the game's approved art: match their style (rendering, line, shading, palette and detail), never their subjects.`;
      references = [...references, ...styleSent];
    }
    // A model that takes a mask is sent it after one more text part, its label: the prompt
    // recorded and forecast is every text part the call sends; the provider adds the label itself.
    const sentPrompt = prompt;
    if (sendsMask(route.model, references.length, mask !== undefined))
      prompt = `${prompt}\n${MASK_LABEL}`;
    const output = await this.output(operation, route, options.parameters);
    const sendSeed = route.supportsSeed ? seed : undefined;
    // A language-served image model: its settings and the call's own worst-case forecast.
    let languageImage: LanguageImageSettings | undefined;
    let forecastUsd: number | undefined;
    if (route.imageModel !== undefined) {
      const name = routeName(this.serve(route, operation).id, operation, route.model);
      const sent = languageImageSettings(
        route.model,
        route.imageModel,
        route.size,
        route.providerOptions,
        route.inputShaped === true ? editedShape(edited) : undefined,
      );
      if ("refused" in sent)
        throw new RouteUnavailableError(
          operation,
          `route unavailable: route ${name} ${sent.refused}`,
        );
      // A mask is one more input image.
      const images = references.length + maskImages;
      if (images > route.imageModel.maxReferences)
        throw new RouteUnavailableError(
          operation,
          `route unavailable: route ${name} takes at most ${route.imageModel.maxReferences} reference images, and the ${operation} call sends ${images}`,
        );
      languageImage = sent.settings;
      forecastUsd = imageForecastUsd(route.imageModel, {
        promptBytes: Buffer.byteLength(prompt),
        references: images,
        ...(languageImage.imageSize !== undefined && { imageSize: languageImage.imageSize }),
      });
    }
    // What the call asks of its output, compared after it with what came back.
    const requested = requestedOutput(route, languageImage);
    const compared = this.serve(route, operation).provider.outputChecked !== false;
    // Never above the route's estimate, which `resolveRoute` holds at or above the worst case.
    if (route.imagePricing !== undefined)
      forecastUsd = Math.min(
        route.estimatedCostUsd,
        imagePricingForecastUsd(route.imagePricing, {
          promptBytes: Buffer.byteLength(prompt),
          references: references.length + maskImages,
          ...(requested.size !== undefined && { size: requested.size }),
          ...(requested.quality !== undefined && { quality: requested.quality }),
        }),
      );
    const parameters: Record<string, unknown> = {
      ...(route.size !== undefined && { size: route.size }),
      ...(languageImage !== undefined && { languageImage }),
      ...(sendSeed !== undefined && { seed: sendSeed }),
      ...(route.providerOptions !== undefined && { providerOptions: route.providerOptions }),
      references: references.map(recordedReference),
      ...(mask !== undefined && { mask: { path: mask.path, sha256: mask.sha256 } }),
      ...(output !== undefined && { callParameters: output.keyed }),
    };
    const { result, record } = await this.record(
      "image",
      operation,
      prompt,
      // The mask is hashed with the references, so a different mask is a different call.
      mask === undefined ? references : [...references, mask],
      parameters,
      sendSeed,
      (r, sent) =>
        imageRequest({
          model: r.model,
          prompt: sentPrompt,
          references: sent.slice(0, references.length).map(bytesOf),
          mask: mask === undefined ? undefined : bytesOf(sent[references.length]!),
          size: route.size,
          seed: sendSeed,
          providerOptions: sentOptions(r),
          output: output?.sent,
          languageImage,
          parts,
        }),
      (provider, request) => callMedia(provider, "image", request),
      output?.keyed,
      undefined,
      styleSent,
      options.reserveAtLeastUsd === undefined
        ? forecastUsd
        : Math.max(options.reserveAtLeastUsd, forecastUsd ?? route.estimatedCostUsd),
      parts !== undefined ? "labelled" : "flat",
      (r) => {
        const made = r.images[0];
        const returned = made === undefined ? undefined : returnedImage(made);
        const mismatches = (
          returned === undefined || !compared
            ? []
            : compareOutput(requested, r.reported, returned, route.imageModel)
        ).filter(
          // A transparent background asked natively and an opaque image returned: the caller mattes it.
          (m) =>
            native === undefined ||
            m.setting !== "background" ||
            returned?.transparent !== false ||
            m.returned !== "opaque",
        );
        return {
          requested,
          ...(r.reported !== undefined && { reported: r.reported }),
          returned: returned ?? { outputFormat: "none" },
          ...(mismatches.length > 0 && { mismatches }),
        };
      },
    );
    const image = result.images[0];
    if (!image) throw new ProviderError(`the ${operation} call returned no image`);
    // Recorded and settled above; a mismatch is never silently kept.
    raiseOutputMismatches(operation, record.route, record.output?.mismatches ?? []);
    return image;
  }

  async speech(
    prompt: string,
    requested: import("./make.ts").Voice,
    options: {
      audioGuidance?: number;
      delivery?: string;
      language?: string;
      durationS?: number;
      seed?: number;
    } = {},
  ): Promise<ImageInput & { voiceId?: string; speechMarks?: import("./make.ts").SpeechMarks }> {
    const route = this.route("speech");
    const voice = voiceSchema.parse(requested);
    const { delivery, language, audioGuidance } = options;
    if (audioGuidance !== undefined) {
      checkAudioParameters({ audioGuidance }, "speech");
      if (!route.codexSound) throw new InputError("audioGuidance requires Codex Sound speech");
    }
    if (delivery && this.provider instanceof ProviderSet)
      this.provider.checkPrompt(delivery, "speech");
    const parameters = {
      voice,
      ...(route.codexSound && {
        ...(audioGuidance !== undefined && { audioGuidance }),
        durationS: options.durationS,
        seed: options.seed,
      }),
      ...(delivery !== undefined && { delivery: direction.delivery.parse(delivery) }),
      ...(language !== undefined && { language: direction.language.parse(language) }),
    };
    const forecast = speechPrice(route, prompt, voice, parameters);
    const request = { model: route.model, prompt, ...parameters };
    const { result } = await this.record(
      "audio",
      "speech",
      prompt,
      [],
      parameters,
      parameters.seed,
      () => request,
      async (provider) => {
        if (!provider.generateSpeech) throw new ProviderError("speech unavailable");
        return provider.generateSpeech(request);
      },
      parameters,
      undefined,
      undefined,
      forecast,
    );
    if (!result.audio || !isWav(result.audio)) throw new ProviderError("speech requires a WAV");
    return { ...result.audio, voiceId: result.sound?.voiceId, speechMarks: result.speechMarks };
  }

  /**
   * One audio generation (docs/extensions.md): the closed AudioParameters set, any other key refused by name; `seed` sent only on a route that has one,
   * and each other parameter only to an adapter that maps it, refused before any spend otherwise.
   * The prompt policy covers the prompt. A route with an audio model's limits
   * refuses a duration outside them before any reservation. The result must be a WAV or an MP3,
   * each checked by its own bytes: anything else is refused at intake, after the call settles (the
   * vendor has charged it).
   */
  async audio(
    operation: string,
    prompt: string,
    options: {
      parameters?: AudioParameters;
      inputs?: AudioInputFile[];
      edit?: Record<string, unknown>;
    } = {},
  ): Promise<ImageInput> {
    const given = checkAudioParameters(options.parameters, operation);
    if (this.provider instanceof ProviderSet)
      for (const section of given.sections ?? [])
        this.provider.checkPrompt(section.description, operation);
    const route = this.route(operation);
    const served = this.serve(route, operation);
    let supported: readonly string[] | undefined;
    let adapter: string;
    if (this.provider instanceof ProviderSet) {
      const configured = this.provider.get(served.id);
      supported = configured?.adapter.audioParameters;
      adapter = configured?.adapter.id ?? "";
    } else {
      supported = served.provider.audioParameters;
      adapter = served.provider.billing.adapter;
    }
    if (given.audioGuidance !== undefined && !route.codexSound)
      throw new RouteUnavailableError(operation, "audioGuidance requires Codex Sound");
    for (const name of ["durationS", "promptInfluence", "sections", "audioGuidance"] as const)
      if (given[name] !== undefined && !(supported ?? []).includes(name))
        throw new RouteUnavailableError(
          operation,
          `route unavailable: the ${operation} call passes ${name}, which provider "${served.id}" (${adapter} adapter) does not map; route ${operation} to a provider whose adapter declares it`,
        );
    const bounds = route.audioModel;
    const name = routeName(served.id, operation, route.model);
    checkAudioDuration(route, given.durationS, `the ${operation} call`, name);
    const inputs = options.inputs ?? [];
    if (inputs.length > 0) {
      if (bounds?.inputAudio === undefined)
        throw new RouteUnavailableError(
          operation,
          `route unavailable: the ${operation} call passes input audio, which route ${name} does not take; route ${operation} to a model that does`,
        );
      for (const input of inputs)
        if (!isWav(input) && !isMp3(input))
          throw new InputError(
            `the ${operation} call's input audio ${input.path} is ${input.mediaType || "an unnamed media type"}, not a WAV or an MP3`,
          );
    }
    const sendSeed = route.supportsSeed ? given.seed : undefined;
    const sent: AudioParameters = {
      ...(given.audioGuidance !== undefined && { audioGuidance: given.audioGuidance }),
      ...(given.sections && { sections: given.sections }),
      ...(given.durationS !== undefined && { durationS: given.durationS }),
      ...(sendSeed !== undefined && { seed: sendSeed }),
      ...(given.promptInfluence !== undefined && { promptInfluence: given.promptInfluence }),
    };
    const keyed = Object.keys(sent).length > 0 ? sent : undefined;
    const parameters: Record<string, unknown> = {
      ...sent,
      ...(route.providerOptions !== undefined && { providerOptions: route.providerOptions }),
    };
    const { result }: { result: AudioResult } = await this.record(
      "audio",
      operation,
      prompt,
      [],
      parameters,
      sendSeed,
      (r) =>
        audioRequest({
          model: r.model,
          prompt,
          audioGuidance: sent.audioGuidance,
          sections: sent.sections,
          durationS: sent.durationS,
          seed: sendSeed,
          promptInfluence: sent.promptInfluence,
          providerOptions: r.providerOptions,
          inputAudio: inputs.map((i) => ({ mediaType: i.mediaType, bytes: i.bytes })),
        }),
      (provider, request) => callMedia(provider, "audio", request, operation),
      keyed,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      inputs.length > 0 || options.edit !== undefined
        ? { files: inputs, ...(options.edit !== undefined && { edit: options.edit }) }
        : undefined,
    );
    const audio = result.audio as ImageInput | undefined;
    if (audio === undefined) throw new ProviderError(`the ${operation} call returned no audio`);
    if (!isWav(audio) && !isMp3(audio))
      throw new ProviderError(
        `refused at intake: the ${operation} call's route ${name} returned ${audio.mediaType || "an unnamed media type"}, not a WAV or an MP3; nothing is decoded from another format`,
      );
    return audio;
  }

  /**
   * One image-to-video generation from a first frame and, optionally, the frame the clip
   * ends on. `seed` is sent only on a route that has one. Returns the clip as the provider made it.
   */
  async video(
    operation: string,
    prompt: string,
    frames: { first: LoadedReference; last?: LoadedReference },
    options: { aspectRatio?: `${number}:${number}`; durationS?: number; seed?: number } = {},
  ): Promise<ImageInput | { mediaType: string; unreadableSha256: string }> {
    const route = this.route(operation);
    const sendSeed = route.supportsSeed ? options.seed : undefined;
    const { first, last } = frames;
    checkLastFrame(route.model, last);
    const frame = (f: LoadedReference) => ({ role: f.role, path: f.path, sha256: f.sha256 });
    const parameters: Record<string, unknown> = {
      ...(options.aspectRatio && { aspectRatio: options.aspectRatio }),
      ...(options.durationS !== undefined && { durationS: options.durationS }),
      ...(sendSeed !== undefined && { seed: sendSeed }),
      ...(route.providerOptions !== undefined && { providerOptions: route.providerOptions }),
      frames: { first: frame(first), ...(last !== undefined && { last: frame(last) }) },
    };
    const { result, record } = await this.record(
      "video",
      operation,
      prompt,
      last === undefined ? [first] : [first, last],
      parameters,
      sendSeed,
      (r, sent) => ({
        model: r.model,
        prompt,
        firstFrame: bytesOf(sent[0]!),
        ...(last !== undefined && { lastFrame: bytesOf(sent[1]!) }),
        ...(options.aspectRatio && { aspectRatio: options.aspectRatio }),
        ...(options.durationS !== undefined && { durationS: options.durationS }),
        ...(sendSeed !== undefined && { seed: sendSeed }),
        ...(r.providerOptions !== undefined && { providerOptions: r.providerOptions }),
      }),
      (provider, request) => {
        const generate = provider.generateVideo?.bind(provider);
        if (!generate) throw new ProviderError(`the provider cannot make video (${operation})`);
        return generate(request);
      },
      options.durationS === undefined ? undefined : { durationS: options.durationS },
    );
    const video = result.video as ImageInput | undefined;
    if (video === undefined) throw new ProviderError(`the ${operation} call returned no video`);
    const unreadableSha256 = record.parameters["unreadableVideoSha256"];
    if (typeof unreadableSha256 === "string")
      return { mediaType: video.mediaType, unreadableSha256 };
    return video;
  }

  /**
   * Image-to-3D from reference views. Each reference's `view` is sent as the view it shows; the result's
   * handle lets a later rig call name the model.
   */
  async model3d(
    operation: string,
    prompt: string,
    views: Array<LoadedReference & { view: string }>,
    seed?: number,
    maxTriangles?: number,
  ): Promise<ModelResult> {
    const route = this.route(operation);
    const sendSeed = route.supportsSeed ? seed : undefined;
    const parameters: Record<string, unknown> = {
      ...(sendSeed !== undefined && { seed: sendSeed }),
      ...(maxTriangles !== undefined && { maxTriangles }),
      ...(route.providerOptions !== undefined && { providerOptions: route.providerOptions }),
      views: views.map((r) => ({ view: r.view, role: r.role, path: r.path, sha256: r.sha256 })),
    };
    const { result } = await this.record(
      "model",
      operation,
      prompt,
      views,
      parameters,
      sendSeed,
      (r, sent) => ({
        model: r.model,
        prompt,
        views: views.map((v, i) => ({ view: v.view, ...bytesOf(sent[i]!) })),
        ...(sendSeed !== undefined && { seed: sendSeed }),
        ...(maxTriangles !== undefined && { maxTriangles }),
        ...(r.providerOptions !== undefined && { providerOptions: r.providerOptions }),
      }),
      (provider, request) => {
        const generate = provider.generateModel?.bind(provider);
        if (!generate) throw new ProviderError(`the provider cannot make 3D models (${operation})`);
        return generate(request);
      },
    );
    return result;
  }

  /** Rigs a model the provider made (by its handle) with the given rig type. */
  async rig3d(operation: string, source: string, rigType: string): Promise<ModelResult> {
    const route = this.route(operation);
    const parameters: Record<string, unknown> = {
      source,
      rigType,
      ...(route.providerOptions !== undefined && { providerOptions: route.providerOptions }),
    };
    const { result } = await this.record(
      "rig",
      operation,
      `rig: ${rigType}`,
      [],
      parameters,
      undefined,
      (r) => ({
        model: r.model,
        source,
        rigType,
        ...(r.providerOptions !== undefined && { providerOptions: r.providerOptions }),
      }),
      (provider, request) => {
        const rig = provider.rigModel?.bind(provider);
        if (!rig) throw new ProviderError(`the provider cannot rig 3D models (${operation})`);
        return rig(request);
      },
    );
    return result;
  }

  /** Retargets library clips onto a rigged model (by its handle). */
  async clips3d(operation: string, source: string, clips: string[]): Promise<ModelResult> {
    const route = this.route(operation);
    const parameters: Record<string, unknown> = {
      source,
      clips,
      ...(route.providerOptions !== undefined && { providerOptions: route.providerOptions }),
    };
    const { result } = await this.record(
      "animate",
      operation,
      `clips: ${clips.join(", ")}`,
      [],
      parameters,
      undefined,
      (r) => ({
        model: r.model,
        source,
        clips,
        ...(r.providerOptions !== undefined && { providerOptions: r.providerOptions }),
      }),
      (provider, request) => {
        const animate = provider.animateModel?.bind(provider);
        if (!animate)
          throw new ProviderError(`the provider cannot animate 3D models (${operation})`);
        return animate(request);
      },
    );
    return result;
  }

  /**
   * A vision-model analysis of images; returns the model's text. `options.json` asks the provider
   * for a JSON answer. `options.accept` says whether a journaled answer may be replayed: one it
   * refuses is not returned again, the call is made anew.
   */
  async vision(
    operation: string,
    prompt: string,
    images: LoadedReference[],
    options?: {
      captionImages?: boolean;
      json?: true;
      responseSchema?: Record<string, unknown>;
      reading?: "short" | "correction" | "joints";
      sparseResponse?: boolean;
      accept?: (
        text: string,
        previous: CallRecord,
        prior: PriorReading[],
      ) => boolean | { priorReadings: PriorReading[] };
      /** Increase a rejected journaled reading's allowance within the confirmed forecast. */
      retryTokens?: number;
      requireComplete?: boolean;
      /** Reproduce a failed round (including truncation) when subsequent calls depend on it. */
      replayRejected?: boolean | undefined;
      /**
       * The most output tokens (thinking included) the call may return. On a route with token
       * prices it is sent, and the call is forecast from what it sends and this cap rather than at
       * the route's estimate; on any other route it is not sent.
       */
      maxOutputTokens?: number;
    },
  ): Promise<string> {
    images = images.map(extensionModelReference);
    const route = this.route(operation);
    const readingForecast = (limit: number) =>
      visionForecastUsd(route, {
        promptBytes: Buffer.byteLength(prompt),
        images: images.length,
        maxOutputTokens: limit,
      });
    const forecastUsd =
      options?.maxOutputTokens === undefined
        ? options?.reading === "correction"
          ? route.correctionUsd
          : options?.reading === "short"
            ? route.shortReadingUsd
            : undefined
        : readingForecast(options.maxOutputTokens);
    const maxOutputTokens = forecastUsd === undefined ? undefined : options?.maxOutputTokens;
    const providerOptions = route.providerOptions;
    const response = {
      ...(options?.sparseResponse && { sparseResponse: true as const }),
      ...(options?.responseSchema && { responseSchema: options.responseSchema }),
    };
    const parameters = {
      ...(options?.captionImages && { captionImages: true }),
      ...response,
      ...(providerOptions !== undefined && { providerOptions }),
      ...(maxOutputTokens !== undefined && { maxOutputTokens }),
      images: images.map((r) => ({ role: r.role, path: r.path, sha256: r.sha256 })),
    };
    const { result } = await this.record(
      "vision",
      operation,
      prompt,
      images,
      parameters,
      undefined,
      (r, sent) =>
        visionRequest({
          model: r.model,
          prompt,
          images: sent.map((ref, i) =>
            options?.captionImages
              ? { ...bytesOf(ref), caption: `<picture number="${i + 1}">${ref.role}</picture>` }
              : bytesOf(ref),
          ),
          providerOptions,
          json: options?.json || options?.responseSchema ? true : undefined,
          ...response,
          maxOutputTokens: parameters.maxOutputTokens,
        }),
      (provider, request) => callMedia(provider, "vision", request),
      undefined,
      !options?.replayRejected && (options?.accept || options?.requireComplete)
        ? (answer, previous, prior) => {
            const decision =
              options.requireComplete && answer.finishReason === "length"
                ? false
                : (options.accept?.(answer.text, previous, prior) ?? true);
            if (decision === true || !options.retryTokens || maxOutputTokens === undefined)
              return decision;
            parameters.maxOutputTokens = options.retryTokens;
            return {
              ...(decision || {}),
              forecastUsd: readingForecast(parameters.maxOutputTokens)!,
            };
          }
        : undefined,
      undefined,
      forecastUsd,
    );
    if (options?.requireComplete && result.finishReason === "length")
      throw new ProviderError(`${operation} reply was cut off at the output token limit`, {
        providerCode: "length",
      });
    return result.text;
  }

  /**
   * A typed decision (Score, Boolean or Choice) about images. The call record carries the decision's
   * label, normalised value, confidence and latency, and one log line reports them with the cost.
   */
  async decide(
    operation: string,
    prompt: string,
    images: LoadedReference[],
    question: DecisionQuestion,
  ): Promise<{ result: DecisionResult; record: CallRecord }> {
    images = images.map(extensionModelReference);
    const parameters = {
      question,
      images: images.map((r) => ({ role: r.role, path: r.path, sha256: r.sha256 })),
    };
    const started = performance.now();
    let result: DecisionResult;
    let record: CallRecord;
    try {
      ({ result, record } = await this.record(
        "decide",
        operation,
        prompt,
        images,
        parameters,
        undefined,
        (r, sent) => ({
          model: r.model,
          prompt,
          images: sent.map(bytesOf),
          question,
          operation,
        }),
        (provider, request) => {
          const decide = provider.decide?.bind(provider);
          if (!decide)
            throw new ProviderError(`the provider cannot make typed decisions (${operation})`);
          return decide(request);
        },
      ));
    } catch (error) {
      // A call refused after another concurrent task failed reserved nothing: no failed-call line.
      if (error instanceof ConcurrentStopError) throw error;
      // A failed call is charged its route's estimate (see record); log it like a completed one.
      const route = Object.hasOwn(this.routes, operation) ? this.routes[operation] : undefined;
      const message = error instanceof Error ? error.message : String(error);
      const latencyMs = Math.round(performance.now() - started);
      this.log(
        `${operation} ${route?.model ?? "(no route)"}: failed (${latencyMs} ms` +
          `${route ? `, $${route.estimatedCostUsd.toFixed(6)} estimate` : ""}): ${message}`,
      );
      throw error;
    }
    try {
      record.decision = decisionLog(
        question,
        result,
        Math.round(performance.now() - started),
        `${operation} (${record.model})`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log(
        `${operation} ${record.model}: failed (${record.costUsd === null ? "covered by plan" : "$" + record.costUsd.toFixed(6) + " " + record.costSource}): ${message}`,
      );
      throw error;
    }
    const d = record.decision;
    this.log(
      `${operation} ${record.model}: ${d.label} (value ${d.value !== undefined ? d.value.toFixed(3) : "not reported"}` +
        `${d.confidence !== undefined ? `, confidence ${d.confidence.toFixed(2)}` : ""}` +
        `, ${d.latencyMs} ms, ${record.costUsd === null ? "covered by plan" : "$" + record.costUsd.toFixed(6) + " " + record.costSource})`,
    );
    return { result, record };
  }
}

/** The `collectCalls` scopes a call is made in, innermost first. */
interface CallSink {
  into: CallRecord[];
  outer: CallSink | undefined;
  /** A `concurrentCalls` task's scope: what it holds back, in the order its calls finished. */
  held?: Array<() => void>;
}
const collecting = new AsyncLocalStorage<CallSink>();

/**
 * Runs independent tasks concurrently through `runConcurrently` (src/concurrent.ts) and keeps the
 * call records as a serial run makes them: each task's records reach its `Caller`'s `records` and
 * the `collectCalls` scopes enclosing this call in input order (all of the first task's, then the
 * second's), whatever order the calls finish in. Results come back in input order, and the
 * helper stops as `runConcurrently` does on the first error; the records of the tasks that ran are
 * released before it is thrown.
 *
 * A `collectCalls` scope shared by several tasks wraps this call, never sits inside a task: a scope
 * inside a task receives that task's records as they finish. Each request is still one call,
 * reserved before it is sent: running calls at the same time never batches them.
 */
export async function concurrentCalls<T>(
  tasks: ReadonlyArray<(signal: AbortSignal) => Promise<T>>,
  options: ConcurrentOptions = {},
): Promise<T[]> {
  const held = tasks.map(() => new HeldCalls());
  try {
    return await runConcurrently(
      tasks.map((task, i) => (signal: AbortSignal) => held[i]!.run(() => task(signal))),
      options,
    );
  } finally {
    for (const calls of held) calls.release();
  }
}

/**
 * Holds back the records of the calls made in `run` until `release`: for a site that starts calls
 * early (with `runConcurrently`) and wants their records where a serial run would have put them.
 * Until released they reach only the `collectCalls` scopes inside `run`. Released records go to
 * their `Caller` and to the `collectCalls` scopes enclosing the `release` call, in the order the
 * calls finished. A site releases every hold it made, on failure too.
 */
export class HeldCalls {
  readonly #held: Array<() => void> = [];

  run<T>(run: () => Promise<T>): Promise<T> {
    return collecting.run({ into: [], outer: collecting.getStore(), held: this.#held }, run);
  }

  release(): void {
    for (const release of this.#held.splice(0)) release();
  }
}

/**
 * Runs `run` and appends to `into` the record of every call a `Caller` makes inside it (a journal
 * hit included), in the order they finish, and only those: calls made at the same time outside
 * `run`, on the same `Caller` or another, are not added. Records already made are in `into` when
 * `run` throws. Scopes nest; a call's record goes to each scope it was made in.
 *
 * A call site takes its own call records from here, never the last record of a shared `Caller`
 * or a slice of its `records` by a counter: with calls running concurrently those belong to
 * other calls.
 */
export function collectCalls<T>(into: CallRecord[], run: () => Promise<T>): Promise<T> {
  return collecting.run({ into, outer: collecting.getStore() }, run);
}

/** Whether an audio file is a WAV: by its media type and its RIFF/WAVE header. */
/**
 * The pixel shape of the image an edit changes, so the call asks its nearest ratio; none
 * when the call sends no reference or its image cannot be decoded, and the call then asks 1:1.
 */
function editedShape(
  edited: ImageInput | undefined,
): { width: number; height: number } | undefined {
  const size = edited === undefined ? undefined : returnedImage(edited).size;
  if (size === undefined) return undefined;
  const [width, height] = size.split("x").map(Number) as [number, number];
  return { width, height };
}

function isWav(audio: ImageInput): boolean {
  const type = audio.mediaType.toLowerCase().split(";")[0]!.trim();
  if (!["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"].includes(type)) return false;
  const head = new TextDecoder("latin1").decode(audio.bytes.subarray(0, 12));
  return head.startsWith("RIFF") && head.slice(8, 12) === "WAVE";
}

/** An MP3 by its media type and its own bytes: an ID3 tag or an MPEG audio frame sync first. */
function isMp3(audio: ImageInput): boolean {
  const type = audio.mediaType.toLowerCase().split(";")[0]!.trim();
  return (type === "audio/mpeg" || type === "audio/mp3") && mp3Signature(audio.bytes);
}

/** How a queued job is polled: the first wait, the longest, and the deadline per call. */
export interface JobPolling {
  firstMs?: number;
  maxMs?: number;
  deadlineMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** How many times one call's job is submitted in one process before the call fails. */
const JOB_ATTEMPTS = 3;

/**
 * How a job submit refused for a rate limit is paced (`submitPaced`). A Tripo concurrency slot
 * frees when one of the account's running tasks ends, a model task taking a minute or a few, so
 * five minutes of waiting lets the tasks ahead of it finish; past that the limit is not one this
 * run's own tasks hold, and the refusal fails the call as before.
 */
const SUBMIT_PACING = { tries: 8, firstMs: 5000, maxMs: 60_000, totalMs: 5 * 60_000 };

/**
 * A submit the provider answered and refused (an HTTP 4xx other than a timeout): no job was made.
 * Anything else (no answer, a server error, no task id) may have left a job at the provider.
 */
function refusedSubmit(error: unknown): boolean {
  const status = error instanceof ProviderError ? error.status : undefined;
  return status !== undefined && status >= 400 && status < 500 && status !== 408;
}

/**
 * A rate-limit refusal (HTTP 429 that is no quota refusal, which is `ProviderQuotaError`): the
 * provider did no work for it and bills nothing, so it settles at 0, not at its reservation.
 */
function rateLimited(error: unknown): boolean {
  return error instanceof ProviderError && error.status === 429;
}

/** A submitted job whose status or result could not be read: it stays journaled to collect. */
function collectStop(operation: string, handle: string, where: string, error: unknown): Error {
  if (error instanceof JobStoppedError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new JobStoppedError(
    `stopped: the ${operation} call's job ${handle} could not be collected: ${message}. It stays journaled with its reservation: repeat the request to collect it without paying again, or delete the job record${where} to submit it again`,
    { cause: error },
  );
}

/** A provider failure as `ProviderError`; a budget refusal or a stopped job passes through. */
function providerError(operation: string, error: unknown): Error {
  if (
    error instanceof ConfirmationError ||
    error instanceof ProviderError ||
    error instanceof BudgetExceededError ||
    error instanceof JobStoppedError ||
    error instanceof ConcurrentStopError
  )
    return error;
  const message = error instanceof Error ? error.message : String(error);
  return new ProviderError(`the ${operation} call failed: ${message}`, { cause: error });
}

function decisionLog(
  question: DecisionQuestion,
  result: DecisionResult,
  latencyMs: number,
  call: string,
): DecisionLog {
  const { answer } = result;
  if (question.type === "score" && answer.type === "score") {
    const top = Math.max(1, question.levels.length - 1);
    const level = Math.min(top, Math.max(0, Math.round(answer.score)));
    const levelProbability = answer.probabilities?.[String(level)];
    const confidence = result.confidence ?? levelProbability;
    return {
      question: "score",
      label: question.levels[level] ?? String(level),
      value: Math.min(1, Math.max(0, answer.score / top)),
      raw: answer.score,
      ...(answer.probabilities !== undefined && { probabilities: answer.probabilities }),
      ...(confidence !== undefined && { confidence }),
      ...(result.decisionSource !== undefined && { decisionSource: result.decisionSource }),
      latencyMs,
    };
  }
  if (question.type === "boolean" && answer.type === "boolean") {
    return {
      question: "boolean",
      label: answer.probability >= 0.5 ? "true" : "false",
      value: Math.min(1, Math.max(0, answer.probability)),
      raw: answer.probability,
      ...(result.confidence !== undefined && { confidence: result.confidence }),
      ...(result.decisionSource !== undefined && { decisionSource: result.decisionSource }),
      latencyMs,
    };
  }
  if (question.type === "choice" && answer.type === "choice") {
    if (!Object.hasOwn(question.options, answer.choice))
      throw new ProviderError(`the decision chose "${answer.choice}", which is not an option`);
    // Only a probability the model reported is recorded: none reported is not certainty.
    const p = answer.probabilities?.[answer.choice] ?? result.confidence;
    return {
      question: "choice",
      label: answer.choice,
      ...(p !== undefined && { value: Math.min(1, Math.max(0, p)), raw: p }),
      ...(answer.probabilities !== undefined && { probabilities: answer.probabilities }),
      ...(result.confidence !== undefined && { confidence: result.confidence }),
      ...(result.decisionSource !== undefined && { decisionSource: result.decisionSource }),
      latencyMs,
    };
  }
  throw new ProviderError(
    `the provider answered ${call}'s ${question.type} question with a ${answer.type}: a provider's decide() answers the type each question asks (docs/generation-knobs.md, provider scripts)`,
  );
}

/** A provider call refused before any reservation or request: exit 2 `invalid_input`. */
export class CallRefusedError extends InputError {
  readonly operation: string;
  constructor(operation: string, why: string) {
    super(`the ${operation} call was refused: ${why}`);
    this.name = "CallRefusedError";
    this.operation = operation;
  }
}

/**
 * A `Caller` that refuses every call before it reserves anything or reaches a provider, and keeps
 * the operation of each one asked (`attempts`), so a check that catches the refusal is still seen.
 * Core runs a kind's `exact` QA checks under one (src/loop.ts); so does the conformance suite.
 */
export class RefusingCaller extends Caller {
  readonly attempts: string[] = [];
  private readonly why: string;

  constructor(why = "an exact check makes no provider call") {
    super({ provider: {} as GenerationProvider, budget: new Budget(0), routes: {} as Routes });
    this.why = why;
  }

  override route(operation: string): Route {
    this.attempts.push(operation);
    throw new CallRefusedError(operation, this.why);
  }
}

/** Throws a stop when the run was cancelled: no new paid call starts after it. */
function throwIfCancelled(signal: AbortSignal | undefined, operation: string): void {
  if (signal?.aborted)
    throw new JobStoppedError(
      `stopped: the ${operation} call was not sent: the run was cancelled; repeating the request resumes it, and the journal answers every call already paid`,
    );
}
