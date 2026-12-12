import { AUDIO_PARAMETERS } from "../audio-parameters.ts";
import { CALL_PARAMETERS } from "../call-parameters.ts";
import type {
  AccountReading,
  AccountRoute,
  AnimateRequest,
  AudioRequest,
  AudioResult,
  Billing,
  CallKind,
  CallTypes,
  LimitReading,
  ModelRequest,
  ModelResult,
  RigRequest,
  DecisionRequest,
  DecisionAnswer,
  DecisionResult,
  EmbedRequest,
  EmbedResult,
  GenerationProvider,
  ImageRequest,
  ImageResult,
  VideoRequest,
  VideoResult,
  VisionRequest,
  VisionResult,
} from "./provider.ts";

import {
  BRIEF_POLICY_OPERATION,
  CUTOUT_OPERATION,
  SHEET_BLOB_OPERATION,
  TURNAROUND_SUBJECT_OPERATION,
  LOOKDEV_MARKING_OPERATION,
  MODEL3D_FACING_OPERATION,
  PROMPT_POLICY_OPERATION,
  MOTION_TEMPLATE_OPERATION,
  STYLE_VERDICT_OPERATION,
  BRIEF_CLAMP_OPERATION,
  UI_ASSET_OPERATION,
  MAP_FLICKER_OPERATION,
  CLIP_MAP_OPERATION,
  REFERENCE_VIEW_OPERATION,
  STYLE_OUTLIER_OPERATION,
} from "../routes.ts";

/**
 * A scripted generation provider for tests and offline runs. It never calls a model: each call is
 * answered by the script, and every request is kept in `calls` so tests can inspect it.
 */
export interface Script {
  /**
   * Whether its images are checked against what each call asked (#915, src/image-output.ts). A
   * script's images are fixtures, not made to the request, so they are not unless it sets this.
   */
  outputChecked?: boolean;
  /** `image` and `vision` may answer with a promise, so a test can hold calls open together. */
  image(
    request: ImageRequest,
    index: number,
  ): Answer<Omit<ImageResult, "requestId"> & { requestId?: string }>;
  vision(
    request: VisionRequest,
    index: number,
  ): Answer<Omit<VisionResult, "requestId"> & { requestId?: string }>;
  /**
   * Answers typed decision calls; a script without it cannot answer one. An answer of the wrong
   * type, or a choice that is not one of the question's options, is refused naming the operation.
   * It may answer with a promise.
   */
  decide?(
    request: DecisionRequest,
    index: number,
  ): Answer<Omit<DecisionResult, "requestId"> & { requestId?: string }>;
  /**
   * Answers the prompt policy's model check (the `prompt-policy` decision). A script without it
   * allows every prompt (probability 0); its calls do not count toward `decide`'s index.
   */
  promptPolicy?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers the prompt policy's reading of an ambiguous name (a `prompt-policy` Choice decision:
   * `protected`, `word` or `other-name`; `nameReadingAsked` gives the term). A script without it
   * reads every such name as an ordinary word.
   */
  promptReading?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers whether a turnaround candidate's views show its subject alone (the
   * `turnaround-subject` choice decision). A script without it answers `alone`; its calls do not
   * count toward `decide`'s index.
   */
  turnaroundSubject?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers embedding calls (images and text in one space); a script without it cannot answer one.
   * It may answer with a promise.
   */
  embed?(request: EmbedRequest, index: number): Answer<Scripted<EmbedResult>>;
  /**
   * Answers the brief policy's model check (the `brief-policy` decisions; `briefPolicyAsked` in
   * src/policy/brief.ts reads the field and target from the prompt). A script without it finds
   * no departure (probability 0); its calls do not count toward `decide`'s index.
   */
  briefPolicy?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers which view a 3D request's reference shows (the `reference-view` choice decision). A
   * script without it answers those from `decide`; its calls do not count toward `decide`'s index.
   */
  referenceView?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers which way a generated 3D model faces (the `model3d-facing` choice decision). A script
   * without it answers those from `decide`; its calls do not count toward `decide`'s index.
   */
  facing?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers whether a look-dev marking is kept (the `lookdev-marking` choice decision). A script
   * without it answers those from `decide`; its calls do not count toward `decide`'s index.
   */
  marking?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers which motion template describes an animation family (the `motion-template` choice
   * decision). A script without it refuses the call; its calls do not count toward `decide`'s index.
   */
  motionTemplate?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers whether a set member is drawn in a different style (the `style-outlier` Boolean
   * decision). A script without it answers those from `decide`, and one with neither answers
   * "same style" (probability 0); its calls do not count toward `decide`'s index.
   */
  styleOutlier?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers whether stage's cut-out lost part of the subject or kept background (the `cutout`
   * Boolean decision). A script without it answers no (probability 0); its calls do not count
   * toward `decide`'s index.
   */
  cutout?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers whether part of a subject is missing or holed after background removal (the `holes`
   * Boolean decision). A script without it answers those from `decide`, and one with neither
   * answers no (probability 0); its calls do not count toward `decide`'s index.
   */
  holes?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers what an ambiguous blob on a sheet is (the `sheet-blob` choice decision: figure, part,
   * label or speck). A script without it answers label, the area rule's drop; its calls do not
   * count toward `decide`'s index.
   */
  sheetBlob?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers whether a planned run's candidate violates the constitution or asset spec (the
   * `style-verdict` decisions). A script without it finds no violation (probability 0); its calls
   * do not count toward `decide`'s index.
   */
  styleVerdict?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers which allowed mood or adjustment value is closest to a brief's out-of-bounds one (the
   * `brief-clamp` choice decisions). A script without it falls through to `decide`.
   */
  briefClamp?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers whether an asset is part of the game's user interface (the `ui-asset` decisions). A
   * script without it answers probability 0 (not UI); its calls do not count toward `decide`'s index.
   */
  uiAsset?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers whether a material map flickers between two frames (the `map-flicker` choice decision:
   * same, follows-pose or flickers). A script without it answers flickers, the pixel rule's fail;
   * its calls do not count toward `decide`'s index.
   */
  mapFlicker?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /**
   * Answers which library clip a requested animation family is (the `clip-map` choice decision: a
   * library clip key or none). A script without it answers none; its calls do not count toward
   * `decide`'s index.
   */
  clipMap?(request: DecisionRequest): Omit<DecisionResult, "requestId"> & {
    requestId?: string;
  };
  /** Answers image-to-3D calls; a script without it cannot answer one. */
  model?(request: ModelRequest, index: number): Scripted<ModelResult>;
  /** Answers rig calls. */
  rig?(request: RigRequest, index: number): Scripted<ModelResult>;
  /** Answers clip retargeting calls. */
  animate?(request: AnimateRequest, index: number): Scripted<ModelResult>;
  /** Answers audio calls; a script without it cannot answer one. */
  audio?(request: AudioRequest, index: number): Scripted<AudioResult>;
  /** Answers video calls; a script without it cannot answer one. */
  video?(request: VideoRequest, index: number): Scripted<VideoResult>;
  /** Test only: the account check a real adapter makes (`GenerationProvider.checkAccount`). */
  account?(route?: AccountRoute): AccountReading | Promise<AccountReading>;
  /**
   * Test only: the scripted adapter marks the provider paid, so its calls count in the spend
   * ledger and need a declared limit, and tests can prove the limits offline.
   */
  paid?: boolean;
  /**
   * Test only: narrows the capabilities the scripted adapter declares for this module (for example,
   * without `mask`).
   */
  capabilities?: string[];
  /** Test only: the provider's limit reading, as a real adapter reads its balance. */
  limitReading?(): LimitReading | Promise<LimitReading>;
  /** Test only: where a call's cost comes from when it settles, as a real adapter declares it. */
  settle?: Billing["settle"];
  /** Test only: whether a call's cost can be looked up later, as a real adapter declares it. */
  reconcile?: Billing["reconcile"];
  /** Test only: the provider's own estimate of a call (`GenerationProvider.estimate`). */
  estimate?(request: CallTypes[CallKind][0], kind: CallKind): number | Promise<number>;
  /**
   * Test only: the provider's own cost of a call by its request ID, as the gateway reports it;
   * undefined while it is not reported yet.
   */
  callCost?(requestId: string): number | null | undefined | Promise<number | null | undefined>;
}

type Scripted<T extends { requestId: string }> = Omit<T, "requestId"> & { requestId?: string };

/** A script's answer, given now or awaited. */
type Answer<T> = T | Promise<T>;

function checkDecideAnswer(request: DecisionRequest, answer: DecisionAnswer | undefined): void {
  const { question } = request;
  const head = `the provider script's decide() answered the ${request.operation ?? "(no operation)"} ${question.type} question`;
  const tail = " (docs/generation-knobs.md lists every decision a provider script answers)";
  const options = question.type === "choice" ? Object.keys(question.options).join(", ") : "";
  if (answer?.type !== question.type) {
    const offered = question.type === "choice" ? `; its options: ${options}` : "";
    throw new Error(
      `${head} with ${answer ? `a ${answer.type} answer` : "no answer"}, not a ${question.type} answer${offered}${tail}`,
    );
  }
  if (
    question.type === "choice" &&
    answer.type === "choice" &&
    !Object.hasOwn(question.options, answer.choice)
  ) {
    throw new Error(
      `${head} with a choice "${answer.choice}", not one of its options: ${options}${tail}`,
    );
  }
}

export class ScriptedProvider implements GenerationProvider {
  readonly billing: Billing;
  /** It records every typed parameter it is sent, so it declares them all. */
  readonly parameters = CALL_PARAMETERS;
  readonly audioParameters = AUDIO_PARAMETERS;
  /** The script's own `account`, when it has one. */
  readonly checkAccount?: (route?: AccountRoute) => Promise<AccountReading>;
  /** The script's own `estimate`, when it has one. */
  readonly estimate?: (request: CallTypes[CallKind][0], kind: CallKind) => Promise<number>;
  readonly calls: Array<
    | { kind: "image"; request: ImageRequest }
    | { kind: "vision"; request: VisionRequest }
    | { kind: "decide"; request: DecisionRequest }
    | { kind: "model"; request: ModelRequest }
    | { kind: "rig"; request: RigRequest }
    | { kind: "animate"; request: AnimateRequest }
    | { kind: "embed"; request: EmbedRequest }
    | { kind: "audio"; request: AudioRequest }
    | { kind: "video"; request: VideoRequest }
  > = [];
  private audioCount = 0;
  private videoCount = 0;
  private embedCount = 0;
  private modelCount = 0;
  private rigCount = 0;
  private animateCount = 0;
  private readonly script: Script;
  private imageCount = 0;
  private visionCount = 0;
  private decideCount = 0;
  private styleOutlierCount = 0;
  private policyCount = 0;
  private briefPolicyCount = 0;
  private viewCount = 0;
  private facingCount = 0;
  private markingCount = 0;
  private templateCount = 0;
  private turnaroundSubjectCount = 0;
  private cutoutCount = 0;
  private holesCount = 0;
  private sheetBlobCount = 0;
  private verdictCount = 0;
  private clampCount = 0;
  private uiCount = 0;
  private mapFlickerCount = 0;
  private clipMapCount = 0;

  /** False unless the script sets `outputChecked`: its images are fixtures. */
  readonly outputChecked: boolean;

  /** Free unless the script sets `paid`; `billing` overrides the descriptor's other fields. */
  constructor(script: Script, billing?: Partial<Omit<Billing, "paid">>) {
    this.script = script;
    this.outputChecked = script.outputChecked === true;
    const read = script.limitReading?.bind(script);
    const cost = script.callCost?.bind(script);
    this.billing = {
      adapter: "scripted",
      providerId: "scripted",
      hosts: [],
      settle: "reported",
      reconcile: "unavailable",
      ...billing,
      paid: script.paid === true,
      ...(script.settle !== undefined && { settle: script.settle }),
      ...(script.reconcile !== undefined && { reconcile: script.reconcile }),
      ...(read !== undefined && { readLimit: async () => read() }),
      ...(cost !== undefined && { callCost: async (requestId: string) => cost(requestId) }),
    };
    const estimate = script.estimate?.bind(script);
    if (estimate !== undefined) this.estimate = async (request, kind) => estimate(request, kind);
    const account = script.account?.bind(script);
    if (account !== undefined) this.checkAccount = async (route) => account(route);
  }

  declares(capability: string): boolean {
    return this.script.capabilities?.includes(capability) ?? true;
  }

  async generateImage(request: ImageRequest): Promise<ImageResult> {
    this.calls.push({ kind: "image", request });
    const index = this.imageCount++;
    const result = await this.script.image(request, index);
    return { requestId: `scripted-image-${index}`, ...result };
  }

  async analyzeImages(request: VisionRequest): Promise<VisionResult> {
    this.calls.push({ kind: "vision", request });
    const index = this.visionCount++;
    const result = await this.script.vision(request, index);
    return { requestId: `scripted-vision-${index}`, ...result };
  }

  async decide(request: DecisionRequest): Promise<DecisionResult> {
    this.calls.push({ kind: "decide", request });
    if (request.operation === PROMPT_POLICY_OPERATION) {
      const index = this.policyCount++;
      const answer =
        request.question.type === "choice"
          ? this.script.promptReading
            ? this.script.promptReading(request)
            : { answer: { type: "choice" as const, choice: "word" }, costUsd: 0 }
          : this.script.promptPolicy
            ? this.script.promptPolicy(request)
            : { answer: { type: "boolean" as const, probability: 0 }, costUsd: 0 };
      return { requestId: `scripted-prompt-policy-${index}`, ...answer };
    }
    if (request.operation === BRIEF_POLICY_OPERATION) {
      const index = this.briefPolicyCount++;
      const answer = this.script.briefPolicy
        ? this.script.briefPolicy(request)
        : { answer: { type: "boolean" as const, probability: 0 }, costUsd: 0 };
      return { requestId: `scripted-brief-policy-${index}`, ...answer };
    }
    if (request.operation === REFERENCE_VIEW_OPERATION && this.script.referenceView) {
      const index = this.viewCount++;
      return {
        requestId: `scripted-reference-view-${index}`,
        ...this.script.referenceView(request),
      };
    }
    if (request.operation === MODEL3D_FACING_OPERATION && this.script.facing) {
      const index = this.facingCount++;
      return { requestId: `scripted-facing-${index}`, ...this.script.facing(request) };
    }
    if (request.operation === LOOKDEV_MARKING_OPERATION && this.script.marking) {
      const index = this.markingCount++;
      return { requestId: `scripted-marking-${index}`, ...this.script.marking(request) };
    }
    if (request.operation === STYLE_VERDICT_OPERATION) {
      const index = this.verdictCount++;
      const answer = this.script.styleVerdict
        ? this.script.styleVerdict(request)
        : { answer: { type: "boolean" as const, probability: 0 }, costUsd: 0 };
      return { requestId: `scripted-style-verdict-${index}`, ...answer };
    }
    if (request.operation === BRIEF_CLAMP_OPERATION && this.script.briefClamp) {
      const index = this.clampCount++;
      return { requestId: `scripted-brief-clamp-${index}`, ...this.script.briefClamp(request) };
    }
    if (request.operation === UI_ASSET_OPERATION) {
      const index = this.uiCount++;
      const answer = this.script.uiAsset
        ? this.script.uiAsset(request)
        : { answer: { type: "boolean" as const, probability: 0 }, costUsd: 0 };
      return { requestId: `scripted-ui-asset-${index}`, ...answer };
    }
    if (request.operation === MOTION_TEMPLATE_OPERATION) {
      const index = this.templateCount++;
      if (!this.script.motionTemplate)
        throw new Error("the provider script has no motionTemplate answer");
      return {
        requestId: `scripted-motion-template-${index}`,
        ...this.script.motionTemplate(request),
      };
    }
    if (
      request.operation === STYLE_OUTLIER_OPERATION &&
      (this.script.styleOutlier || !this.script.decide)
    ) {
      const index = this.styleOutlierCount++;
      return {
        requestId: `scripted-style-outlier-${index}`,
        ...(this.script.styleOutlier?.(request) ?? {
          answer: { type: "boolean" as const, probability: 0 },
          costUsd: 0,
        }),
      };
    }
    if (request.operation === CUTOUT_OPERATION) {
      const index = this.cutoutCount++;
      const answer = this.script.cutout
        ? this.script.cutout(request)
        : { answer: { type: "boolean" as const, probability: 0 }, costUsd: 0 };
      return { requestId: `scripted-cutout-${index}`, ...answer };
    }
    if (request.operation === "holes" && (this.script.holes || !this.script.decide)) {
      const index = this.holesCount++;
      const answer = this.script.holes
        ? this.script.holes(request)
        : { answer: { type: "boolean" as const, probability: 0 }, costUsd: 0 };
      return { requestId: `scripted-holes-${index}`, ...answer };
    }
    if (request.operation === TURNAROUND_SUBJECT_OPERATION) {
      const index = this.turnaroundSubjectCount++;
      const answer = this.script.turnaroundSubject
        ? this.script.turnaroundSubject(request)
        : { answer: { type: "choice" as const, choice: "alone" }, costUsd: 0 };
      checkDecideAnswer(request, answer.answer);
      return { requestId: `scripted-turnaround-subject-${index}`, ...answer };
    }
    if (request.operation === SHEET_BLOB_OPERATION) {
      const index = this.sheetBlobCount++;
      const answer = this.script.sheetBlob
        ? this.script.sheetBlob(request)
        : { answer: { type: "choice" as const, choice: "label" }, costUsd: 0 };
      return { requestId: `scripted-sheet-blob-${index}`, ...answer };
    }
    if (request.operation === MAP_FLICKER_OPERATION) {
      const index = this.mapFlickerCount++;
      const answer = this.script.mapFlicker
        ? this.script.mapFlicker(request)
        : { answer: { type: "choice" as const, choice: "flickers" }, costUsd: 0 };
      return { requestId: `scripted-map-flicker-${index}`, ...answer };
    }
    if (request.operation === CLIP_MAP_OPERATION) {
      const index = this.clipMapCount++;
      const answer = this.script.clipMap
        ? this.script.clipMap(request)
        : { answer: { type: "choice" as const, choice: "none" }, costUsd: 0 };
      return { requestId: `scripted-clip-map-${index}`, ...answer };
    }
    const index = this.decideCount++;
    if (!this.script.decide) throw new Error("the provider script has no decide answer");
    const result = await this.script.decide(request, index);
    checkDecideAnswer(request, result.answer);
    return { requestId: `scripted-decide-${index}`, ...result };
  }

  async embed(request: EmbedRequest): Promise<EmbedResult> {
    this.calls.push({ kind: "embed", request });
    const index = this.embedCount++;
    if (!this.script.embed) throw new Error("the provider script has no embed answer");
    return { requestId: `scripted-embed-${index}`, ...(await this.script.embed(request, index)) };
  }

  async generateModel(request: ModelRequest): Promise<ModelResult> {
    this.calls.push({ kind: "model", request });
    const index = this.modelCount++;
    if (!this.script.model) throw new Error("the provider script has no model answer");
    return { requestId: `scripted-model-${index}`, ...this.script.model(request, index) };
  }

  async rigModel(request: RigRequest): Promise<ModelResult> {
    this.calls.push({ kind: "rig", request });
    const index = this.rigCount++;
    if (!this.script.rig) throw new Error("the provider script has no rig answer");
    return { requestId: `scripted-rig-${index}`, ...this.script.rig(request, index) };
  }

  async animateModel(request: AnimateRequest): Promise<ModelResult> {
    this.calls.push({ kind: "animate", request });
    const index = this.animateCount++;
    if (!this.script.animate) throw new Error("the provider script has no animate answer");
    return { requestId: `scripted-animate-${index}`, ...this.script.animate(request, index) };
  }

  async generateVideo(request: VideoRequest): Promise<VideoResult> {
    this.calls.push({ kind: "video", request });
    const index = this.videoCount++;
    if (!this.script.video) throw new Error("the provider script has no video answer");
    return { requestId: `scripted-video-${index}`, ...this.script.video(request, index) };
  }

  async generateAudio(request: AudioRequest): Promise<AudioResult> {
    this.calls.push({ kind: "audio", request });
    const index = this.audioCount++;
    if (!this.script.audio) throw new Error("the provider script has no audio answer");
    return { requestId: `scripted-audio-${index}`, ...this.script.audio(request, index) };
  }
}
