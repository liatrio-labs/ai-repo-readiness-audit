import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applySkip,
  clearSkip,
  refreshSummaryCounts,
  MAX_LEN,
} from "../../ai-repo-readiness-audit/scripts/lib/audit-skips.mjs";

const sample = () => ({
  checks: [
    { id: "strict-types", status: "Fail", evidence: "e" },
    { id: "front-door-readme", status: "Pass", evidence: "e" },
  ],
  summary: { pass: 1, partial: 0, fail: 1, na: 0, skipped: 0 },
  config: { path: ".ai-readiness.jsonc", skips_applied: [] },
});

test("applySkip sets skip.reason and syncs skips_applied", () => {
  const f = sample();
  const r = applySkip(f, "strict-types", "  Org enforces this elsewhere.  ");
  assert.equal(r.ok, true);
  assert.equal(f.checks[0].skip.reason, "Org enforces this elsewhere.");
  assert.deepEqual(f.config.skips_applied, ["strict-types"]);
});

test("applySkip rejects empty reason and unknown id", () => {
  const f = sample();
  assert.equal(applySkip(f, "strict-types", "   ").ok, false);
  assert.equal(applySkip(f, "strict-types", "   ").status, 400);
  assert.equal(applySkip(f, "nope", "reason").status, 404);
  assert.equal(f.checks[0].skip, undefined);
});

test("applySkip clips long reasons", () => {
  const f = sample();
  const long = "x".repeat(MAX_LEN + 40);
  const r = applySkip(f, "strict-types", long);
  assert.equal(r.ok, true);
  assert.ok(r.reason.length <= MAX_LEN);
  assert.equal(f.checks[0].skip.reason, r.reason);
});

test("clearSkip removes skip and skips_applied entry", () => {
  const f = sample();
  applySkip(f, "strict-types", "n/a for us");
  const r = clearSkip(f, "strict-types");
  assert.equal(r.ok, true);
  assert.equal(f.checks[0].skip, undefined);
  assert.deepEqual(f.config.skips_applied, []);
});

test("applySkip accepts legacy findings[] instead of checks[]", () => {
  const f = {
    findings: [{ id: "strict-types", status: "Fail", evidence: "e" }],
    summary: { pass: 0, partial: 0, fail: 1, na: 0 },
  };
  const r = applySkip(f, "strict-types", "legacy shape");
  assert.equal(r.ok, true);
  assert.equal(f.findings[0].skip.reason, "legacy shape");
  assert.equal(f.summary.fail, 0);
  assert.equal(f.summary.skipped, 1);
});

test("clearSkip finds skipped not_evaluated rows", () => {
  const f = {
    checks: [{ id: "strict-types", status: "Fail", evidence: "e" }],
    not_evaluated: [
      {
        id: "docs-judge",
        status: "Not evaluated",
        note: "needs model",
        skip: { reason: "no docs judge yet" },
      },
    ],
    config: { skips_applied: ["docs-judge"] },
  };
  const r = clearSkip(f, "docs-judge");
  assert.equal(r.ok, true);
  assert.equal(f.not_evaluated[0].skip, undefined);
  assert.deepEqual(f.config.skips_applied, []);
});

test("clearSkip finds rows under legacy skipped[] alias", () => {
  const f = {
    checks: [],
    skipped: [
      {
        id: "docs-judge",
        note: "old schema",
        skip: { reason: "n/a" },
      },
    ],
  };
  assert.equal(clearSkip(f, "docs-judge").ok, true);
  assert.equal(f.skipped[0].skip, undefined);
});

test("refreshSummaryCounts updates summary and summary_without_skips", () => {
  const f = sample();
  f.summary_without_skips = { pass: 1, partial: 0, fail: 1, na: 0 };
  f.summary.narrative = "keep me";
  f.summary.evaluated = 2;
  applySkip(f, "strict-types", "n/a");
  assert.equal(f.summary.fail, 0);
  assert.equal(f.summary.skipped, 1);
  assert.equal(f.summary.pass, 1);
  assert.equal(f.summary.narrative, "keep me");
  assert.equal(f.summary.evaluated, 2);
  assert.equal(f.summary_without_skips.fail, 1);
  assert.equal(f.summary_without_skips.pass, 1);
});

test("refreshSummaryCounts alone is a no-op without checks", () => {
  const f = { summary: { pass: 1 } };
  refreshSummaryCounts(f);
  assert.equal(f.summary.pass, 1);
});
