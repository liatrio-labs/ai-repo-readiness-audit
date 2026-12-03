import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lib } from "./helpers.mjs";

const { createRunContext, currentContext, runWithContext } =
  await lib("runtime/context");
const { ignoreTrackedPaths } = await lib("detectors/utils");

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-context-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the implicit context follows the working directory", (t) => {
  const start = process.cwd();
  const a = tempDir(t);
  const b = tempDir(t);
  t.after(() => process.chdir(start));
  process.chdir(a);
  const first = currentContext();
  first.trackedCache = ["from-a"];
  process.chdir(b);
  const second = currentContext();
  assert.notEqual(second, first);
  assert.equal(second.trackedCache, undefined);
  process.chdir(a);
  assert.equal(currentContext(), first);
  assert.deepEqual(currentContext().trackedCache, ["from-a"]);
});

test("ignoreTrackedPaths drops tracked-file snapshots on the active context", () => {
  const ctx = createRunContext();
  runWithContext(ctx, () => {
    ctx.trackedCache = ["a"];
    ctx.invTrackedSet = new Set(["a"]);
    ctx.invScan = { tracked: ["a"], code: [], clean: [] };
    ctx.ciTrackedSet = new Set(["a"]);
    ctx.agentsTrackedSet = new Set(["a"]);
    ignoreTrackedPaths([".ai-readiness.jsonc"]);
    assert.equal(ctx.trackedCache, undefined);
    assert.equal(ctx.invTrackedSet, undefined);
    assert.equal(ctx.invScan, undefined);
    assert.equal(ctx.ciTrackedSet, undefined);
    assert.equal(ctx.agentsTrackedSet, undefined);
    assert.ok(ctx.ignoredTracked.has(".ai-readiness.jsonc"));
  });
});
