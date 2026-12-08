import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { REPO_ROOT } from "./helpers.mjs";

const { formatSummary, summarize } = await import(
  join(REPO_ROOT, "evals/lib/summary.mjs")
);

const run = (description, judgmentPass, formatPass, formatReason = "ok") => ({
  testCase: { description },
  gradingResult: {
    componentResults: [
      { assertion: { metric: "judgment" }, pass: judgmentPass, reason: "ok" },
      {
        assertion: { metric: "format" },
        pass: formatPass,
        reason: formatReason,
      },
    ],
  },
});

test("the summary counts each metric per case and in total, apart", () => {
  const summary = summarize([
    run("No committed skills", true, true),
    run("No committed skills", true, false, "names checks by ID: x-y"),
    run("Tied skill", true, true),
  ]);
  assert.deepEqual(summary.totals, {
    judgment: { passed: 3, runs: 3 },
    format: { passed: 2, runs: 3 },
  });
  const text = formatSummary(summary);
  assert.match(text, /No committed skills\s+2\/2\s+1\/2/);
  assert.match(text, /Total\s+3\/3\s+2\/3/);
  assert.match(text, /No committed skills · format: names checks by ID: x-y/);
});

test("a provider error with no assertions shows as an error, not a pass", () => {
  const summary = summarize([
    { testCase: { description: "Tied skill" }, error: "Anthropic API 401" },
  ]);
  assert.deepEqual(summary.totals.error, { passed: 0, runs: 1 });
  assert.match(formatSummary(summary), /Tied skill · error: Anthropic API 401/);
});
