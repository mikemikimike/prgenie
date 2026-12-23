export type {
  CaptureResult,
  CommentRole,
  CommentStatus,
  CommentRound,
  CommentThread,
  CreateLocalPrInput,
  Learning,
  LocalPr,
  LocalPrComment,
  LocalPrSource,
  LocalPrStatus,
  ExportGateCheck,
  ExportGateCiCheck,
  ExportGateCiPlan,
  ExportGateReason,
  ExportGateSnapshot,
  ExportGateStatus,
  PreflightIssue,
  PreflightResult,
  ExportGateOverride,
  ReadyCiCheckSkip,
  ReadyCiOutcome,
  ReadyCiRecord,
  WorktreeInfo,
  ImplementorTier,
  RepoContextSnapshot,
  ReviewGuidanceSnapshot,
} from "./types.js";
export { parseAgentModelFrontmatter, readPluginAgentModel } from "./agent-model.js";
export {
  formatTierMetricsLine,
  IMPLEMENTOR_SUBAGENT_CHEAP,
  IMPLEMENTOR_SUBAGENT_STRONG,
  IMPLEMENTOR_TIER_CHEAP,
  IMPLEMENTOR_TIER_STRONG,
  hasStrongTierMarkerLine,
  resolveImplementorTierHint,
  REVIEWER_SUBAGENT,
} from "./model-tiers.js";
export type { ImplementorTierHint, ResolveImplementorTierInput } from "./model-tiers.js";
export { COMMENT_ROLES, COMMENT_STATUSES, STATUSES } from "./types.js";
export {
  GitBinaryError,
  GitError,
  PRGENIE_GIT_ENV,
  clearGitBinaryCache,
  findGitRoot,
  formatGitMissingError,
  formatGitSpawnError,
  git,
  gitCommonDir,
  gitText,
  requireGitBinary,
  requireGitRoot,
  resolveGitBinary,
  windowsGitCandidates,
} from "./git.js";
export { mcpCwdCandidates, resolveMcpGitRoot } from "./mcp-cwd.js";
export {
  currentBranch,
  detectDefaultBase,
  listWorktrees,
  worktreeForBranch,
  ensureWorktreeForLoop,
  ensureLoopFeatureBranch,
  findPeelStashRef,
  isBaseBranch,
  localBaseRef,
  loopWorktreeDir,
  loopWorktreeIdentity,
  peelStashMessage,
  primaryWorktreePath,
  pruneArchivedLoopWorktree,
  pruneArchivedLoopWorktreeDetailed,
  pruneLoopWorktrees,
  refusePrimaryWorktreeIfParallel,
  releaseArchivedLoop,
  finalizeArchivedLoop,
  deleteLocalLoopBranch,
  sameFsPath,
} from "./worktrees.js";
export type {
  PruneArchivedLoopWorktreeResult,
  ReleaseArchivedLoopResult,
  DeleteLocalLoopBranchResult,
  FinalizeArchivedLoopResult,
} from "./worktrees.js";
export {
  assertNoDirtyPluginBuildArtifacts,
  dirtyPluginDoctorFix,
  formatDirtyPluginBuildArtifactsError,
  isPluginBuildArtifact,
  listDirtyPluginBuildArtifacts,
} from "./plugin-dirt.js";
export {
  PLUGIN_BUNDLE_OUTFILES,
  PLUGIN_BUNDLE_SOURCE_PATHS,
  assertPluginBundlesReady,
  formatPluginBundlesError,
  inspectPluginBundles,
} from "./plugin-bundles.js";
export type { PluginBundleStatus } from "./plugin-bundles.js";
export {
  addLocalPrComment,
  addressLocalPrComment,
  addressedReviewComments,
  attachLocalPr,
  captureAgentWork,
  commentThreads,
  groupThreadsByRound,
  syncReviewRoundCount,
  recordImplementorSpawnMetrics,
  completeLocalPrReview,
  createLocalPr,
  deleteLocalPr,
  deleteLocalPrComment,
  editLocalPrComment,
  findLocalPrForCurrentBranch,
  findLocalPrForCurrentWorktree,
  findMatchingLocalPrs,
  resolveLocalPrFromList,
  destructiveLoopIdAllowed,
  DESTRUCTIVE_LOOP_ID_MIN_HEX,
  formatReviewInbox,
  formatSpawnReviewer,
  getLocalPr,
  getLocalPrDiff,
  getLocalPrNameStatus,
  hasCommitsAheadOfBase,
  isArchivedPr,
  isFindingComment,
  isActionableFindingComment,
  isVerdictOnlyBody,
  isReviewRequestBody,
  listCorruptLocalPrFiles,
  listLocalPrs,
  localPrMatchesSearch,
  normalizeLocalPrSearchFields,
  markReviewRequested,
  markReviewerNotified,
  markReviewInterrupted,
  normalizeComment,
  pendingReviewComments,
  refreshLocalPrHead,
  invalidateReviewedOnHeadMove,
  recordLocalPrReadyCi,
  recordExportGateOverride,
  recordLoopGuidanceSnapshots,
  reopenLocalPr,
  resolveLocalPrComment,
  resumeReview,
  resumeWatchForNextLoop,
  setLocalPrExportGate,
  setLocalPrStatus,
  shouldSpawnReviewer,
  updateLocalPr,
  archiveLocalPr,
  clearArchivedLocalPrs,
  clearArchivedDiskFailure,
} from "./prs.js";
export type {
  CompleteLocalPrReviewResult,
  ListLocalPrsOptions,
  LocalPrSearchField,
  AttachLocalPrInput,
} from "./prs.js";
export {
  haltWatch,
  haltWatchRole,
  getRepoWatch,
  resumeWatch,
  resumeWatchRole,
  formatWatchLane,
  formatWatchStatus,
  watchLane,
  LISTEN_REMOVED_MESSAGE,
} from "./watch.js";
export type { RepoWatchState, WatchHaltReason, WatchLaneState, WatchRole } from "./watch.js";
export {
  claimReview,
  formatClaimReview,
  getReviewClaim,
  listReviewClaims,
  reviewClaimKey,
} from "./review-claim.js";
export type { ClaimReviewReason, ClaimReviewResult, ReviewClaim } from "./review-claim.js";
export {
  bindSteward,
  clearStewardBinding,
  decideStewardAction,
  formatStewardBinding,
  formatStewardDecision,
  getStewardBinding,
  isStewardOwned,
  listStewardBindings,
  stewardNext,
} from "./steward.js";
export type {
  BindStewardInput,
  StewardActionKind,
  StewardBinding,
  StewardDecision,
  StewardNextOptions,
  StewardNextResult,
} from "./steward.js";
export { formatDoctorReport, runDoctor } from "./doctor.js";
export type { DoctorReport, DoctorCheck } from "./doctor.js";
export {
  MCP_SERVER_TIMEOUT_SEC,
  PRGENIE_MCP_NAME,
  argHasUnresolvedPluginRoot,
  bufferHasUtf8Bom,
  inspectMcpJson,
  parseMcpJson,
  pinPluginMcpJson,
  sameNameCollision,
  stripBom,
  windowsStdioSpawn,
} from "./plugin-mcp.js";
export type { McpFile, McpJsonInspection, McpServerEntry } from "./plugin-mcp.js";
export {
  exportLocalPr,
  exportPushRefspec,
  archiveLoopsMergedOnGithub,
  exportPartialFailureFromRelease,
  formatExportPartialFailure,
  githubPrViewArgs,
} from "./export.js";
export type { ExportPartialFailure, GithubPrHeadState } from "./export.js";
export {
  abortCiForSteward,
  abortExportGate,
  evaluateAndStoreExportGate,
  exportGateInFlight,
  validateExport,
} from "./export-validation.js";
export type {
  AbortCiResult,
  AbortCiStewardAction,
  ExportValidationOptions,
  ExportValidationResult,
} from "./export-validation.js";
export {
  assertLoopNotCancelled,
  clearLoopCancel,
  loopCancelFile,
  readLoopCancel,
  writeLoopCancel,
} from "./loop-cancel.js";
export type { LoopCancelMarker, WriteLoopCancelFields } from "./loop-cancel.js";
export {
  acquireCiLock,
  ciAbortFile,
  pidAlive,
  readCiAbortSeq,
  requestCiAbort,
  STALE_LOCK_MS,
  watchCiAbort,
} from "./ci-abort.js";
export {
  acquireHeavyTestSlot,
  CI_HEAVY_SLOT_DEFAULT_CONCURRENCY,
  CI_HEAVY_SLOT_HEARTBEAT_MS,
  CI_HEAVY_SLOT_MAX_WAIT_MS,
  CI_HEAVY_SLOT_POLL_MS,
  CI_HEAVY_SLOT_STALE_MS,
  ciHeavySlotDir,
  formatHeavySlotWaitMessage,
  heavyTestConcurrency,
  HeavySlotMaxWaitError,
  HeavySlotUnavailableError,
  isHeavyTestRun,
  listHeavySlotHolders,
} from "./ci-heavy-slot.js";
export type {
  AcquireHeavySlotOptions,
  HeavySlotHandle,
  HeavySlotRecord,
  HeavySlotTiming,
} from "./ci-heavy-slot.js";
export {
  abortError,
  ciCheckCommand,
  applyCiProgressEvent,
  createProgressCardSink,
  emptyCiProgressSnapshot,
  formatElapsed,
  formatFailedCheck,
  formatProgressCard,
  formatProgressLine,
  formatProgressStep,
  isAbortError,
  shortCheckName,
  throwIfAborted,
} from "./progress.js";
export type {
  CiCheckProgress,
  CiCheckProgressState,
  CiProgressSnapshot,
  ProgressCallback,
  ProgressEvent,
  ProgressKind,
  ProgressPhase,
  ProgressState,
  RunProgressOptions,
} from "./progress.js";
export {
  displayShepherdStatus,
  exportGateForHead,
  exportGateHasStaleFullSuiteCiPlan,
  exportGateOverrideAllowsBlockedExport,
  exportGateOverrideDocumented,
  exportGateSnapshotIsAdoptable,
  normalizeExportGateOverride,
  exportReadyEnterKey,
  formatExportBlockLabel,
  reasonsLookLikeSelectionRefusal,
  HUMAN_EXPORT_COMPOSER_HINT,
  HUMAN_EXPORT_DISMISS_ACTION,
  HUMAN_EXPORT_HINT,
  HUMAN_EXPORT_PRIMARY_ACTION,
  HUMAN_EXPORT_STATUS_LABEL,
  humanExportConfirmMessage,
  humanExportEnterMessage,
  humanExportState,
  humanExportUi,
  isHumanExportable,
  needsExportGateEvaluation,
  nextExportReadyEnter,
  normalizeExportGate,
  pendingExportGate,
  retainExportReadyNotified,
} from "./export-gate.js";
export type { HumanExportKind, HumanExportState, HumanExportUi } from "./export-gate.js";
export { appendSession, formatSessionEvent, listSessions } from "./sessions.js";
export type { ListSessionsOptions, SessionEvent } from "./sessions.js";
export {
  formatSessionReconnectDigest,
  formatSessionReconcileDigest,
  reconcileOneLoop,
  reconcileSessionLoops,
  rowForLoop,
} from "./session-reconcile.js";
export type { SessionReconcileRow } from "./session-reconcile.js";
export {
  assertReadyCiSatisfied,
  formatCiSkipBody,
  isReadyCiSatisfied,
  normalizeReadyCi,
  parseCiSkipReason,
  readyCiBlockMessage,
  readyCiFromRunnerResult,
  readyCiFromSkipReason,
  tipScopedCiSkipReason,
  upsertReviewRequestedComment,
} from "./ready-ci.js";
export {
  formatReadyCarriedSkipReason,
  normalizeSkipScope,
  planReadySkipCarry,
  readyCiPlannedScope,
  skipScopesEqual,
} from "./ready-skip-carry.js";
export type { ReadySkipCarryPlan } from "./ready-skip-carry.js";
export { generateLearningDigest, formatLearningDigest } from "./learning.js";
export type { LearningSummary } from "./learning.js";
export { consoleDir, parseJsonObject, withFileLock, writeJsonFile } from "./store.js";
export {
  ghTokenScopesTooBroadForLoops,
  parseActiveGhTokenScopes,
  parseGhAuthStatus,
} from "./github.js";
export { assessGhLoopTokenScopes } from "./doctor.js";
export type { GhAccount, RepoGithubBind } from "./github.js";
export {
  activeGhLogin,
  bindRepoGithub,
  describeRepoGithubBind,
  ensureRepoGithub,
  getRepoGithubBind,
  githubPrEditArgs,
  listGhAccounts,
  quoteGhArgsForSpawn,
  quoteWindowsShellArg,
  requireGithubBindForReviewed,
  switchGhUser,
} from "./github-ops.js";
export type { GithubBindStatus } from "./github-ops.js";
export {
  checkReleaseVersions,
  collectPackageVersions,
  collectVsixArtifacts,
  findPackageRoot,
  versionFromVsixFileName,
} from "./versions.js";
export type {
  CollectPackageVersionsResult,
  PackageVersionEntry,
  ReleaseVersionReport,
  VsixArtifactInfo,
} from "./versions.js";
export {
  addLearnings,
  deleteLearning,
  disableLearning,
  enableLearning,
  extractLearningsFromResolvedComments,
  getLearning,
  listLearnings,
  runPreflight,
} from "./learnings.js";
export { shepherdStatus } from "./shepherd.js";
export type {
  ShepherdBlockReason,
  ShepherdCiEnvUnhealthy,
  ShepherdOptions,
  ShepherdResult,
  ShepherdStatus,
} from "./shepherd.js";
export {
  runCiChecks,
  runLoopCi,
  resolveFormatCheckFiles,
  resolvePrettierFromCwd,
} from "./ci-runner.js";
export type { CiCheckResult, CiRunnerOptions, CiRunnerResult, LoopCiOptions } from "./ci-runner.js";
export {
  REQUIRED_CI_BINS,
  OPTIONAL_CI_BINS,
  ensureWorktreeCiToolchain,
  formatToolchainFixSteps,
  formatToolchainSetupError,
  hasCiBin,
  isCiEnvFailureOutput,
  missingCiBins,
  packagePrgenieLinksPointAtWorktree,
} from "./worktree-deps.js";
export type {
  EnsureToolchainOptions,
  ToolchainEnsureResult,
  ToolchainLinkMethod,
} from "./worktree-deps.js";
export {
  changedPathsForCi,
  classifyCiPath,
  CORE_PACKAGE_GLOB_MODULES,
  coreSrcModuleStem,
  DEFAULT_CI_CHECKS,
  envFlag,
  formatCiSelectionReason,
  isCursorPluginInstallPath,
  isHardConfigPath,
  isIncidentalPluginMeta,
  isPackageScopedCheck,
  isPluginPackagePath,
  isScopablePackage,
  packageFromCiPath,
  packageFromScopedCheck,
  resolveCiCwd,
  resolveScopedTestFiles,
  SCOPABLE_PACKAGES,
  selectCiChecks,
  shouldScopeFormatCheck,
  siblingTestPath,
  expandFailingChecks,
} from "./ci-select.js";
export type {
  CiCheckMapping,
  CiCheckSelection,
  CiPathKind,
  ScopablePackage,
  ScopedTestFilePlan,
  SelectCiChecksOptions,
} from "./ci-select.js";
export {
  ciSelectionPlansEqual,
  clearWorktreeCiSelectCache,
  isCiSelectionSourcePath,
  loadWorktreeSelectCiChecks,
  looksLikeStaleFullSuitePlan,
  resolveCiSelection,
  touchesCiSelectionSource,
  worktreeCiSelectModulePath,
} from "./ci-select-worktree.js";
export type {
  CiSelectFn,
  ResolveCiSelectionOptions,
  ResolveCiSelectionResult,
} from "./ci-select-worktree.js";
export {
  buildReviewGuidanceExcerpt,
  discoverReviewGuidanceSource,
  extractClaudeReviewSection,
  extractTopRules,
  formatReviewerGuidanceBrief,
  guidanceRepoRoot,
  hashGuidanceContent,
  loadReviewGuidanceSnapshot,
  normalizeGuidanceText,
  parseReviewGuidanceMeta,
  REVIEW_GUIDANCE_CANONICAL,
  REVIEW_GUIDANCE_CHARS_PER_TOKEN,
  REVIEW_GUIDANCE_PROCESS_BAR,
  REVIEW_GUIDANCE_TOKEN_BUDGET,
  truncateGuidanceExcerpt,
} from "./repo-guidance.js";
export type {
  ReviewGuidanceMeta,
  ReviewGuidanceSource,
  ReviewGuidanceSourceKind,
} from "./repo-guidance.js";
export {
  discoverRepoContextSource,
  formatImplementorContextBrief,
  loadRepoContextSnapshot,
  parseContextPaths,
  REPO_CONTEXT_CANONICAL,
} from "./repo-context.js";
export {
  detectMonorepoWideScript,
  eslintPathsFromChanged,
  hostScopeFailClosedReason,
  packageFiltersFromChanged,
  prettierPathsFromChanged,
  readPackageScripts,
  resolveCiCheckCommand,
} from "./ci-host-scope.js";
export type {
  HostScopeTool,
  MonorepoWideScript,
  ResolveCiCheckCommandOptions,
  ResolvedCiCommand,
} from "./ci-host-scope.js";
export {
  collectExecOutput,
  formatCiCheckError,
  formatFailureExcerpt,
  latestCiFailure,
  latestCiFailuresByLoop,
  listCiFailureLogs,
  isValidLoopLogKey,
  resolveCiLogLoopKey,
  parseFirstFailingTest,
  parseGateExcerpt,
  readCiFailureLog,
  writeCiFailureLog,
} from "./ci-failure.js";
export type { CiFailureLogMeta, ExecFailureOutput } from "./ci-failure.js";
export {
  clearCiCache,
  computeCheckInputHash,
  getCachedResult,
  recordCheckPass,
  resolveCheckInputPaths,
} from "./ci-cache.js";
export type { CheckInputScopeOptions, CiCacheEntry, CiCacheData } from "./ci-cache.js";
