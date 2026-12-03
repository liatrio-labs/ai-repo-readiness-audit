import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { REPO_ROOT } from "./helpers.mjs";
import {
  executionSummary,
  leaseArg,
  normalizeAudit,
  parseExecution,
  prBody,
  scoresChanged,
  staleReason,
  unexpectedChanges,
} from "../../.github/scripts/lib/readiness-refresh.mjs";

const SCRIPT = join(REPO_ROOT, ".github/scripts/readiness-refresh.mjs");

test("only the two reports may change", () => {
  assert.deepEqual(
    unexpectedChanges(
      " M docs/ai-native-audit.json\n?? docs/ai-native-audit.html\n",
    ),
    [],
  );
  assert.deepEqual(
    unexpectedChanges(
      " M docs/ai-native-audit.json\n M .github/workflows/x.yml\n",
    ),
    [" M .github/workflows/x.yml"],
  );
  assert.deepEqual(
    unexpectedChanges("?? docs/ai-native-audit.deterministic.json\n"),
    ["?? docs/ai-native-audit.deterministic.json"],
  );
});

test("a report no newer than main's is stale", () => {
  const older = { generated_at: "2026-01-01T00:00:00Z" };
  assert.equal(
    staleReason(older, { generated_at: "2026-01-02T00:00:00Z" }),
    null,
  );
  assert.match(staleReason(older, older), /did not write a new report/);
  assert.match(staleReason(older, {}), /did not write a new report/);
  assert.equal(staleReason({}, older), null);
});

test("scores and statuses decide whether a PR opens, not the narrative", () => {
  const audit = (narrative, status, generated_at) => ({
    generated_at,
    summary: { pass: 1, fail: 0, narrative },
    checks: [{ id: "a", status, evidence: narrative }],
  });
  assert.equal(
    scoresChanged(audit("x", "Pass", "1"), audit("y", "Pass", "2")),
    false,
  );
  assert.equal(
    scoresChanged(audit("x", "Pass", "1"), audit("x", "Fail", "1")),
    true,
  );
  assert.equal(scoresChanged({}, audit("x", "Pass", "1")), true);
  assert.deepEqual(normalizeAudit({}), { summary: {}, checks: [] });
});

test("Claude's execution file parses as an array or as lines", () => {
  const result = {
    type: "result",
    result: "boom",
    permission_denials: [
      { tool_name: "Bash", tool_input: { command: "rm -rf /" } },
    ],
  };
  for (const text of [
    JSON.stringify([result]),
    JSON.stringify(result) + "\nnot json\n",
  ]) {
    const { message, denied } = executionSummary(parseExecution(text));
    assert.equal(message, "boom");
    assert.deepEqual(denied, ['Bash: {"command":"rm -rf /"}']);
  }
  const fallback = [
    {
      type: "assistant",
      message: { content: [{ type: "text", text: "last words" }] },
    },
  ];
  assert.equal(executionSummary(fallback).message, "last words");
});

test("the PR body names whether --online ran", () => {
  const args = { before: "b\n", after: "a\n", runUrl: "https://x/run/1" };
  assert.match(prBody({ ...args, online: false }), /without `--online`/);
  assert.match(prBody({ ...args, online: true }), /with `--online`/);
  assert.match(
    prBody({ ...args, online: true }),
    /\[Workflow run\]\(https:\/\/x\/run\/1\)/,
  );
});

test("the lease names the fetched tip, or expects the branch to be absent", () => {
  assert.equal(leaseArg("b", "abc"), "--force-with-lease=b:abc");
  assert.equal(leaseArg("b", null), "--force-with-lease=b:");
});

test("the script rejects an unknown step", () => {
  const r = spawnSync("node", [SCRIPT, "nope"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: readiness-refresh\.mjs/);
});
