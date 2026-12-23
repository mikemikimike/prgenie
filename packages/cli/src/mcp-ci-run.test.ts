import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { consoleDir, createLocalPr, getLocalPr, writeJsonFile } from "@prgenie/core";
import { handleTool, tools } from "./mcp.js";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "prgenie-mcp-run-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "repo");
  await mkdir(cwd);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, windowsHide: true });
  git("init", "-b", "main");
  git("config", "user.email", "test@prgenie.ai");
  git("config", "user.name", "PR Genie Test");
  await writeFile(
    join(cwd, "package.json"),
    JSON.stringify({ name: "fixture", scripts: { lint: "node lint.cjs" } }),
  );
  await writeFile(
    join(cwd, "lint.cjs"),
    `
    const fs = require('node:fs');
    fs.appendFileSync('starts', 'x');
    const timer = setInterval(() => { if (fs.existsSync('release')) clearInterval(timer); }, 25);
    setTimeout(() => process.exit(1), 45000).unref();
  `,
  );
  git("add", ".");
  git("commit", "-m", "initial");
  git("checkout", "-qb", "work");
  const pr = await createLocalPr(cwd, { base: "main", title: "Run", body: "CI" });
  const dir = pr.worktreePath ?? cwd;
  const bin = join(dir, "node_modules", ".bin");
  await mkdir(bin, { recursive: true });
  for (const name of ["eslint", "tsc", "tsx", "prettier"]) await writeFile(join(bin, name), "");
  const args = { cwd, id: pr.id, skipCache: true, failingChecks: ["lint"], waitMs: 10 };
  const run = async (extra = {}) => {
    const result = await handleTool("run_ci", { ...args, ...extra });
    assert.ok(result && typeof result === "object" && "status" in result && "runId" in result);
    assert.equal(typeof result.runId, "string");
    return result;
  };
  async function waitForStart(runId: unknown) {
    const deadline = Date.now() + 60_000;
    while (!existsSync(join(dir, "starts"))) {
      const current = await run({ runId });
      assert.equal(current.status, "running", JSON.stringify(current));
      assert.ok(Date.now() < deadline, "CI did not start lint");
      await delay(100);
    }
  }
  async function pollUntilDone(runId: unknown) {
    const deadline = Date.now() + 60_000;
    for (;;) {
      const current = await run({ runId });
      if (current.status === "completed") return current;
      assert.equal(current.status, "running");
      assert.ok(Date.now() < deadline, "CI did not finish");
      await delay(100);
    }
  }
  return { dir, args, run, pr, waitForStart, pollUntilDone };
}

test("concurrent run_ci returns before release, spawns once and polls the recorded run", async (t) => {
  const { dir, args, run, waitForStart, pollUntilDone } = await fixture(t);
  const starts = join(dir, "starts");
  const begin = Date.now();
  const both = Promise.all([run(), run({ id: args.id.slice(0, -2) })]);
  try {
    const [a, b] = await both;
    assert.equal(a.status, "running");
    assert.equal(b.status, "running");
    assert.equal(b.runId, a.runId);
    assert.ok(Date.now() - begin < 15000);
    await waitForStart(a.runId);
    assert.equal((await run({ runId: a.runId })).status, "running");
    const retry = await run({ failingChecks: ["typecheck"] });
    assert.equal(retry.runId, a.runId);
    assert.ok("failingChecks" in retry);
    assert.deepEqual(retry.failingChecks, ["lint"]);
    assert.ok(!("allPassed" in retry));
    await writeFile(join(dir, "release"), "");
    const done = await pollUntilDone(a.runId);
    assert.ok("allPassed" in done && done.allPassed);
    assert.equal((await getLocalPr(args.cwd, args.id)).readyCi?.runId, a.runId);
    await assert.rejects(run({ runId: "unknown" }), /unknown|expired/i);
    assert.equal(await readFile(starts, "utf8"), "x");
  } finally {
    await writeFile(join(dir, "release"), "");
  }
});

test("run_ci advertises polling before clients interpret allPassed", () => {
  const tool = tools.find((tool) => tool.name === "run_ci");
  assert.ok(tool);
  assert.match(tool.description, /running.*runId.*completed.*allPassed/);
});

for (const state of ["truncated", "expired"] as const) {
  test(`run_ci preserves ${state} records on poll and recovers once on concurrent retries`, async (t) => {
    const { dir, args, run, pr, waitForStart, pollUntilDone } = await fixture(t);
    const file = join(await consoleDir(args.cwd), `ci-run-${pr.id}-${pr.headSha}.json`);
    if (state === "truncated") {
      await writeFile(file, '{"runId":');
    } else {
      await writeJsonFile(file, {
        runId: "old",
        status: "running",
        headSha: pr.headSha,
        pid: process.pid,
        failingChecks: [],
      });
      assert.equal((await run({ runId: "old" })).status, "running");
      const past = new Date(Date.now() - 31 * 60_000);
      await utimes(file, past, past);
    }
    const before = await readFile(file, "utf8");
    await assert.rejects(
      run({ runId: "old" }),
      state === "truncated" ? /expired/ : /lost its owner/,
    );
    assert.equal(await readFile(file, "utf8"), before);
    assert.ok(!existsSync(join(dir, "starts")));
    try {
      const [a, b] = await Promise.all([run(), run()]);
      assert.notEqual(a.runId, "old");
      assert.equal(a.runId, b.runId);
      await waitForStart(a.runId);
      await writeFile(join(dir, "release"), "");
      const done = await pollUntilDone(a.runId);
      assert.equal(done.runId, a.runId);
      assert.equal(await readFile(join(dir, "starts"), "utf8"), "x");
      assert.equal((await getLocalPr(args.cwd, args.id)).readyCi?.runId, a.runId);
    } finally {
      await writeFile(join(dir, "release"), "");
    }
  });
}

test("abort_ci cancels a detached run and a retry gets a fresh ID", async (t) => {
  const { dir, args, run, pr, waitForStart, pollUntilDone } = await fixture(t);
  const file = join(await consoleDir(args.cwd), `ci-run-${pr.id}-${pr.headSha}.json`);
  await writeJsonFile(file, {
    runId: "dead",
    status: "running",
    headSha: pr.headSha,
    pid: 0,
    failingChecks: [],
  });
  await assert.rejects(run({ runId: "dead" }), /lost its owner/);
  const first = await run();
  assert.notEqual(first.runId, "dead");
  assert.equal(first.status, "running");
  await waitForStart(first.runId);
  await handleTool("abort_ci", { cwd: args.cwd, id: args.id });
  await assert.rejects(pollUntilDone(first.runId), /abort|cancel/i);
  assert.equal((await getLocalPr(args.cwd, args.id)).readyCi, null);
  await writeFile(join(dir, "release"), "");
  const second = await run();
  assert.notEqual(second.runId, first.runId);
  await assert.rejects(run({ runId: first.runId }), /expired/i);
  await pollUntilDone(second.runId);
  assert.equal((await getLocalPr(args.cwd, args.id)).readyCi?.runId, second.runId);
});
