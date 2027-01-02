import { storageShareCommand } from "./storage-share.ts";
import { animationQaCommand } from "./animation-qa.ts";
import { applyCommand } from "./apply.ts";
import { approveCommand, reviewCommand } from "./review.ts";
import { cardAcceptCommand, cardDescribeCommand, cardEditCommand } from "./card.ts";
import { auditCommand } from "./audit.ts";
import { bibleCheckCommand } from "./bible-check.ts";
import { bibleCommand } from "./bible.ts";
import { catCommand, lsCommand } from "./browse.ts";
import { compareCommand } from "./compare.ts";
import { layerSceneCommand } from "./layer-scene.ts";
import { lineupCommand } from "./lineup.ts";
import { confirmCommand } from "./confirm.ts";
import { atlasCheckCommand } from "./atlas.ts";
import { doctorCommand } from "./doctor.ts";
import { keysCommand } from "./keys.ts";
import {
  storageFetchCommand,
  storagePushCommand,
  storageSetCommand,
  storagePinCommand,
  storageStatusCommand,
  storageUnpinCommand,
  storageEvictCommand,
  storageWhoamiCommand,
  storagePruneCommand,
} from "./storage.ts";
import { disclosureCommand } from "./disclosure.ts";
import { estimateCommand } from "./estimate.ts";
import { extensionsAddCommand, extensionsCommand, extensionsSetupCommand } from "./extensions.ts";
import { fixFrameCommand } from "./fix-frame.ts";
import { fillFacingsCommand } from "./fill-facings.ts";
import { generatePiecesCommand } from "./generate-pieces.ts";
import { generateSheetCommand } from "./generate-sheet.ts";
import { turnaroundCommand } from "./turnaround.ts";
import { identityCheckCommand } from "./identity-check.ts";
import { identityEvalCommand } from "./identity-eval.ts";
import { importCommand } from "./import.ts";
import { intakeCommand } from "./intake.ts";
import { initCommand } from "./init.ts";
import {
  libraryDiffCommand,
  libraryAdoptCommand,
  libraryCheckCommand,
  libraryDriftCommand,
  libraryJudgeStaleCommand,
  libraryRebuildCommand,
  libraryStatsCommand,
  libraryWorklistCommand,
  libraryRelationsCommand,
} from "./library.ts";
import { libraryLabelsCommand } from "./labels.ts";
import { lodCommand } from "./lod.ts";
import { lookDevCommand } from "./look-dev.ts";
import { lookSampleCommand } from "./look-sample.ts";
import { lookSegmentCommand } from "./look-segment.ts";
import { materialsCommand } from "./materials.ts";
import { mcpCommand } from "./mcp.ts";
import { opCommand } from "./op.ts";
import { opsCommand } from "./ops.ts";
import { pickCommand } from "./pick.ts";
import { puppetCommand } from "./puppet.ts";
import { puppetEditCommand } from "./puppet-edit.ts";
import { pickBatchCommand } from "./pick-batch.ts";
import { planCommand } from "./plan.ts";
import { deliverCommand } from "./deliver.ts";
import { renditionCommand } from "./rendition.ts";
import { sceneCommand } from "./scene.ts";
import { recipeCommand } from "./recipe.ts";
import { rigCommand } from "./rig.ts";
import {
  runsDeclareGrantCommand,
  runsPushCommand,
  runsRemoveCommand,
  runsFetchCommand,
  runsListCommand,
  runsResultCommand,
  runsShowCommand,
  runsStatusCommand,
} from "./runs.ts";
import { settingsChangeCommand, settingsCommand } from "./settings.ts";
import { spendCommand, spendReconcileCommand } from "./spend.ts";
import { spendBatchCommand } from "./spend-batch.ts";
import { requestChangeCommand } from "./request-change.ts";
import { stageCommand } from "./stage.ts";
import { statusCommand } from "./status.ts";
import { renderSpriteCommand } from "./render-sprite.ts";
import { stageSourceCommand } from "./stage-source.ts";
import type { CommandSpec } from "./types.ts";
import { varyCommand } from "./vary.ts";
import { editTrackCommand } from "./edit-track.ts";
import { specEditCommand } from "./spec-edit.ts";
import { writeFamiliesCommand } from "./write-families.ts";

/** Every command, declared once, in the order help lists them. */
export const commands: readonly CommandSpec[] = [
  initCommand,
  bibleCommand,
  bibleCheckCommand,
  planCommand,
  applyCommand,
  mcpCommand,
  materialsCommand,
  stageCommand,
  stageSourceCommand,
  renderSpriteCommand,
  pickCommand,
  pickBatchCommand,
  intakeCommand,
  reviewCommand,
  approveCommand,
  cardDescribeCommand,
  cardAcceptCommand,
  cardEditCommand,
  rigCommand,
  lodCommand,
  lookDevCommand,
  lookSampleCommand,
  lookSegmentCommand,
  importCommand,
  generatePiecesCommand,
  generateSheetCommand,
  fillFacingsCommand,
  turnaroundCommand,
  puppetCommand,
  puppetEditCommand,
  writeFamiliesCommand,
  identityEvalCommand,
  identityCheckCommand,
  animationQaCommand,
  fixFrameCommand,
  compareCommand,
  layerSceneCommand,
  lineupCommand,
  varyCommand,
  editTrackCommand,
  specEditCommand,
  auditCommand,
  requestChangeCommand,
  opCommand,
  recipeCommand,
  renditionCommand,
  sceneCommand,
  deliverCommand,
  opsCommand,
  libraryCheckCommand,
  libraryRebuildCommand,
  libraryStatsCommand,
  libraryWorklistCommand,
  libraryRelationsCommand,
  libraryDriftCommand,
  libraryJudgeStaleCommand,
  libraryDiffCommand,
  libraryAdoptCommand,
  libraryLabelsCommand,
  settingsCommand,
  settingsChangeCommand,
  extensionsCommand,
  extensionsSetupCommand,
  extensionsAddCommand,
  doctorCommand,
  keysCommand,
  atlasCheckCommand,
  storageSetCommand,
  storageShareCommand,
  storagePushCommand,
  storageFetchCommand,
  storageWhoamiCommand,
  storagePruneCommand,
  storageStatusCommand,
  storagePinCommand,
  storageUnpinCommand,
  storageEvictCommand,
  spendCommand,
  spendReconcileCommand,
  spendBatchCommand,
  runsListCommand,
  runsShowCommand,
  runsDeclareGrantCommand,
  runsPushCommand,
  runsRemoveCommand,
  runsFetchCommand,
  runsStatusCommand,
  runsResultCommand,
  statusCommand,
  lsCommand,
  catCommand,
  estimateCommand,
  disclosureCommand,
  confirmCommand,
];

/** The name of every registry command. */
export const commandNames: readonly string[] = commands.map((c) => c.name);
