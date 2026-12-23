import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  assertLoopNotCancelled,
  consoleDir,
  createProgressCardSink,
  parseJsonObject,
  pidAlive,
  readCiAbortSeq,
  runLoopCi,
  STALE_LOCK_MS,
  withFileLock,
  writeJsonFile,
  type CiRunnerResult,
  type LoopCiOptions,
  type LocalPr,
} from "@prgenie/core";
import { assertMcpCiPlanNotFullSuite } from "./mcp-progress.js";

type Run = { runId: string; headSha: string };
type Running = Run & { status: "running"; pid: number; failingChecks: string[] };
type Finished = Run &
  (
    | { status: "completed"; result: CiRunnerResult; progressCard: string }
    | { status: "failed"; error: string }
  );

async function readRun(file: string) {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  try {
    return parseJsonObject<Running | Finished>(raw, file);
  } catch {
    // A torn record is not a result. Only a new claim may replace it.
    return null;
  }
}

function response(run: Running | Finished) {
  const { status, headSha, runId } = run;
  if (run.status === "failed") throw new Error(`CI run ${runId} failed: ${run.error}`);
  if (run.status === "running") return { status, headSha, runId, failingChecks: run.failingChecks };
  if (run.result.selection) assertMcpCiPlanNotFullSuite(run.result.selection);
  return { ...run.result, status, headSha, runId, progressCard: run.progressCard };
}

/** Each loop/tip retains its latest result. Polling is strictly read-only. */
export async function runOrPollCi(
  cwd: string,
  pr: LocalPr,
  pollId: unknown,
  waitMs: unknown,
  options: LoopCiOptions,
) {
  const started = Date.now();
  const { headSha } = pr;
  const file = join(await consoleDir(cwd), `ci-run-${pr.id}-${headSha}.json`);
  const claim = await withFileLock(file, async () => {
    const previous = await readRun(file);
    // A reused PID must not outlive the CI lock. Polls never refresh the record.
    const alive =
      previous?.status === "running" &&
      pidAlive(previous.pid) &&
      Date.now() - (await stat(file)).mtimeMs <= STALE_LOCK_MS;
    if (pollId !== undefined) {
      if (!previous || previous.runId !== pollId)
        throw new Error("Unknown or expired CI run for this HEAD");
      if (previous.status === "running" && !alive)
        throw new Error(`CI run ${previous.runId} lost its owner`);
      return { owner: false, run: previous } as const;
    }
    if (previous && alive) return { owner: false, run: previous } as const;
    options.signal?.throwIfAborted();
    assertLoopNotCancelled(cwd, pr.id);
    const abortSeq = readCiAbortSeq(cwd, pr.id);
    const run: Running = {
      runId: randomUUID(),
      headSha,
      pid: process.pid,
      status: "running",
      failingChecks: options.failingChecks ?? [],
    };
    await writeJsonFile(file, run);
    return { owner: true, run, abortSeq } as const;
  });
  if (!claim.owner) return response(claim.run);

  const { runId } = claim.run;
  const { abortSeq } = claim;
  const save = (finished: Finished) =>
    withFileLock(file, async () => {
      if ((await readRun(file))?.runId === runId) await writeJsonFile(file, finished);
    });
  const card = createProgressCardSink((line) => process.stderr.write(`${line}\n`));
  async function execute() {
    let finished: Finished;
    try {
      const result = await runLoopCi(cwd, pr.id, {
        ...options,
        run: { headSha, runId, abortSeq },
        onProgress(event) {
          card.onProgress(event);
          options.onProgress?.(event);
        },
      });
      finished = { status: "completed", headSha, runId, result, progressCard: card.card() };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      finished = { status: "failed", headSha, runId, error: message };
      await save(finished);
      throw error;
    }
    await save(finished);
    return response(finished);
  }
  // Bound the request, not the owner's work. Promise.race also observes late rejections.
  const budget =
    typeof waitMs === "number" && Number.isFinite(waitMs)
      ? Math.min(15000, Math.max(0, waitMs))
      : 15000;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      execute(),
      new Promise<ReturnType<typeof response>>((resolve) => {
        timer = setTimeout(
          () => resolve(response(claim.run)),
          Math.max(0, budget - (Date.now() - started)),
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
