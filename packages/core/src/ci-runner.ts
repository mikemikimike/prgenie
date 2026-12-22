import { exec } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import {
  computeCheckInputHash,
  loadCiCache,
  recordCheckPass,
  type CheckInputScopeOptions,
} from "./ci-cache.js";
import {
  collectExecOutput,
  collectShellOutput,
  failureExcerptContextFromError,
  formatCiCheckError,
  formatFailureExcerpt,
  writeCiFailureLog,
} from "./ci-failure.js";
import { CiShellError, execCiShell } from "./ci-kill.js";
import {
  changedPathsForCi,
  envFlag,
  formatCiSelectionReason,
  resolveCiCwd,
  shouldScopeFormatCheck,
  expandFailingChecks,
  type CiCheckSelection,
} from "./ci-select.js";
import { resolveCiSelection, looksLikeStaleFullSuitePlan } from "./ci-select-worktree.js";
import {
  hostScopeFailClosedReason,
  prettierPathsFromChanged,
  resolveCiCheckCommand,
} from "./ci-host-scope.js";
import { requestCiAbort, watchCiAbort } from "./ci-abort.js";
import {
  acquireHeavyTestSlot,
  HeavySlotMaxWaitError,
  HeavySlotUnavailableError,
  heavyTestConcurrency,
  isHeavyTestRun,
  type HeavySlotTiming,
} from "./ci-heavy-slot.js";
import { git } from "./git.js";
import { refreshLocalPrHead, recordLocalPrReadyCi } from "./prs.js";
import { readyCiFromRunnerResult } from "./ready-ci.js";
import {
  abortError,
  ciCheckCommand,
  isAbortError,
  onAbort,
  throwIfAborted,
  type ProgressCallback,
} from "./progress.js";
import {
  ensureWorktreeCiToolchain,
  formatToolchainSetupError,
  isCiEnvFailureOutput,
  type ToolchainEnsureResult,
} from "./worktree-deps.js";

const execAsync = promisify(exec);

/** Default per-check wall for format/lint/typecheck/build (20 minutes). */
export const CI_CHECK_TIMEOUT_MS = 1_200_000;

/** Package unit tests (`test:core`, …) on Windows full globs need more headroom (). */
export const CI_PACKAGE_TEST_TIMEOUT_MS = 2_400_000;

/** Resolve the exec timeout for one check; optional override applies to every check. */
export function resolveCiCheckTimeout(check: string, override?: number): number {
  if (override != null) return override;
  if (check === "test" || check.startsWith("test:")) return CI_PACKAGE_TEST_TIMEOUT_MS;
  return CI_CHECK_TIMEOUT_MS;
}

/**
 * Env for CI shell checks. Strip Node's test-runner context so nested
 * `tsx --test` / `node --test` (e.g. file-scoped test:core) report their own
 * exit codes instead of joining the parent harness .
 */
function ciShellEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

/**
 * Resolve prettier from the CI repo cwd, not the MCP/CLI bundle location.
 * Bundles mark prettier external; linked-plugin installs under ~/.cursor/plugins
 * have no node_modules, so bare `import("prettier")` fails MODULE_NOT_FOUND.
 */
export function resolvePrettierFromCwd(cwd: string): string {
  return createRequire(path.join(cwd, "package.json")).resolve("prettier");
}

function loadPrettierFromCwd(cwd: string): typeof import("prettier") {
  // require() (not import()) so CJS prettier exports land on the return value,
  // not under `.default` the way `import(fileURL)` of index.cjs does.
  return createRequire(path.join(cwd, "package.json"))("prettier") as typeof import("prettier");
}

/** Temp git fixtures and repos without a local prettier install. */
function isPrettierUnresolved(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as NodeJS.ErrnoException).code;
  return code === "MODULE_NOT_FOUND" || /Cannot find module ['"]prettier['"]/.test(err.message);
}

export interface CiCheckResult {
  name: string;
  passed: boolean;
  skipped?: boolean;
  error?: string;
  /** Short toast/CLI excerpt (first failing test or last N lines). */
  excerpt?: string;
  /** Relative or absolute path to the capped full log. */
  logPath?: string;
  elapsedMs?: number;
  /** Wall time waiting for a heavy-test slot before the check started (). */
  waitedMs?: number;
  reason?: string;
  /** Env/setup failure (missing bins) vs product lint/test fail (). */
  kind?: "product" | "env";
}

export interface CiRunnerResult {
  /** Set for loop runs, absent on standalone checks. */
  runId?: string;
  allPassed: boolean;
  checks: CiCheckResult[];
  selection?: CiCheckSelection;
  /** Absolute path CI actually ran in (loop worktree when present). */
  cwd: string;
  /**
   * True when CI could not run (or failed) because the worktree toolchain is missing.
   * Distinct from a product check fail — export gate soft-surfaces this by default .
   */
  envUnhealthy?: boolean;
  envMessage?: string;
  fixSteps?: string[];
  toolchain?: ToolchainEnsureResult;
}

export interface CiRunnerOptions {
  /** Override the default CI checks */
  checks?: string[];
  /** Override every check's timeout (ms). Default: 20m; `test` / `test:*` use 40m (). */
  timeout?: number;
  /** Skip cache and force all checks to run (for testing). Default false. */
  skipCache?: boolean;
  /** Live progress for CLI / sidebar (). */
  onProgress?: ProgressCallback;
  /** Cancel in-flight checks (kills the child process). */
  signal?: AbortSignal;
  /**
   * Stop remaining checks after the first failure .
   * Default true, or PRGENIE_CI_FAIL_FAST=0 to disable.
   */
  failFast?: boolean;
  /**
   * Run independent checks concurrently .
   * Default true, or PRGENIE_CI_PARALLEL=0 to disable.
   */
  parallel?: boolean;
  /** Smart-CI plan already computed by the caller. */
  selection?: CiCheckSelection;
  /** Changed paths used when the caller wants selection recorded. */
  changedPaths?: string[];
  /** Skip auto-junction of primary node_modules (tests). */
  skipToolchainEnsure?: boolean;
  /** Forwarded to ensureWorktreeCiToolchain. */
  toolchainPrimaryPath?: string | null;
  allowToolchainInstall?: boolean;
  /**
   * Optional package.json scripts map for host-repo scoping (unit fixtures).
   * When omitted, scripts are read from `cwd/package.json`.
   */
  packageScripts?: Record<string, string> | null;
  /** Resolved loop id for per-loop CI logs and slot records (/ ). */
  loopId?: string;
  /** Override PRGENIE_CI_HEAVY_CONCURRENCY (). */
  heavyConcurrency?: number;
  /** Test-only heavy slot timing knobs. */
  heavySlotTiming?: HeavySlotTiming;
}

/**
 * Get list of git-tracked files for format checking.
 * This ensures local CI matches remote CI (clean checkout).
 * Filters to only include files prettier can check.
 *
 * When `onlyPaths` is set , only those candidates are
 * considered — never the whole tracked tree. Uses argv-form `git` (no shell).
 *
 * Scoped resolution errors must not return [] (that greenwashed format:check).
 * Unscoped failures still return [] so non-git fixtures fall through to the package script.
 */
export async function getTrackedFiles(cwd: string, onlyPaths?: string[]): Promise<string[]> {
  if (onlyPaths && onlyPaths.length === 0) {
    return [];
  }

  const scopedCandidates = Boolean(onlyPaths && onlyPaths.length > 0);
  let files: string[];
  try {
    const args = scopedCandidates
      ? (["ls-files", "--exclude-standard", "--", ...onlyPaths!] as string[])
      : (["ls-files", "--exclude-standard"] as string[]);
    const { stdout } = await git(cwd, args);
    files = stdout.trim().split("\n").filter(Boolean);
  } catch (err) {
    if (scopedCandidates) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`git ls-files failed for scoped format paths: ${detail}`, { cause: err });
    }
    // Not a git repo (unit fixtures) or ls-files failed — caller falls back to package script.
    return [];
  }

  // Filter out files that prettier can't or shouldn't check
  const fs = await import("node:fs/promises");
  const pathMod = await import("node:path");
  const validFiles: string[] = [];

  // Files/patterns prettier can't parse or that are typically ignored
  const skipFiles = new Set([
    ".gitignore",
    ".prettierignore",
    ".eslintignore",
    ".dockerignore",
    "pnpm-lock.yaml",
    "package-lock.json",
    "yarn.lock",
  ]);

  // Common extensions prettier can format (to avoid passing files it can't parse)
  const prettierExts = new Set([
    ".js",
    ".jsx",
    ".ts",
    ".tsx",
    ".mjs",
    ".cjs",
    ".json",
    ".css",
    ".scss",
    ".less",
    ".html",
    ".md",
    ".yml",
    ".yaml",
    ".xml",
  ]);

  for (const file of files) {
    const basename = pathMod.basename(file);
    const ext = pathMod.extname(file).toLowerCase();

    // Skip files prettier explicitly can't parse
    if (skipFiles.has(basename)) {
      continue;
    }

    // Only include files with extensions prettier knows about
    if (!prettierExts.has(ext)) {
      continue;
    }

    try {
      const fullPath = pathMod.join(cwd, file);
      const stats = await fs.stat(fullPath);
      // Only include regular files (not symlinks, directories, etc)
      if (stats.isFile()) {
        validFiles.push(file.replace(/\\/g, "/"));
      }
    } catch {
      // Skip files we can't stat
    }
  }

  return validFiles;
}

/**
 * Resolve which tracked prettier files format:check will blob-check.
 * Scoped plans use changed prettier-able paths only; full suite uses every tracked file.
 */
export async function resolveFormatCheckFiles(
  cwd: string,
  options: {
    changedPaths?: string[];
    formatScoped: boolean;
  },
): Promise<{ files: string[]; formatScoped: boolean }> {
  if (options.formatScoped) {
    const candidates = prettierPathsFromChanged(options.changedPaths ?? []);
    const files = await getTrackedFiles(cwd, candidates);
    return { files, formatScoped: true };
  }
  const files = await getTrackedFiles(cwd);
  return { files, formatScoped: false };
}

/**
 * Check format for tracked files using git blob content (LF-normalized).
 * : This ensures Windows autocrlf repos pass when blob content is properly formatted,
 * even when working tree files have CRLF line endings.
 *
 * Uses the Prettier API (not per-file `pnpm exec`) so Windows CI does not pay
 * ~100× process startup costs.
 */
async function checkFormatFromBlobs(
  cwd: string,
  files: string[],
  signal?: AbortSignal,
): Promise<void> {
  const prettier = loadPrettierFromCwd(cwd);
  const failures: string[] = [];

  for (const file of files) {
    throwIfAborted(signal);
    try {
      const filepath = path.join(cwd, file);
      const info = await prettier.getFileInfo(filepath, {
        ignorePath: path.join(cwd, ".prettierignore"),
      });
      if (info.ignored || info.inferredParser == null) continue;

      const shown = await execAsync(`git show ":${file.replace(/"/g, '\\"')}"`, {
        cwd,
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
        signal,
      });
      const source = typeof shown.stdout === "string" ? shown.stdout : String(shown.stdout);
      const config = await prettier.resolveConfig(filepath);
      const ok = await prettier.check(source, {
        ...(config ?? {}),
        filepath,
      });
      if (!ok) failures.push(file);
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw abortError();
      const detail = err instanceof Error ? err.message : String(err);
      failures.push(`${file} (${detail})`);
    }
  }

  if (failures.length > 0) {
    throw new Error(
      `Prettier format check failed for ${failures.length} file(s): ${failures.slice(0, 5).join(", ")}${failures.length > 5 ? "..." : ""}`,
    );
  }
}

function skippedResult(check: string, reason?: string): CiCheckResult {
  return { name: check, passed: true, skipped: true, reason };
}

function shellProgressMessage(err: CiShellError, excerpt: string): string {
  if (!err.notes.length) return excerpt;
  return `${excerpt}\n${err.notes.join("\n")}`;
}

async function runOneCheck(
  cwd: string,
  check: string,
  options: {
    timeout: number;
    skipCache: boolean;
    onProgress?: ProgressCallback;
    signal?: AbortSignal;
    reason?: string;
    changedPaths?: string[];
    packageScripts?: Record<string, string> | null;
    selection?: CiCheckSelection;
    loopId?: string;
    heavyConcurrency?: number;
    heavySlotTiming?: HeavySlotTiming;
  },
): Promise<CiCheckResult> {
  const {
    timeout,
    skipCache,
    onProgress,
    signal,
    changedPaths,
    packageScripts,
    selection,
    loopId,
    heavyConcurrency,
    heavySlotTiming,
  } = options;
  const formatScoped = check === "format:check" && shouldScopeFormatCheck(selection);
  const scopedTestFiles = check.startsWith("test:") ? selection?.testFiles?.[check] : undefined;
  const resolved = resolveCiCheckCommand({
    check,
    cwd,
    changedPaths,
    scripts: packageScripts,
    failClosedReason: hostScopeFailClosedReason(changedPaths) ?? undefined,
    formatScoped,
    selection,
    testFiles: scopedTestFiles,
  });
  // Progress and the shell both use the resolved command, including a
  // path-scoped host rewrite. packageScripts is resolver input only.
  const progressCommand = resolved.command;
  const shellCommand =
    check === "format:check" && formatScoped ? ciCheckCommand(check) : resolved.command;
  const reason = [options.reason, resolved.reason].filter(Boolean).join("; ");
  const cacheScope: CheckInputScopeOptions = {
    changedPaths,
    formatScoped,
    selection,
    testFiles: scopedTestFiles,
  };

  // Hash inputs before the check; after a pass, re-hash and record only if unchanged
  // (mid-run dirty edits must not create a false-green cache entry).
  const beforeHash = await computeCheckInputHash(cwd, check, cacheScope);

  if (!skipCache && beforeHash) {
    const cache = await loadCiCache(cwd);
    const cached = cache.checks[check];
    if (cached?.inputHash === beforeHash) {
      throwIfAborted(signal);
      onProgress?.({ phase: "ci", check, state: "cached", command: progressCommand, elapsedMs: 0 });
      return { name: check, passed: true, elapsedMs: 0, reason: reason || options.reason };
    }
  }

  throwIfAborted(signal);
  const fileCountNote =
    scopedTestFiles && scopedTestFiles.length > 0
      ? `${scopedTestFiles.length} file(s), not package glob`
      : undefined;

  let slotRelease: (() => void) | undefined;
  let waitedMs = 0;
  let slotUnavailableNote: string | undefined;
  let shellEnvExtra: NodeJS.ProcessEnv | undefined;
  const needsHeavySlot = isHeavyTestRun(check, selection);

  if (needsHeavySlot) {
    try {
      const slot = await acquireHeavyTestSlot({
        cwd,
        loopId: loopId ?? null,
        check,
        concurrency: heavyConcurrency ?? heavyTestConcurrency(),
        signal,
        timing: heavySlotTiming,
        onWaiting: (message) => {
          onProgress?.({
            phase: "ci",
            check,
            state: "waiting",
            command: progressCommand,
            message,
          });
        },
      });
      waitedMs = slot.waitedMs;
      slotRelease = slot.release;
      shellEnvExtra = { PRGENIE_CI_HEAVY_SLOT_HELD: slot.slotDir };
    } catch (err) {
      if (err instanceof HeavySlotMaxWaitError) {
        const msg = err.message;
        onProgress?.({
          phase: "ci",
          check,
          state: "fail",
          command: progressCommand,
          message: msg,
        });
        return {
          name: check,
          passed: false,
          error: msg,
          excerpt: msg,
          waitedMs: err.waitedMs,
          reason: [reason || options.reason, msg].filter(Boolean).join("; "),
        };
      }
      if (isAbortError(err) || signal?.aborted) {
        onProgress?.({
          phase: "ci",
          check,
          state: "skip",
          command: progressCommand,
          message: `${check} cancelled while waiting for a heavy-test slot`,
        });
        throw abortError();
      }
      if (err instanceof HeavySlotUnavailableError) {
        slotUnavailableNote = `heavy-test slot unavailable: ${err.message}`;
      } else {
        throw err;
      }
    }
  }

  onProgress?.({
    phase: "ci",
    check,
    state: "start",
    command: progressCommand,
    message: fileCountNote,
  });
  const started = Date.now();
  let activeShellCommand = shellCommand;

  try {
    if (check === "format:check") {
      const { files: tracked, formatScoped: scoped } = await resolveFormatCheckFiles(cwd, {
        changedPaths,
        formatScoped,
      });
      // Scoped with zero prettier-able tracked paths → pass (nothing to check).
      // Unscoped empty list → fall through to package script (non-git fixtures).
      if (scoped || tracked.length > 0) {
        let checkedBlobs = false;
        try {
          if (tracked.length > 0) {
            await checkFormatFromBlobs(cwd, tracked, signal);
          }
          checkedBlobs = true;
        } catch (err) {
          if (isAbortError(err) || signal?.aborted) throw abortError();
          // Real format failures still fail. Missing prettier (unit fixtures) uses the package script.
          if (!isPrettierUnresolved(err)) throw err;
        }
        if (checkedBlobs) {
          const elapsedMs = Date.now() - started;
          onProgress?.({ phase: "ci", check, state: "pass", command: progressCommand, elapsedMs });
          try {
            await recordCheckPass(cwd, check, cacheScope, beforeHash);
          } catch {
            // Check passed; cache write failed — ignore and continue without cache
          }
          const scopeNote = scoped
            ? `scoped ${tracked.length} changed file(s)`
            : `full tree ${tracked.length} file(s)`;
          const passReason = [
            reason || options.reason,
            scopeNote,
            slotUnavailableNote,
            waitedMs > 0 ? `waited ${Math.round(waitedMs / 1000)}s for heavy-test slot` : undefined,
          ]
            .filter(Boolean)
            .join("; ");
          return {
            name: check,
            passed: true,
            elapsedMs,
            waitedMs: waitedMs > 0 ? waitedMs : undefined,
            reason: passReason,
          };
        }
      }
      // No tracked prettier files, not a git repo, or prettier is not installed in cwd.
    }

    // : file-scoped package tests run one file at a time so progress moves.
    if (scopedTestFiles && scopedTestFiles.length > 0) {
      const total = scopedTestFiles.length;
      for (let i = 0; i < total; i++) {
        const file = scopedTestFiles[i]!;
        activeShellCommand = ciCheckCommand(check, [file]);
        throwIfAborted(signal);
        onProgress?.({
          phase: "ci",
          check,
          state: "start",
          command: `${activeShellCommand} (${i + 1}/${total})`,
          message: `${i + 1}/${total} files`,
        });
        await execCiShell({
          command: activeShellCommand,
          cwd,
          timeout,
          signal,
          maxBuffer: 2 * 1024 * 1024,
          env: ciShellEnv(shellEnvExtra),
        });
      }
    } else {
      await execCiShell({
        command: shellCommand,
        cwd,
        timeout,
        signal,
        maxBuffer: 2 * 1024 * 1024,
        env: ciShellEnv(shellEnvExtra),
      });
    }
    const elapsedMs = Date.now() - started;
    onProgress?.({ phase: "ci", check, state: "pass", command: progressCommand, elapsedMs });
    try {
      await recordCheckPass(cwd, check, cacheScope, beforeHash);
    } catch {
      // Check passed; cache write failed — ignore and continue without cache
    }
    const passReason = [
      reason || options.reason,
      slotUnavailableNote,
      waitedMs > 0 ? `waited ${Math.round(waitedMs / 1000)}s for heavy-test slot` : undefined,
    ]
      .filter(Boolean)
      .join("; ");
    return {
      name: check,
      passed: true,
      elapsedMs,
      waitedMs: waitedMs > 0 ? waitedMs : undefined,
      reason: passReason,
    };
  } catch (err) {
    if (err instanceof CiShellError && err.kind === "cancelled") {
      const output = collectShellOutput(err);
      const excerpt = formatFailureExcerpt(check, output, { kind: "cancelled" });
      const progressMessage = shellProgressMessage(err, excerpt);
      const elapsedMs = Date.now() - started;
      if (err.notes.length > 0) {
        await writeCiFailureLog(
          cwd,
          check,
          activeShellCommand,
          output,
          progressMessage,
          "cancelled",
          loopId,
        );
      }
      onProgress?.({
        phase: "ci",
        check,
        state: "skip",
        command: progressCommand,
        elapsedMs,
        message: progressMessage,
      });
      throw abortError();
    }
    if (isAbortError(err) || signal?.aborted) throw abortError();
    const output = err instanceof CiShellError ? collectShellOutput(err) : collectExecOutput(err);
    const excerptContext = failureExcerptContextFromError(err, timeout);
    const excerpt = formatFailureExcerpt(check, output, excerptContext);
    const progressMessage =
      err instanceof CiShellError ? shellProgressMessage(err, excerpt) : excerpt;
    const logOutcome: "failed" | "timed out" =
      excerptContext?.kind === "timeout" ? "timed out" : "failed";
    const logPath = await writeCiFailureLog(
      cwd,
      check,
      activeShellCommand,
      output,
      progressMessage,
      logOutcome,
      loopId,
    );
    const elapsedMs = Date.now() - started;
    const error = formatCiCheckError({
      command: activeShellCommand,
      excerpt: progressMessage,
      logPath,
    });
    const envFail = isCiEnvFailureOutput(output.firstLine);
    onProgress?.({
      phase: "ci",
      check,
      state: "fail",
      command: progressCommand,
      elapsedMs,
      message: progressMessage,
      logPath: logPath ?? undefined,
    });
    const failReason = [
      reason || options.reason,
      slotUnavailableNote,
      waitedMs > 0 ? `waited ${Math.round(waitedMs / 1000)}s for heavy-test slot` : undefined,
    ]
      .filter(Boolean)
      .join("; ");
    return {
      name: check,
      passed: false,
      error,
      excerpt,
      logPath: logPath ?? undefined,
      elapsedMs,
      waitedMs: waitedMs > 0 ? waitedMs : undefined,
      reason: failReason,
      kind: envFail ? "env" : "product",
    };
  } finally {
    slotRelease?.();
  }
}

/**
 * Run local CI checks. Discovers checks from package.json/CI workflow.
 * For prgenie: format:check, lint, typecheck, test, build
 *
 * : Implements cache/incremental CI - skips checks when inputs unchanged.
 * : format:check runs over git-tracked files only (matching remote CI clean checkout).
 * : format:check checks git blob (LF-normalized) content, not CRLF working tree.
 * : fail-fast (default), parallel independent checks, smart selection via caller.
 * : junction/link primary node_modules into worktree before running checks.
 * : confident package-/docs-scoped plans format only changed prettier paths (blobs).
 * : empty selection checks = intentional skip (never inflate to full suite).
 */
export async function runCiChecks(
  cwd: string,
  options: CiRunnerOptions = {},
): Promise<CiRunnerResult> {
  const checks = options.checks ?? ["format:check", "lint", "typecheck", "test", "build"];
  const timeoutOverride = options.timeout;
  const skipCache = options.skipCache ?? false;
  const onProgress = options.onProgress;
  const signal = options.signal;
  const failFast = options.failFast ?? envFlag("PRGENIE_CI_FAIL_FAST", true);
  const selection = options.selection;
  // Package-scoped suites run sequentially so fail-fast stops after the first package fail.
  const parallel =
    selection?.packageScoped === true
      ? false
      : (options.parallel ?? envFlag("PRGENIE_CI_PARALLEL", true));
  const reasonFor = (name: string): string | undefined => {
    const mapped = selection?.mapping.find((m) => m.check === name)?.reason;
    if (mapped) return mapped;
    const joined = formatCiSelectionReason(selection?.reason);
    return joined || undefined;
  };

  let toolchain: ToolchainEnsureResult | undefined;
  if (!options.skipToolchainEnsure) {
    toolchain = await ensureWorktreeCiToolchain(cwd, {
      primaryPath: options.toolchainPrimaryPath,
      allowInstall: options.allowToolchainInstall,
    });
    if (!toolchain.ok) {
      const error = formatToolchainSetupError(toolchain);
      onProgress?.({
        phase: "ci",
        check: "toolchain",
        state: "fail",
        message: toolchain.message,
        cwd,
      });
      return {
        allPassed: false,
        envUnhealthy: true,
        envMessage: toolchain.message,
        fixSteps: toolchain.fixSteps,
        toolchain,
        checks: [
          {
            name: "toolchain",
            passed: false,
            error,
            excerpt: toolchain.message,
            reason: "worktree CI toolchain setup",
            kind: "env",
          },
        ],
        selection,
        cwd,
      };
    }
  }

  if (selection) {
    onProgress?.({
      phase: "ci",
      state: "start",
      selectedChecks: selection.checks,
      selectionReason: formatCiSelectionReason(selection.reason),
      cwd,
    });
  } else {
    onProgress?.({
      phase: "ci",
      state: "start",
      selectedChecks: checks,
      selectionReason: options.changedPaths ? "caller-provided check list" : "configured suite",
      cwd,
    });
  }

  // : intentional empty plan (selectCiChecks skip) — never inflate to full suite.
  // Only `skipped: true` may pass with zero checks. An empty list without that flag is a
  // bug / lost selection — fail closed so the export gate cannot lie that CI ran green.
  if (checks.length === 0) {
    const skipReason =
      formatCiSelectionReason(selection?.reason) || "skip local CI — empty check plan";
    if (selection?.skipped === true) {
      onProgress?.({
        phase: "ci",
        state: "skip",
        selectedChecks: [],
        selectionReason: skipReason,
        message: skipReason,
        cwd,
      });
      return {
        allPassed: true,
        checks: [],
        selection,
        cwd,
        toolchain,
      };
    }
    onProgress?.({
      phase: "ci",
      state: "fail",
      selectedChecks: [],
      selectionReason: skipReason,
      message: "empty check plan without skipped:true — refusing silent pass",
      cwd,
    });
    return {
      allPassed: false,
      checks: [
        {
          name: "selection",
          passed: false,
          error:
            "Empty CI check plan without selection.skipped=true — refusing to treat as green. " +
            (skipReason ? `Reason: ${skipReason}` : ""),
          excerpt: skipReason,
          reason: skipReason,
          kind: "product",
        },
      ],
      selection,
      cwd,
      toolchain,
    };
  }

  const results: CiCheckResult[] = [];
  const changedPaths = options.changedPaths ?? selection?.changedPaths;
  const packageScripts = options.packageScripts;

  if (parallel && checks.length > 1) {
    const child = new AbortController();
    const detach = onAbort(signal, () => child.abort());
    try {
      const pending = checks.map((check) =>
        runOneCheck(cwd, check, {
          timeout: resolveCiCheckTimeout(check, timeoutOverride),
          skipCache,
          onProgress,
          signal: child.signal,
          reason: reasonFor(check),
          changedPaths,
          packageScripts,
          selection,
          loopId: options.loopId,
          heavyConcurrency: options.heavyConcurrency,
          heavySlotTiming: options.heavySlotTiming,
        }).then((result) => {
          if (!result.passed && failFast) child.abort();
          return result;
        }),
      );
      const settled = await Promise.allSettled(pending);
      // Caller abort and fail-fast share the child controller. A caller abort
      // must reject; only a failed check should be recorded as a skip.
      if (signal?.aborted) throw abortError();
      for (let i = 0; i < settled.length; i++) {
        const item = settled[i];
        const check = checks[i];
        if (signal?.aborted) throw abortError();
        if (item.status === "fulfilled") {
          results.push(item.value);
        } else if (isAbortError(item.reason) || child.signal.aborted) {
          onProgress?.({ phase: "ci", check, state: "skip" });
          results.push(skippedResult(check, "fail-fast — not started or cancelled"));
        } else {
          throw item.reason;
        }
      }
    } finally {
      detach();
    }
  } else {
    for (const check of checks) {
      throwIfAborted(signal);
      if (failFast && results.some((r) => !r.passed && !r.skipped)) {
        onProgress?.({ phase: "ci", check, state: "skip" });
        results.push(skippedResult(check, "fail-fast — earlier check failed"));
        continue;
      }
      try {
        results.push(
          await runOneCheck(cwd, check, {
            timeout: resolveCiCheckTimeout(check, timeoutOverride),
            skipCache,
            onProgress,
            signal,
            reason: reasonFor(check),
            changedPaths,
            packageScripts,
            selection,
            loopId: options.loopId,
            heavyConcurrency: options.heavyConcurrency,
            heavySlotTiming: options.heavySlotTiming,
          }),
        );
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) throw abortError();
        throw err;
      }
    }
  }

  const envUnhealthy = results.some((r) => !r.passed && !r.skipped && r.kind === "env");
  const envFailed = results.find((r) => !r.passed && !r.skipped && r.kind === "env");
  return {
    allPassed: results.every((r) => r.passed),
    checks: results,
    selection,
    cwd,
    envUnhealthy: envUnhealthy || undefined,
    envMessage: envFailed?.excerpt ?? envFailed?.error,
    toolchain,
  };
}

export interface LoopCiOptions extends CiRunnerOptions {
  /** An MCP owner may have already published its polling ID. */
  run?: { runId: string; headSha: string; abortSeq: number };
  /** Extra checks that must run (CI-resume failing names). */
  failingChecks?: string[];
}

/**
 * Implementor preflight / CI-resume: smart-select from the loop diff, run in the worktree.
 */
export async function runLoopCi(
  cwd: string,
  id: string,
  options: LoopCiOptions = {},
): Promise<CiRunnerResult> {
  const controller = new AbortController();
  const detach = onAbort(options.signal, () => {
    controller.abort();
    try {
      requestCiAbort(cwd, id);
    } catch {
      // ignore
    }
  });
  // Arm abort watch before path discovery — Cancel during startup must still land.
  const stopWatch = watchCiAbort(cwd, id, controller, options.run?.abortSeq);
  try {
    throwIfAborted(controller.signal);
    const pr = await refreshLocalPrHead(cwd, id);
    if (options.run && options.run.headSha !== pr.headSha)
      throw new Error("HEAD changed before CI started");
    const runId = options.run?.runId ?? randomUUID();
    throwIfAborted(controller.signal);
    const ciCwd = resolveCiCwd(cwd, pr.worktreePath);
    const paths = options.changedPaths ?? (await changedPathsForCi(ciCwd, id));
    throwIfAborted(controller.signal);
    // : when the loop edits ci-select/ci-runner (or installed plan diverges),
    // evaluate selection from the worktree source — never a stale installed plugin.
    const selection =
      options.selection ??
      (
        await resolveCiSelection({
          changedPaths: paths,
          worktreePath: pr.worktreePath ?? ciCwd,
          primaryPath: cwd,
          baseRef: pr.baseRef,
        })
      ).selection;
    if (!options.selection && looksLikeStaleFullSuitePlan(selection)) {
      throw new Error(
        `Refusing stale full-suite CI plan: checks=${JSON.stringify(selection.checks)} ` +
          `reason=${JSON.stringify(selection.reason)}. run_ci must use worktree selectCiChecks — never root pnpm test.`,
      );
    }
    const requestedFailing = (options.failingChecks ?? []).map((n) => n.trim()).filter(Boolean);
    const extra = expandFailingChecks(requestedFailing, selection);
    let checks = options.checks ?? [...new Set([...selection.checks, ...extra])];
    let runSelection = selection;
    // CI-resume on a skip plan: keep/restore named checks and clear skipped so
    // runCiChecks cannot silent-pass an empty intentional skip.
    if (requestedFailing.length > 0 && selection.skipped === true) {
      if (checks.length === 0) {
        checks = [...new Set(requestedFailing)];
      }
      if (checks.length > 0) {
        const priorReason = Array.isArray(selection.reason)
          ? selection.reason
          : selection.reason
            ? [selection.reason]
            : [];
        runSelection = {
          ...selection,
          skipped: false,
          checks,
          reason: [
            ...priorReason,
            "CI-resume failingChecks override skip — must re-run named checks",
          ],
          mapping: checks.map((check) => ({
            check,
            reason: "CI-resume failingChecks",
          })),
        };
      }
    }
    throwIfAborted(controller.signal);
    const result = await runCiChecks(ciCwd, {
      ...options,
      checks,
      selection: runSelection,
      changedPaths: paths,
      signal: controller.signal,
      loopId: pr.id,
    });
    throwIfAborted(controller.signal);
    result.runId = runId;
    const record = readyCiFromRunnerResult(pr.headSha, result);
    const tip = await recordLocalPrReadyCi(cwd, id, record, controller.signal);
    if (tip.headSha !== pr.headSha) throw new Error("HEAD changed during CI; rerun on the new tip");
    return result;
  } finally {
    stopWatch();
    detach();
  }
}
