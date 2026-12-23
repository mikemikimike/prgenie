import os from "node:os";
import {
  addLocalPrComment,
  addressLocalPrComment,
  addressedReviewComments,
  archiveLoopsMergedOnGithub,
  attachLocalPr,
  bindRepoGithub,
  claimReview,
  commentThreads,
  completeLocalPrReview,
  createLocalPr,
  deleteLearning,
  deleteLocalPr,
  deleteLocalPrComment,
  disableLearning,
  editLocalPrComment,
  enableLearning,
  exportLocalPr,
  recordExportGateOverride,
  ensureWorktreeForLoop,
  findLocalPrForCurrentWorktree,
  resolveMcpGitRoot,
  formatLearningDigest,
  generateLearningDigest,
  getLearning,
  getLocalPr,
  getLocalPrDiff,
  getLocalPrNameStatus,
  getRepoGithubBind,
  describeRepoGithubBind,
  requireGithubBindForReviewed,
  getRepoWatch,
  LISTEN_REMOVED_MESSAGE,
  listGhAccounts,
  listLearnings,
  listLocalPrs,
  listSessions,
  listWorktrees,
  pendingReviewComments,
  isArchivedPr,
  refreshLocalPrHead,
  reopenLocalPr,
  resolveLocalPrComment,
  runPreflight,
  setLocalPrStatus,
  markReviewInterrupted,
  resumeReview,
  formatSessionReconcileDigest,
  reconcileSessionLoops,
  reconcileOneLoop,
  abortCiForSteward,
  assertLoopNotCancelled,
  clearLoopCancel,
  createProgressCardSink,
  evaluateAndStoreExportGate,
  bindSteward,
  listStewardBindings,
  stewardNext,
  updateLocalPr,
  type CommentRole,
  type LocalPr,
  type LocalPrStatus,
} from "@prgenie/core";

import { writeSync } from "node:fs";
import { runOrPollCi } from "./mcp-ci-run.js";
import type { Readable } from "node:stream";
import {
  assertMcpCiPlanNotFullSuite,
  extractProgressToken,
  isMcpHeavyTool,
  withMcpProgress,
  type McpProgressSession,
} from "./mcp-progress.js";
import { encodeMcpFrame, MCP_STDIO_READY, takeMcpMessages } from "./mcp-stdio.js";

type Json = Record<string, unknown>;

function writeMessage(msg: Json): void {
  // writeSync so Windows piped stdout is not block-buffered (Connecting… / 0 tools).
  writeSync(1, encodeMcpFrame(msg));
}

function ok(id: unknown, result: unknown): void {
  writeMessage({ jsonrpc: "2.0", id, result });
}

function notify(method: string, params?: Json): void {
  writeMessage(params ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", method });
}

function fail(id: unknown, code: number, message: string): void {
  writeMessage({ jsonrpc: "2.0", id, error: { code, message } });
}

type HandleToolOptions = {
  /** Live MCP progress/heartbeat session for git+CI-heavy tools (). */
  mcpProgress?: McpProgressSession;
  /** Client cancel / MCP timeout — aborts in-flight export and CI (R4). */
  signal?: AbortSignal;
};

const mcpInFlight = new Map<string | number, AbortController>();

function mcpRequestKey(id: unknown): string | number | null {
  if (typeof id === "string" || typeof id === "number") return id;
  return null;
}

function abortInFlightRequest(requestId: unknown): void {
  const key = mcpRequestKey(requestId);
  if (key === null) return;
  mcpInFlight.get(key)?.abort();
}

function abortAllInFlight(): void {
  for (const controller of mcpInFlight.values()) controller.abort();
}

/** `notifications/cancelled` request id, or null when this message is not a cancel. */
function cancelRequestId(msg: unknown): string | number | null {
  if (!msg || typeof msg !== "object") return null;
  if ((msg as { method?: unknown }).method !== "notifications/cancelled") return null;
  const params = (msg as { params?: { requestId?: unknown } }).params;
  return mcpRequestKey(params?.requestId);
}

/** Abort live controllers for cancel frames already buffered. Does not consume them. */
function abortCancelsIn(messages: readonly unknown[]): void {
  for (const raw of messages) {
    const requestId = cancelRequestId(raw);
    if (requestId !== null) abortInFlightRequest(requestId);
  }
}

export type McpToolHandler = (
  name: string,
  args: Json,
  options?: HandleToolOptions,
) => Promise<unknown>;

function withCommentViews(pr: LocalPr) {
  return {
    ...pr,
    pendingComments: pendingReviewComments(pr),
    addressedComments: addressedReviewComments(pr),
    threads: commentThreads(pr.comments),
  };
}

export async function handleTool(
  name: string,
  args: Json,
  options: HandleToolOptions = {},
): Promise<unknown> {
  const mcpProgress = options.mcpProgress;
  if (name === "gh_list" || name === "github_list") {
    return listGhAccounts();
  }
  const cwd =
    typeof args.cwd === "string" && args.cwd.trim()
      ? await resolveMcpGitRoot(args.cwd)
      : await resolveMcpGitRoot();
  switch (name) {
    case "gh_status":
    case "github_status":
      mcpProgress?.report("resolving gh accounts / bind");
      return {
        accounts: await listGhAccounts(),
        bound: await getRepoGithubBind(cwd),
      };
    case "gh_use":
    case "github_use":
      return bindRepoGithub(cwd, String(args.login ?? ""));
    case "list_sessions":
      return listSessions(cwd, {
        limit: typeof args.limit === "number" ? args.limit : undefined,
        hook: typeof args.hook === "string" ? args.hook : undefined,
        since: typeof args.since === "string" ? args.since : undefined,
      });
    case "learning_digest": {
      const summary = await generateLearningDigest(cwd, {
        sessionLimit: typeof args.sessionLimit === "number" ? args.sessionLimit : undefined,
        since: typeof args.since === "string" ? args.since : undefined,
      });
      return {
        summary,
        formatted: formatLearningDigest(summary),
      };
    }
    case "list_worktrees":
      return listWorktrees(cwd);
    case "list_local_prs": {
      mcpProgress?.report("listing local PRs");
      await archiveLoopsMergedOnGithub(cwd).catch(() => []);
      const search =
        typeof args.search === "string"
          ? args.search
          : typeof args.query === "string"
            ? args.query
            : undefined;
      const inArg = args.in;
      const inFields = Array.isArray(inArg)
        ? inArg.filter((f) => f === "title" || f === "body" || f === "comment" || f === "file")
        : typeof inArg === "string"
          ? inArg
              .split(",")
              .map((s) => s.trim())
              .filter((f) => f === "title" || f === "body" || f === "comment" || f === "file")
          : undefined;
      const prs = (await listLocalPrs(cwd, { search, in: inFields })).map(withCommentViews);
      const status = typeof args.status === "string" ? args.status : "";
      const inbox = args.inbox === true;
      const all = args.all === true;
      if (inbox) {
        const mine = await findLocalPrForCurrentWorktree(cwd);
        if (
          !mine ||
          mine.status !== "changes_requested" ||
          pendingReviewComments(mine).length === 0
        ) {
          return [];
        }
        return [withCommentViews(mine)];
      }
      return prs.filter((pr) => {
        if (status && pr.status !== status) return false;
        if (!status && !all && isArchivedPr(pr)) return false;
        return true;
      });
    }
    case "create_local_pr": {
      const pr = await createLocalPr(cwd, {
        title: typeof args.title === "string" ? args.title : undefined,
        body: typeof args.body === "string" ? args.body : undefined,
        base: typeof args.base === "string" ? args.base : undefined,
        head: typeof args.head === "string" ? args.head : undefined,
      });
      const githubBind = await describeRepoGithubBind(cwd);
      return { ...withCommentViews(pr), githubBind };
    }
    case "attach_local_pr":
      return attachLocalPr(cwd, {
        source: String(args.source ?? ""),
        title: typeof args.title === "string" ? args.title : undefined,
        body: typeof args.body === "string" ? args.body : undefined,
        base: typeof args.base === "string" ? args.base : undefined,
      });
    case "update_local_pr":
      return updateLocalPr(cwd, String(args.id ?? ""), {
        title: typeof args.title === "string" ? args.title : undefined,
        body: typeof args.body === "string" ? args.body : undefined,
      });
    case "get_local_pr": {
      // : persist tip refresh so headSha matches worktree (invalidate reviewed on move).
      mcpProgress?.report("refreshing local PR head");
      const pr = await refreshLocalPrHead(cwd, String(args.id ?? ""));
      const githubBind = await describeRepoGithubBind(cwd);
      return { ...withCommentViews(pr), githubBind };
    }
    case "set_status": {
      const status = args.status as LocalPrStatus;
      if (status === "reviewed") {
        await requireGithubBindForReviewed(cwd);
      }
      const pr = await setLocalPrStatus(cwd, String(args.id ?? ""), status, {
        skipPreflight: typeof args.skipPreflight === "boolean" ? args.skipPreflight : undefined,
        ciSkipReason: typeof args.ciSkipReason === "string" ? args.ciSkipReason : undefined,
        ciSkipChecks: Array.isArray(args.ciSkipChecks)
          ? args.ciSkipChecks.filter(
              (name): name is string => typeof name === "string" && name.trim() !== "",
            )
          : undefined,
      });
      const githubBind = await describeRepoGithubBind(cwd);
      return { ...withCommentViews(pr), githubBind };
    }
    case "add_comment": {
      const role = typeof args.role === "string" ? (args.role as CommentRole) : undefined;
      const author = typeof args.author === "string" ? args.author : undefined;
      return addLocalPrComment(cwd, String(args.id ?? ""), String(args.body ?? ""), {
        role,
        author,
        path: typeof args.path === "string" ? args.path : undefined,
        line: typeof args.line === "number" ? args.line : undefined,
        side: args.side === "left" || args.side === "right" ? args.side : undefined,
        replyTo: typeof args.replyTo === "string" ? args.replyTo : undefined,
      });
    }
    case "address_comment":
      return addressLocalPrComment(
        cwd,
        String(args.id ?? ""),
        String(args.commentId ?? ""),
        String(args.body ?? ""),
        { author: typeof args.author === "string" ? args.author : undefined },
      );
    case "resolve_comment":
      return resolveLocalPrComment(
        cwd,
        String(args.id ?? ""),
        String(args.commentId ?? ""),
        String(args.body ?? ""),
        {
          author: typeof args.author === "string" ? args.author : undefined,
          role: args.role === "human" ? "human" : "reviewer",
        },
      );
    case "edit_comment":
      return editLocalPrComment(
        cwd,
        String(args.id ?? ""),
        String(args.commentId ?? ""),
        String(args.body ?? ""),
      );
    case "delete_comment":
      return deleteLocalPrComment(cwd, String(args.id ?? ""), String(args.commentId ?? ""));
    case "complete_review": {
      // Probe pending findings first so changes_requested path does not require bind.
      const before = await refreshLocalPrHead(cwd, String(args.id ?? ""));
      const openFindings = pendingReviewComments(before);
      if (openFindings.length === 0 && !isArchivedPr(before)) {
        await requireGithubBindForReviewed(cwd);
      }
      const done = await completeLocalPrReview(cwd, String(args.id ?? ""), {
        author: typeof args.author === "string" ? args.author : undefined,
        body: typeof args.body === "string" ? args.body : undefined,
        allowDrift: args.allowDrift === true,
      });
      const githubBind = await describeRepoGithubBind(cwd);
      return { ...withCommentViews(done), githubBind };
    }
    case "get_diff": {
      const paths = Array.isArray(args.paths)
        ? args.paths.filter((p): p is string => typeof p === "string")
        : undefined;
      return {
        files: await getLocalPrNameStatus(cwd, String(args.id ?? "")),
        diff: await getLocalPrDiff(cwd, String(args.id ?? ""), {
          maxBytes: 80_000,
          stat: args.stat === true,
          paths,
        }),
        truncatedHint:
          "If diff ends with truncated, call get_diff with stat=true then again with paths for individual files.",
      };
    }
    case "delete_local_pr":
      return deleteLocalPr(cwd, String(args.id ?? ""));
    case "reopen_local_pr":
      return reopenLocalPr(cwd, String(args.id ?? ""));
    case "watch_status":
      return getRepoWatch(cwd);
    case "watch_stop":
    case "watch_start":
      throw new Error(LISTEN_REMOVED_MESSAGE);
    case "claim_review":
      return claimReview(cwd, String(args.id ?? ""), {
        headSha: typeof args.headSha === "string" ? args.headSha : undefined,
        source: typeof args.source === "string" ? args.source : "mcp",
      });
    case "ensure_worktree": {
      const pr = await getLocalPr(cwd, String(args.id ?? ""));
      const dest = await ensureWorktreeForLoop(cwd, pr, {
        staleLoopIds: (await listLocalPrs(cwd))
          .filter((p) => p.id !== pr.id && isArchivedPr(p))
          .map((p) => p.id),
        liveLoopIds: (await listLocalPrs(cwd)).filter((p) => !isArchivedPr(p)).map((p) => p.id),
      });
      return { ...pr, worktreePath: dest };
    }
    case "export_local_pr":
      mcpProgress?.report("exporting local PR");
      return exportLocalPr(cwd, String(args.id ?? ""), {
        signal: options.signal,
        onProgress: (event) => mcpProgress?.onCiProgress(event),
      });
    case "record_export_gate_override": {
      const who = os.userInfo().username.trim();
      if (!who) {
        throw new Error("Cannot record export gate override: OS username is empty");
      }
      return recordExportGateOverride(cwd, String(args.id ?? ""), {
        who,
        why: String(args.why ?? ""),
      });
    }
    case "list_learnings":
      return listLearnings(cwd, {
        disabled: typeof args.disabled === "boolean" ? args.disabled : undefined,
        category: typeof args.category === "string" ? args.category : undefined,
      });
    case "get_learning":
      return getLearning(cwd, String(args.id ?? ""));
    case "disable_learning":
      return disableLearning(cwd, String(args.id ?? ""));
    case "enable_learning":
      return enableLearning(cwd, String(args.id ?? ""));
    case "delete_learning":
      return deleteLearning(cwd, String(args.id ?? ""));
    case "run_preflight": {
      const pr = await getLocalPr(cwd, String(args.id ?? ""));
      return runPreflight(cwd, pr);
    }
    case "mark_review_interrupted": {
      const pr = await markReviewInterrupted(cwd, String(args.id ?? ""), {
        reason: typeof args.reason === "string" ? args.reason : undefined,
      });
      return withCommentViews(pr);
    }
    case "resume_review": {
      const pr = await resumeReview(cwd, String(args.id ?? ""));
      const rows = await reconcileOneLoop(cwd, pr.id);
      return { ...withCommentViews(pr), reconcile: rows };
    }
    case "reconcile_session": {
      if (args.id) {
        return reconcileOneLoop(cwd, String(args.id));
      }
      const rows = await reconcileSessionLoops(cwd);
      return { rows, digest: formatSessionReconcileDigest(rows) };
    }
    case "run_ci": {
      const failing =
        typeof args.failingChecks === "string"
          ? args.failingChecks
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : Array.isArray(args.failingChecks)
            ? (args.failingChecks as unknown[]).filter((s): s is string => typeof s === "string")
            : [];
      // Caller-forced full suite via args.checks — refuse at MCP boundary .
      if (Array.isArray(args.checks)) {
        const forced = (args.checks as unknown[]).filter((s): s is string => typeof s === "string");
        assertMcpCiPlanNotFullSuite({
          checks: forced,
          reason: ["MCP args.checks"],
        });
      }
      const loop = await refreshLocalPrHead(cwd, String(args.id ?? ""));
      assertLoopNotCancelled(cwd, loop.id);
      mcpProgress?.report("run_ci selecting checks");
      return runOrPollCi(cwd, loop, args.runId, args.waitMs, {
        failingChecks: failing,
        failFast: args.failFast === false ? false : undefined,
        parallel: args.parallel === false ? false : undefined,
        skipCache: args.skipCache === true,
        signal: options.signal,
        onProgress: (event) => {
          mcpProgress?.onCiProgress(event);
        },
      });
    }
    case "clear_loop_cancel": {
      const loopId = (await getLocalPr(cwd, String(args.id ?? ""))).id;
      clearLoopCancel(cwd, loopId);
      return { id: loopId, cleared: true };
    }
    case "abort_ci": {
      mcpProgress?.report("aborting CI");
      return abortCiForSteward(
        cwd,
        String(args.id ?? ""),
        typeof args.headSha === "string" ? args.headSha : undefined,
      );
    }
    case "shepherd_status": {
      mcpProgress?.report("shepherd / export gate");
      const card = createProgressCardSink((line) => process.stderr.write(`${line}\n`));
      const result = await evaluateAndStoreExportGate(cwd, String(args.id ?? ""), {
        onProgress: (event) => {
          card.onProgress(event);
          mcpProgress?.onCiProgress(event);
        },
      });
      if (result.ciPlan) assertMcpCiPlanNotFullSuite(result.ciPlan);
      return { ...result, progressCard: card.card() };
    }
    case "bind_steward":
      return bindSteward(cwd, String(args.id ?? ""), {
        implementorTaskId:
          args.implementorTaskId === undefined
            ? undefined
            : (args.implementorTaskId as string | null),
        reviewerTaskId:
          args.reviewerTaskId === undefined ? undefined : (args.reviewerTaskId as string | null),
      });
    case "steward_next": {
      if (!args.id) return listStewardBindings(cwd);
      mcpProgress?.report("steward_next");
      const card = createProgressCardSink((line) => process.stderr.write(`${line}\n`));
      const result = await stewardNext(cwd, String(args.id), {
        implementorTaskId:
          args.implementorTaskId === undefined
            ? undefined
            : (args.implementorTaskId as string | null),
        reviewerTaskId:
          args.reviewerTaskId === undefined ? undefined : (args.reviewerTaskId as string | null),
        restart: args.restart === true,
        implementorMissing: args.implementorMissing === true,
        implementorFailed: args.implementorFailed === true,
        reviewerMissing: args.reviewerMissing === true,
        reviewerFailed: args.reviewerFailed === true,
        evaluateGate: args.evaluateGate === false ? false : undefined,
        onProgress: (event) => {
          card.onProgress(event);
          mcpProgress?.onCiProgress(event);
        },
      });
      if (result.exportGate?.ciPlan) assertMcpCiPlanNotFullSuite(result.exportGate.ciPlan);
      return { ...result, progressCard: card.snapshot().checks.length ? card.card() : undefined };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export const tools = [
  {
    name: "list_sessions",
    description:
      "Read PR Genie session history from sessions.jsonl (newest first). Skips corrupt lines. Optional limit (default 50), hook filter, and since ISO timestamp.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        limit: { type: "number", description: "Max events to return (newest first). Default 50." },
        hook: { type: "string", description: "Exact hook name filter, e.g. subagentStop." },
        since: { type: "string", description: "Inclusive ISO lower bound on event.at." },
      },
    },
  },
  {
    name: "learning_digest",
    description:
      "Generate a learning digest from session history and PR comment patterns. Shows what keeps getting flagged in reviews: common issues, frequently commented files, recurring patterns, and session activity. Useful for understanding review trends and common mistakes.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        sessionLimit: {
          type: "number",
          description: "Max sessions to analyze (default 100).",
        },
        since: {
          type: "string",
          description: "Only analyze comments and sessions since this ISO timestamp.",
        },
      },
    },
  },
  {
    name: "list_worktrees",
    description: "List git worktrees. PR Genie also ensures one worktree per loop.",
    inputSchema: { type: "object", properties: { cwd: { type: "string" } } },
  },
  {
    name: "ensure_worktree",
    description:
      "Ensure this loop has a git worktree and return its path. Creates a sibling <repo>.loops/<id> checkout (exclusive; never the primary folder).",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" }, cwd: { type: "string" } },
    },
  },
  {
    name: "list_local_prs",
    description:
      "List unpublished local pull requests. Approved (exported) loops are archived and hidden unless all=true or status=approved. status=ready is the reviewer queue (comments may still be accumulating). status=reviewed is waiting on the human. inbox=true is only this worktree's loop when it is changes_requested with open pendingComments. search/query matches title, body, comments, and changed file paths (case-insensitive substring). Optional in limits fields to title,body,comment,file.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        status: {
          type: "string",
          enum: ["draft", "ready", "changes_requested", "reviewed", "approved"],
        },
        inbox: {
          type: "boolean",
          description:
            "Only this worktree's loop, and only if it is changes_requested with open pendingComments.",
        },
        all: {
          type: "boolean",
          description: "Include archived (approved/exported) loops. Hidden by default.",
        },
        search: {
          type: "string",
          description:
            "Case-insensitive substring across title, body, comments, and changed files.",
        },
        query: {
          type: "string",
          description: "Alias for search.",
        },
        in: {
          description:
            "Limit search fields: title, body, comment, file (array or comma-separated string).",
        },
      },
    },
  },
  {
    name: "create_local_pr",
    description:
      "Create a local PR (unpublished review loop) from the current branch or a named head. Only when the user asked for a local PR / loop / /start / /steward (or an existing live loop needs a packet). Always set body to a reviewer summary (why, what changed, how to test). After create, Switch/open the returned worktreePath (../<repo>.loops/<id>) and do all edits/commits/CI there — never in primary when an exclusive worktree exists. Returns githubBind (bound/prompt) — bind before reviewed/export if unbound. Refuses if primary has dirty tracked packages/plugin/hooks|mcp/*.cjs build artifacts (stash/restore first). Do not git push or gh pr create.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        body: {
          type: "string",
          description: "Loop summary for reviewers: why, what changed, how to test.",
        },
        base: { type: "string" },
        head: { type: "string" },
        cwd: { type: "string" },
      },
    },
  },
  {
    name: "attach_local_pr",
    description:
      "Attach an existing GitHub PR or remote branch into a new PR Genie lane. Fetches PR/branch metadata from GitHub and creates a local lane with the same gating (review + preflight + export shepherd). Accepts GitHub PR number (#123), PR URL, or branch name. The branch is fetched but not checked out until worktree creation. The lane starts as draft and follows the same review/export workflow as locally-created lanes. Do not use for merged PRs.",
    inputSchema: {
      type: "object",
      required: ["source"],
      properties: {
        source: {
          type: "string",
          description:
            "GitHub PR number (e.g., '123' or '#123'), PR URL, or remote branch name to attach.",
        },
        title: {
          type: "string",
          description: "Override title (default: from PR metadata or branch commit).",
        },
        body: {
          type: "string",
          description: "Override body/summary (default: from PR body or empty).",
        },
        base: {
          type: "string",
          description: "Override base branch (default: from PR or repo default).",
        },
        cwd: { type: "string" },
      },
    },
  },
  {
    name: "update_local_pr",
    description:
      "Update a local PR title and/or body (the reviewer summary). Use this to fill or refresh the summary before set_status ready.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
        cwd: { type: "string" },
      },
    },
  },
  {
    name: "get_local_pr",
    description:
      "Show one local PR by id (prefix allowed). body is the author summary for reviewers. pendingComments are open findings. The implementor inbox only acts on them when status is changes_requested. addressedComments are waiting for the reviewer to resolve. threads nest agent replies under those findings.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" }, cwd: { type: "string" } },
    },
  },
  {
    name: "set_status",
    description:
      'Set local PR status: draft, ready, review_interrupted, changes_requested, reviewed, approved. reviewed means the automated reviewer cleared and the steward will run the export gate — not a human handoff. Setting reviewed requires a repo gh bind; returns githubBind. When setting to ready, a pattern preflight check runs automatically; pass skipPreflight=true to bypass. Ready is soft-blocked until run_ci is green for HEAD or ciSkipReason / a "CI skipped: <reason>" comment is recorded. Before ready, run MCP run_ci / prgenie ci and fix failures in-worktree.',
    inputSchema: {
      type: "object",
      required: ["id", "status"],
      properties: {
        id: { type: "string" },
        status: {
          type: "string",
          enum: [
            "draft",
            "ready",
            "review_interrupted",
            "changes_requested",
            "reviewed",
            "approved",
          ],
        },
        skipPreflight: {
          type: "boolean",
          description:
            "Skip preflight check when setting to ready. Use only when preflight issues are false positives or you want to override.",
        },
        ciSkipReason: {
          type: "string",
          description:
            'explicit skip reason when toolchain cannot run. Records readyCi as skipped for current HEAD (stored as "CI skipped: <reason>").',
        },
        ciSkipChecks: {
          type: "array",
          items: { type: "string" },
          description:
            "check names this human skip covers. Recorded as checkSkips and skipScope for the current HEAD. A prior readyCi on a different HEAD is ignored.",
        },
        cwd: { type: "string" },
      },
    },
  },
  {
    name: "add_comment",
    description:
      "Add a local review comment. role=human is an open finding and sets the loop to changes_requested unless archived. role=reviewer files a finding while status stays ready until complete_review — except on a reviewed loop, where a new reviewer finding flips to changes_requested so the implementor is woken. role=agent is a reply nested under the last finding unless replyTo is set; Review requested stays a root. Archived loops stay archived. Do not git push.",
    inputSchema: {
      type: "object",
      required: ["id", "body"],
      properties: {
        id: { type: "string" },
        body: { type: "string" },
        role: { type: "string", enum: ["human", "agent", "reviewer"] },
        author: { type: "string" },
        path: { type: "string" },
        line: { type: "number" },
        side: { type: "string", enum: ["left", "right"] },
        replyTo: { type: "string", description: "Nest this comment under an existing comment id." },
        cwd: { type: "string" },
      },
    },
  },
  {
    name: "address_comment",
    description:
      "Implementor: mark an open finding addressed and attach a reply under it. Addressing the last open finding sets the loop to ready, refreshes HEAD, and posts Review requested so the reviewer queue can pick it up. The reviewer resolves addressed comments. Do not git push.",
    inputSchema: {
      type: "object",
      required: ["id", "commentId", "body"],
      properties: {
        id: { type: "string" },
        commentId: { type: "string" },
        body: { type: "string" },
        author: { type: "string" },
        cwd: { type: "string" },
      },
    },
  },
  {
    name: "resolve_comment",
    description:
      "Reviewer or human: mark an addressed finding resolved and attach a reply under it. If nothing open or addressed remains, the loop becomes reviewed (review cleared; steward runs the export gate — not a human handoff). Do not git push.",
    inputSchema: {
      type: "object",
      required: ["id", "commentId", "body"],
      properties: {
        id: { type: "string" },
        commentId: { type: "string" },
        body: { type: "string" },
        author: { type: "string" },
        role: { type: "string", enum: ["reviewer", "human"] },
        cwd: { type: "string" },
      },
    },
  },
  {
    name: "edit_comment",
    description:
      "Edit the body of an open finding (human or reviewer). Does not change status. Archived loops and non-open findings are refused. Do not git push.",
    inputSchema: {
      type: "object",
      required: ["id", "commentId", "body"],
      properties: {
        id: { type: "string" },
        commentId: { type: "string" },
        body: { type: "string" },
        cwd: { type: "string" },
      },
    },
  },
  {
    name: "delete_comment",
    description:
      "Delete an open finding and replies under it. Addressed/resolved threads are refused. Do not git push.",
    inputSchema: {
      type: "object",
      required: ["id", "commentId"],
      properties: {
        id: { type: "string" },
        commentId: { type: "string" },
        cwd: { type: "string" },
      },
    },
  },
  {
    name: "complete_review",
    description:
      "Reviewer: end of review. Always call this when finished. Open findings set the loop to changes_requested for the implementor. No open findings sets reviewed (review cleared; steward runs the export gate) and requires a repo gh bind — returns githubBind with prompt if unbound. Ready-for-human / Push language only after handoff_human. Resolves remaining addressed comments. Refuses when HEAD moved after Review requested unless allowDrift=true — re-diff and file findings first. Archived loops stay archived. Do not git push.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        body: { type: "string" },
        author: { type: "string" },
        allowDrift: {
          type: "boolean",
          description: "Finalize even when headSha differs from reviewRequestedSha. Default false.",
        },
        cwd: { type: "string" },
      },
    },
  },
  {
    name: "get_diff",
    description:
      "Return name-status and diff for a local PR. Use stat=true for a summary first; use paths to fetch individual files when the full diff would truncate at 80KB.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        cwd: { type: "string" },
        stat: {
          type: "boolean",
          description: "Return git diff --stat instead of the full patch.",
        },
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Limit the diff to these paths (after --).",
        },
      },
    },
  },
  {
    name: "delete_local_pr",
    description:
      "Permanently delete a local PR packet, its refs, and any sibling .loops worktree. Prefer archive via export for shipped work. Do not git push.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" }, cwd: { type: "string" } },
    },
  },
  {
    name: "reopen_local_pr",
    description:
      "Reopen an archived (approved) loop as changes_requested and recreate its worktree. Do not git push.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" }, cwd: { type: "string" } },
    },
  },
  {
    name: "watch_status",
    description:
      "Show export-halt state under .git/agent-console/watch.json. Inbox/queue listen is removed — use /steward. Export halt still sets both lanes.",
    inputSchema: { type: "object", properties: { cwd: { type: "string" } } },
  },
  {
    name: "watch_stop",
    description:
      "Removed. Listen flywheel is gone. Use /steward (steward_next / bind_steward). This tool always errors.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        role: {
          type: "string",
          enum: ["inbox", "queue"],
        },
      },
    },
  },
  {
    name: "watch_start",
    description:
      "Removed. Listen flywheel is gone. Use /steward (steward_next / bind_steward). This tool always errors.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        role: {
          type: "string",
          enum: ["inbox", "queue"],
        },
      },
    },
  },
  {
    name: "claim_review",
    description:
      "Claim exclusive in-flight reviewer for a ready loop HEAD (id + headSha). Returns claimed=false with reason already_claimed if another reviewer is already in flight for that HEAD. Skip Tasking when not claimed. Do not git push.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        cwd: { type: "string" },
        headSha: {
          type: "string",
          description: "Optional. Defaults to the packet headSha. Mismatch refuses the claim.",
        },
        source: {
          type: "string",
          description: "Who is claiming (queue, hook, mcp). Stored on the claim file.",
        },
      },
    },
  },
  {
    name: "export_local_pr",
    description:
      "Developer command: validate review status and preflight, then git push, open a GitHub PR, archive the loop, check the main workspace off the loop branch, and remove the extra .loops worktree. Only when the developer explicitly asks to export. Export is blocked unless the export gate is ready (review complete, preflight clean, gh bound, local CI green). Re-export updates title/body on existing GitHub PRs via gh pr edit --body-file. Blocked export requires exportGateOverride (who/why) on the packet and each skipped check name in the body. Unbound gh fails before CI. On prune/checkout or body-update failure after push, returns partialFailure.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        cwd: { type: "string" },
      },
    },
  },
  {
    name: "record_export_gate_override",
    description:
      "Record exportGateOverride (why) bound to the loop's current HEAD when export is blocked on CI. who is taken from the OS username (agent-supplied who is ignored). The loop body must include that stored username, why, and each skipped check name (or the blocked CI message) before export succeeds. Override does not bypass review, preflight, or GitHub blocks.",
    inputSchema: {
      type: "object",
      required: ["id", "why"],
      properties: {
        id: { type: "string" },
        who: {
          type: "string",
          description: "Ignored — who is always the OS username stored on the packet.",
        },
        why: {
          type: "string",
          description: "Why export is allowed while CI is blocked (e.g. check name + reason).",
        },
        cwd: { type: "string" },
      },
    },
  },
  {
    name: "gh_list",
    description: "List GitHub CLI accounts (gh auth status). Does not switch.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "gh_status",
    description: "Show GitHub CLI accounts and which login this repo is bound to.",
    inputSchema: { type: "object", properties: { cwd: { type: "string" } } },
  },
  {
    name: "gh_use",
    description:
      "Bind this git repository to a gh login (writes .git/agent-console/github.json) and run gh auth switch. Does not bind other repos.",
    inputSchema: {
      type: "object",
      required: ["login"],
      properties: { login: { type: "string" }, cwd: { type: "string" } },
    },
  },
  {
    name: "list_learnings",
    description:
      "List learned patterns from resolved reviewer findings. Patterns are extracted during complete_review and matched during preflight before ready. Optional disabled filter (true shows only disabled, false shows only enabled, omit for all). Optional category filter.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        disabled: {
          type: "boolean",
          description: "Filter by disabled state. Omit to see all.",
        },
        category: {
          type: "string",
          description: "Filter by category (testing, types, style, security, performance, etc.).",
        },
      },
    },
  },
  {
    name: "get_learning",
    description: "Get a single learning by id (prefix match allowed).",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" }, cwd: { type: "string" } },
    },
  },
  {
    name: "disable_learning",
    description:
      "Disable a learning so it no longer blocks preflight. Use when a pattern is no longer relevant or was incorrectly extracted.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" }, cwd: { type: "string" } },
    },
  },
  {
    name: "enable_learning",
    description: "Re-enable a disabled learning.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" }, cwd: { type: "string" } },
    },
  },
  {
    name: "delete_learning",
    description: "Permanently delete a learning. Cannot be undone.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" }, cwd: { type: "string" } },
    },
  },
  {
    name: "run_preflight",
    description:
      "Run pattern-memory preflight on a local PR to see if any learned patterns would be matched. This is automatically run when set_status ready unless skipPreflight is set. Returns passed boolean and issues array. Distinct from run_ci (local format/lint/test).",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" }, cwd: { type: "string" } },
    },
  },
  {
    name: "mark_review_interrupted",
    description:
      "mark a ready loop review_interrupted after reviewer auth/host failure. Persists status so steward resumes the same reviewerTaskId without re-brief. Prefer this over leaving the loop ready with a dead Task.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        reason: { type: "string", description: "Default: auth failure" },
        cwd: { type: "string" },
      },
    },
  },
  {
    name: "resume_review",
    description:
      "one-command resume after review_interrupted → ready. Keeps reviewRequestedSha; steward should resume the same reviewer Task (no re-brief). Returns reconcile row with Task ids.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" }, cwd: { type: "string" } },
    },
  },
  {
    name: "reconcile_session",
    description:
      "/ stuck-Task slice: reconcile live loop status vs steward Task ids (one digest). Omit id for all live loops; pass id for one row. Use on session reconnect.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, cwd: { type: "string" } },
    },
  },
  {
    name: "run_ci",
    description:
      "Implementor preflight / CI-resume: run the same smart local CI shepherd will run (path-selected; confident package paths → scoped lint/typecheck/unit; unmappable/hard-config → skip with printable reason — never root monorepo pnpm test / full suite). Runs in the loop worktreePath (never a stale Cursor plugin install). If status is `running`, poll run_ci with the same id and returned runId; missing allPassed is not a failure. Only `completed` returns allPassed, checks, selection `{ checks[], reason[] }` (print both; empty checks + skipped means intentional skip), cwd (path CI ran in), and a progressCard. Streams MCP progress/heartbeats when a progress token is available; refuses stale full-suite plans at the MCP boundary. When selection is confident/packageScoped, do not substitute whole-repo pnpm test. When skipped, do not escalate to full suite — record the reason or run touched-package tests only. Fail-fast stops after the first package suite fail. Fix failures in the worktree before set_status ready or returning from a gate resume. On CI-resume pass failingChecks so those run even if the smart set would omit them. Cancel is abort_ci / loop panel Cancel (shared abort token). Skip only when the toolchain cannot run or selection skipped — say so; do not skip a flaky failure.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        cwd: { type: "string" },
        runId: {
          type: "string",
          description:
            "Poll the latest run on this HEAD. If status is running, call run_ci again with id and runId; never treat running as passed. Polls do not start checks.",
        },
        waitMs: {
          type: "integer",
          minimum: 0,
          maximum: 15000,
          description: "Initial wait before returning running and runId (default 15000 ms).",
        },
        failingChecks: {
          description: "Checks that must run on CI-resume (names or comma-separated string).",
        },
        failFast: {
          type: "boolean",
          description: "Stop remaining checks after the first failure. Default true.",
        },
        parallel: {
          type: "boolean",
          description: "Run independent checks concurrently. Default true.",
        },
        skipCache: { type: "boolean" },
      },
    },
  },
  {
    name: "clear_loop_cancel",
    description:
      "Clear the persistent panel cancel marker for a loop so run_ci and steward_next can proceed again. Accepts a loop id prefix; returns { id: <full loop id>, cleared: true } even when no marker existed. Errors with 'Local PR not found' when the id matches no loop.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" }, cwd: { type: "string" } },
    },
  },
  {
    name: "abort_ci",
    description:
      "Cancel in-flight implementor preflight or export-gate CI for a loop. Same abort as the loop panel Cancel: bumps the shared abort token under .git/agent-console/ci-abort and stops the in-process gate. For a human/steward CI skip, this is one half of the skip: also stop/interrupt the returned implementorTaskId — abort alone leaves the implementor Task looping. Returns { aborted, implementorTaskId, stewardAction, message }.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        cwd: { type: "string" },
        headSha: {
          type: "string",
          description: "Optional. Abort only this HEAD's in-process flight.",
        },
      },
    },
  },
  {
    name: "shepherd_status",
    description:
      "Check shepherd status for a local PR: aggregates review status (reviewed/approved, no pending findings), Learn #18 preflight clean, gh bind, and smart local CI (path-selected; confident scoped plans; unmappable → skip with reason — never uncertain → full suite). Persists the result as the human-export gate. Streams a CI progress card (check names + running/pass/fail) on stderr — cancel is abort_ci / loop panel Cancel (shared abort token; one suite per id+HEAD). Returns ready or blocked with reasons, ciPlan, ciChecks, and progressCard. Fail-closed: any unknown/missing piece returns blocked.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" }, cwd: { type: "string" } },
    },
  },
  {
    name: "bind_steward",
    description:
      "Persist this loop's steward Task ids under .git/agent-console/stewards.json ({ loopId, implementorTaskId, reviewerTaskId }). Pass null or empty string to clear a field. Used by /steward so changes_requested resumes the same implementor Task.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        cwd: { type: "string" },
        implementorTaskId: {
          type: "string",
          description: "Cursor Task id for the implementor subagent. Null/empty clears.",
        },
        reviewerTaskId: {
          type: "string",
          description: "Cursor Task id for the reviewer subagent. Null/empty clears.",
        },
      },
    },
  },
  {
    name: "steward_next",
    description:
      "Steward flywheel next action for one local PR. Persists optional Task ids, runs the full export gate after Reviewer clear, and returns spawn/resume/handoff. Streams a CI progress card while the gate runs. Cancel is abort_ci / loop panel Cancel (shared abort token — one suite per id+HEAD, not a second full run). Human-exportable / Push to origin only when the gate is ready (handoff_human). On blocked CI, action is resume_implementor with failingCheck — then evaluate_export_gate again. Do not auto-spawn a reviewer. This is the only orchestrator — do not arm listen. Omit id to list bindings.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Local PR id. Omit to list steward bindings." },
        cwd: { type: "string" },
        implementorTaskId: {
          type: "string",
          description: "Optional. Persist implementor Task id before deciding.",
        },
        reviewerTaskId: {
          type: "string",
          description: "Optional. Persist reviewer Task id before deciding.",
        },
        restart: {
          type: "boolean",
          description: "User asked to restart. Spawn a new implementor instead of resuming.",
        },
        implementorMissing: {
          type: "boolean",
          description: "Persisted implementor Task is gone. Spawn a new one.",
        },
        implementorFailed: {
          type: "boolean",
          description: "Persisted implementor Task failed. Spawn a new one.",
        },
        reviewerMissing: { type: "boolean" },
        reviewerFailed: { type: "boolean" },
        evaluateGate: {
          type: "boolean",
          description: "When reviewed, run the full export gate if pending. Default true.",
        },
      },
    },
  },
];

async function onRequest(msg: Json, callTool: McpToolHandler = handleTool): Promise<void> {
  const id = msg.id;
  const method = msg.method as string;
  const params = (msg.params as Json) ?? {};
  try {
    if (method === "initialize") {
      const requested =
        typeof params.protocolVersion === "string" ? params.protocolVersion : "2024-11-05";
      ok(id, {
        protocolVersion: requested,
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "prgenie", version: "0.1.1" },
      });
      return;
    }
    if (method === "notifications/initialized" || method === "initialized") {
      notify("notifications/tools/list_changed");
      return;
    }
    if (method === "notifications/cancelled") {
      abortInFlightRequest(params.requestId);
      return;
    }
    if (method === "tools/list") {
      ok(id, { tools });
      return;
    }
    if (method === "tools/call") {
      const name = String(params.name ?? "");
      const args = (params.arguments as Json) ?? {};
      const progressToken = extractProgressToken(params);
      const requestKey = mcpRequestKey(id);
      const abortController = new AbortController();
      if (requestKey !== null) mcpInFlight.set(requestKey, abortController);
      try {
        const result = isMcpHeavyTool(name)
          ? await withMcpProgress({ notify, toolName: name, progressToken }, (session) =>
              callTool(name, args, { mcpProgress: session, signal: abortController.signal }),
            )
          : await callTool(name, args, { signal: abortController.signal });
        ok(id, {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        });
      } finally {
        if (requestKey !== null) mcpInFlight.delete(requestKey);
      }
      return;
    }
    if (method === "ping") {
      ok(id, {});
      return;
    }
    if (id === undefined) return;
    fail(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    if (id === undefined) return;
    fail(id, -32000, err instanceof Error ? err.message : String(err));
  }
}

/**
 * Read MCP JSON-RPC from `input`.
 * `notifications/cancelled` aborts the matching in-flight controller here, in the
 * stdin reader, without waiting for the active `tools/call` to return .
 * A stdin `error` aborts every in-flight controller the same way.
 */
export function attachMcpInput(input: Readable, options?: { handleTool?: McpToolHandler }): void {
  const callTool = options?.handleTool ?? handleTool;
  let buffer = Buffer.alloc(0);
  let draining = false;

  input.on("error", (err: Error) => {
    abortAllInFlight();
    try {
      writeSync(2, `[prgenie] mcp stdin error: ${err.message}\n`);
    } catch {
      // ignore
    }
  });
  input.resume();
  input.on("data", (chunk: Buffer | string) => {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    buffer = Buffer.concat([buffer, bytes]);
    // A cancel that lands while tools/call is awaiting is appended here.
    // Nested drain() returns immediately (`draining` is already true), so abort
    // before that return — otherwise the handler's finally drops the controller.
    abortCancelsIn(takeMcpMessages(buffer).messages);
    void drain();
  });

  async function drain(): Promise<void> {
    if (draining) return;
    draining = true;
    try {
      while (true) {
        const taken = takeMcpMessages(buffer);
        buffer = Buffer.from(taken.rest);
        if (taken.messages.length === 0) break;
        for (let i = 0; i < taken.messages.length; i++) {
          const raw = taken.messages[i];
          const msg = raw as Json;
          if (!msg || typeof msg !== "object" || !msg.method) continue;
          if (msg.method === "notifications/cancelled") {
            abortInFlightRequest((msg.params as Json | undefined)?.requestId);
            continue;
          }
          const pending = onRequest(msg, callTool);
          // Same chunk: the cancel was already pulled out of `buffer`, so the
          // data listener cannot see it. Abort after onRequest has registered
          // the controller (sync, before its first await) and before we wait.
          abortCancelsIn(taken.messages.slice(i + 1));
          abortCancelsIn(takeMcpMessages(buffer).messages);
          await pending;
        }
      }
    } finally {
      draining = false;
    }
  }
}

export async function startMcp(): Promise<void> {
  try {
    writeSync(2, `${MCP_STDIO_READY}\n`);
  } catch {
    // stderr may be closed
  }
  attachMcpInput(process.stdin);
}
