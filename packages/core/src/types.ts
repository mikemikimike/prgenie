export type LocalPrStatus =
  "draft" | "ready" | "review_interrupted" | "changes_requested" | "reviewed" | "approved";

/** Last implementor CI result for soft-blocking ready (/ ). */
export type ReadyCiOutcome = "passed" | "skipped" | "failed" | "incomplete";

/** Per-check result stored on readyCi (-R4). */
export interface ReadyCiCheckResult {
  name: string;
  outcome: "passed" | "failed" | "skipped";
  reason?: string | null;
}

/** Per-check skip recorded at ready (). */
export interface ReadyCiCheckSkip {
  name: string;
  reason: string;
}

export interface ReadyCiRecord {
  /** Absent on legacy packets and explicit human skips. */
  runId?: string;
  headSha: string;
  recordedAt: string;
  outcome: ReadyCiOutcome;
  /** Present when outcome is skipped — body form is "CI skipped: <reason>". */
  skipReason?: string | null;
  checks?: string[];
  /** Every planned check with its result when readyCi was recorded (-R4). */
  checkResults?: ReadyCiCheckResult[];
  /** Planned check names when readyCi was recorded — export gate scope must match to carry skips. */
  skipScope?: string[];
  /** Individual checks skipped at ready with an intentional reason (not fail-fast). */
  checkSkips?: ReadyCiCheckSkip[];
}

/** Explicit human override when export gate is blocked (). */
export interface ExportGateOverride {
  who: string;
  why: string;
  /** HEAD this override authorizes — cleared when the tip moves. */
  headSha: string;
  recordedAt: string;
}

export type CommentRole = "human" | "agent" | "reviewer";

/** Finding lifecycle: agent addresses, reviewer resolves. */
export type CommentStatus = "open" | "addressed" | "resolved";

export interface LocalPrComment {
  id: string;
  body: string;
  createdAt: string;
  author: string;
  role: CommentRole;
  status: CommentStatus;
  path?: string;
  line?: number;
  side?: "left" | "right";
  replyTo?: string;
  resolvedAt?: string;
  resolvedBy?: string;
  /** HEAD sha this review-request root was upserted for (dedupe). */
  forSha?: string;
}

export interface CommentThread {
  root: LocalPrComment;
  replies: LocalPrComment[];
}

/** One implement↔review cycle in the loop-detail COMMENTS column (). */
export interface CommentRound {
  /** 1-based round number in chronological order. */
  round: number;
  threads: CommentThread[];
  /** Findings still open or addressed (not resolved). */
  openCount: number;
  /** Findings with status resolved. */
  resolvedCount: number;
}

export interface LocalPrSource {
  kind: "subagent" | "cli" | "extension";
  subagentType?: string;
  subagentId?: string;
  task?: string;
}

/** cheap = default implementor; strong = explicit `tier: strong` marker or two reviewer rejections (). */
export type ImplementorTier = "cheap" | "strong";

export interface LocalPr {
  id: string;
  title: string;
  body: string;
  status: LocalPrStatus;
  headRef: string;
  baseRef: string;
  headSha: string;
  baseSha: string;
  worktreePath: string | null;
  comments: LocalPrComment[];
  source: LocalPrSource | null;
  createdAt: string;
  updatedAt: string;
  /** HEAD sha recorded when the loop became ready — drift baseline for complete_review. */
  reviewRequestedSha: string | null;
  /** HEAD sha we last told the implementor chat to spawn a reviewer for (once per HEAD). */
  reviewerNotifiedSha: string | null;
  /**
   * Written only by completeLocalPrReview when it clears review (status reviewed).
   * Not inferred from comment text. Any other status write removes it .
   */
  completeReviewClear?: {
    at: string;
    headSha: string;
  };
  /**
   * Last implementor `run_ci` / explicit skip for this tip .
   * Soft-blocks `set_status ready` until passed or skipped for current headSha.
   */
  readyCi?: ReadyCiRecord | null;
  /**
   * Recorded override allowing export while the gate is blocked .
   * Must also appear in the loop body (who, why, skipped checks).
   */
  exportGateOverride?: ExportGateOverride | null;
  /**
   * Last full shepherd/export-gate snapshot (review + preflight + gh + CI).
   * Human-exportable UI is fail-closed: missing/stale/pending is not exportable.
   */
  exportGate?: ExportGateSnapshot | null;
  /** Last implementor spawn tier (measurement). */
  implementorTier?: ImplementorTier | null;
  /** Model slug read from plugin agent frontmatter at last implementor spawn. */
  implementorModel?: string | null;
  /** Completed implement↔review rounds (grouping). */
  reviewRoundCount?: number;
  /** New implementor Task spawns (not resumes) for this loop. */
  implementorRoundCount?: number;
  /** Reviewer rejections (complete_review → changes_requested) for tier bump (). */
  failedAcRoundCount?: number;
  /** Logged when strong tier was chosen on spawn. */
  lastTierBumpReason?: string | null;
  /** Repo-local review guidance snapshot (). */
  reviewGuidance?: ReviewGuidanceSnapshot | null;
  /** Repo-local implementor context paths (). */
  repoContext?: RepoContextSnapshot | null;
}

/** Truncated repo review guidance recorded on the loop packet (). */
export interface ReviewGuidanceSnapshot {
  sourcePath: string | null;
  sourceKind: "canonical" | "cursor-rule" | "claude-md" | null;
  contentHash: string | null;
  recordedAt: string;
  excerpt: string | null;
  zeroToleranceCategories: string[];
  stackCategories: string[];
}

/** Repo-local context paths for implementor (). */
export interface RepoContextSnapshot {
  sourcePath: string | null;
  contentHash: string | null;
  recordedAt: string;
  paths: string[];
  required: boolean;
  missing: boolean;
}

export type ExportGateStatus = "ready" | "blocked" | "pending";

export type ExportGateCheck = "review" | "preflight" | "github" | "ci";

export interface ExportGateReason {
  check: ExportGateCheck;
  message: string;
}

export interface ExportGateCiCheck {
  name: string;
  passed: boolean;
  skipped?: boolean;
  excerpt?: string;
  logPath?: string;
  elapsedMs?: number;
  reason?: string;
}

export interface ExportGateCiPlan {
  checks: string[];
  /** Selection reasons (); may be a legacy single string when read from disk. */
  reason: string[];
  uncertain?: boolean;
}

/** Persisted shepherd result used to gate Push to origin / export. */
export interface ExportGateSnapshot {
  status: ExportGateStatus;
  reasons: ExportGateReason[];
  headSha: string;
  evaluatedAt: string | null;
  /** Smart-CI selection shown in the panel + chat card. */
  ciPlan?: ExportGateCiPlan | null;
  /** Per-check results for the breakout modal (excerpt/log). */
  ciChecks?: ExportGateCiCheck[] | null;
  /** Path local CI ran in (). */
  ciCwd?: string | null;
  /** Soft CI env/toolchain problem (/ ) — first-class, not skipValidation-only. */
  ciEnvUnhealthy?: { message: string; fixSteps?: string[] } | null;
}

export interface WorktreeInfo {
  path: string;
  head: string;
  branch: string | null;
  bare: boolean;
  detached: boolean;
}

export interface CreateLocalPrInput {
  title?: string;
  body?: string;
  base?: string;
  head?: string;
  source?: LocalPrSource;
}

export interface CaptureResult {
  action: "created" | "updated" | "skipped";
  reason?: string;
  pr?: LocalPr;
}

export const STATUSES: LocalPrStatus[] = [
  "draft",
  "ready",
  "review_interrupted",
  "changes_requested",
  "reviewed",
  "approved",
];

export const COMMENT_ROLES: CommentRole[] = ["human", "agent", "reviewer"];

export const COMMENT_STATUSES: CommentStatus[] = ["open", "addressed", "resolved"];

export interface Learning {
  id: string;
  pattern: string;
  guidance: string;
  sourceCommentId: string;
  sourcePrId: string;
  createdAt: string;
  learnedAt: string;
  disabled: boolean;
  path?: string;
  category?: string;
}

export interface PreflightIssue {
  learningId: string;
  pattern: string;
  guidance: string;
  matchedIn: "diff" | "title" | "body";
  path?: string;
}

export interface PreflightResult {
  passed: boolean;
  issues: PreflightIssue[];
}
