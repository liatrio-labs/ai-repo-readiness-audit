import { test } from "node:test";
import assert from "node:assert/strict";
import { lib, makeRepo, gatherInProcess } from "./helpers.mjs";

const { answerDiscrepancies } = await lib("answer-checks");
const { appliedConfig } = await lib("config");
const { buildDeterministicReport } = await lib("deterministic");
const { buildVerdicts } = await lib("verdicts");

function facts({ answers = {}, sources, ...patch } = {}) {
  return {
    answers,
    answer_sources:
      sources ??
      Object.fromEntries(Object.keys(answers).map((k) => [k, "config"])),
    inventory: {
      harness_files: { files: [], suggested_harnesses: [] },
      projects: {
        suggested_monorepo: false,
        suggested_monorepo_reason: "no project roots below the repo root",
        all_dirs: ["."],
      },
    },
    code_review: {
      ai_review_inferred: {
        configured: false,
        model_separation: null,
        model_evidence: null,
        needs_user_confirmation: true,
      },
    },
    specs: {
      detected: false,
      root: null,
      subdir_count: 0,
      tool: null,
      searched: ["docs/specs", "specs", ".kiro/specs", "openspec"],
    },
    momentum: { error_tracking: { apps: [], integrations: [] } },
    ...patch,
  };
}

const keys = (f) => answerDiscrepancies(f).map((d) => d.key);

function flagged(answers, patch, key) {
  const [d, ...rest] = answerDiscrepancies(facts({ answers, ...patch }));
  assert.equal(rest.length, 0);
  assert.equal(d.key, key);
  assert.deepEqual(d.answer, answers[key]);
  assert.equal(d.source, "config");
  assert.ok(d.found.length && d.note.length);
  const sources = Object.fromEntries(
    Object.keys(answers).map((k) => [k, null]),
  );
  assert.deepEqual(
    keys(facts({ answers, sources, ...patch })),
    [],
    "no flag when the source is null",
  );
  return d;
}

const cursorFiles = {
  inventory: {
    ...facts().inventory,
    harness_files: {
      files: [
        {
          harness: "claude-code",
          pattern: "CLAUDE.md",
          paths: ["CLAUDE.md"],
          count: 1,
        },
        {
          harness: "cursor",
          pattern: ".cursor/rules/",
          paths: [".cursor/rules/a.mdc"],
          count: 1,
        },
      ],
      suggested_harnesses: ["claude-code", "cursor"],
    },
  },
};

test("harnesses: a harness with files in the repo but missing from the answer is flagged", () => {
  const d = flagged({ harnesses: ["claude-code"] }, cursorFiles, "harnesses");
  assert.match(d.found, /cursor \(\.cursor\/rules\/a\.mdc\)/);
  assert.doesNotMatch(d.found, /claude-code/);
});

test("harnesses: every suggested harness named is clean, whatever the spelling", () => {
  assert.deepEqual(
    keys(
      facts({
        answers: { harnesses: ["claude-code", "cursor"] },
        ...cursorFiles,
      }),
    ),
    [],
  );
  assert.deepEqual(
    keys(
      facts({
        answers: { harnesses: ["Claude", "cursor", "codex"] },
        ...cursorFiles,
      }),
    ),
    [],
  );
});

test("a flag answer is reported with source flag", () => {
  const [d] = answerDiscrepancies(
    facts({
      answers: { harnesses: ["cursor"] },
      sources: { harnesses: "flag" },
      ...cursorFiles,
    }),
  );
  assert.equal(d.source, "flag");
});

const projects = (suggested, reason, dirs) => ({
  inventory: {
    ...facts().inventory,
    projects: {
      suggested_monorepo: suggested,
      suggested_monorepo_reason: reason,
      all_dirs: [".", ...dirs],
    },
  },
});
const mono = projects(
  true,
  "pnpm-workspace.yaml (pnpm) declares 3 member projects",
  ["packages/a", "packages/b", "packages/c"],
);
const single = projects(false, "no project roots below the repo root", []);

test('monorepo: "no" while the scan suggests a monorepo is flagged', () => {
  const d = flagged({ monorepo: "no" }, mono, "monorepo");
  assert.match(d.found, /suggested_monorepo: true \(pnpm-workspace\.yaml/);
});

test("monorepo: globs matching no project root while the scan suggests none are flagged", () => {
  const d = flagged({ monorepo: ["packages/*"] }, single, "monorepo");
  assert.match(d.found, /no project root .* matches packages\/\*/);
});

test("monorepo: answers that agree with the scan are clean", () => {
  assert.deepEqual(keys(facts({ answers: { monorepo: "no" }, ...single })), []);
  assert.deepEqual(
    keys(facts({ answers: { monorepo: ["packages/*"] }, ...mono })),
    [],
  );
  const build = projects(
    false,
    "settings.gradle is a gradle multi-module build (2 modules), usually one product",
    ["svc/a", "svc/b"],
  );
  assert.deepEqual(
    keys(facts({ answers: { monorepo: ["svc/*"] }, ...build })),
    [],
  );
});

const review = (separation, evidence) => ({
  code_review: {
    ai_review_inferred: {
      configured: true,
      model_separation: separation,
      model_evidence: evidence,
      needs_user_confirmation: false,
    },
  },
});
const coderabbit = review("different", "coderabbit (.coderabbit.yaml)");
const claudeAction = review(
  "same",
  "claude-code (.github/workflows/claude-review.yml)",
);

test('ai_review: "no" while an AI review config is found is flagged', () => {
  const d = flagged({ ai_review: "no" }, coderabbit, "ai_review");
  assert.match(d.found, /configured: true \(coderabbit/);
});

test('ai_review: "yes" with no config (bot-only review) and "no" with none are clean', () => {
  assert.deepEqual(keys(facts({ answers: { ai_review: "yes" } })), []);
  assert.deepEqual(keys(facts({ answers: { ai_review: "no" } })), []);
  assert.deepEqual(
    keys(facts({ answers: { ai_review: "partially" }, ...coderabbit })),
    [],
  );
});

test("ai_review_model: same-agent against a different-model config is flagged", () => {
  const d = flagged(
    { ai_review: "yes", ai_review_model: "same-agent" },
    coderabbit,
    "ai_review_model",
  );
  assert.match(d.found, /model_separation: "different"/);
});

test("ai_review_model: different-model against a claude-code review is flagged", () => {
  flagged(
    { ai_review: "yes", ai_review_model: "different-model" },
    claudeAction,
    "ai_review_model",
  );
});

test("ai_review_model: agreeing, fresh-context, unsure and non-Claude harness answers are clean", () => {
  const clean = (answers, patch) =>
    assert.deepEqual(
      keys(facts({ answers, ...patch })),
      [],
      JSON.stringify(answers),
    );
  clean({ ai_review: "yes", ai_review_model: "different-model" }, coderabbit);
  clean({ ai_review: "yes", ai_review_model: "same-agent" }, claudeAction);
  clean({ ai_review: "yes", ai_review_model: "fresh-context" }, claudeAction);
  clean({ ai_review: "yes", ai_review_model: "unsure" }, coderabbit);
  clean(
    { ai_review: "yes", ai_review_model: "different-model" },
    review("unknown", "unknown (.github/workflows/review.yml)"),
  );
  clean(
    {
      harnesses: ["cursor"],
      ai_review: "yes",
      ai_review_model: "different-model",
    },
    claudeAction,
  );
});

test("planning_workflow: committed spec files never contradict the answer", () => {
  const specs = {
    specs: {
      detected: true,
      root: "docs/specs",
      subdir_count: 2,
      tool: "liatrio",
      searched: ["docs/specs"],
    },
  };
  for (const answer of ["no", "yes", "jira"])
    assert.deepEqual(
      keys(facts({ answers: { planning_workflow: answer }, ...specs })),
      [],
      answer,
    );
});

const integrations = (...list) => ({
  momentum: { error_tracking: { apps: [], integrations: list } },
});

test('error_tickets: "no" while a Terraform or workflow integration exists is flagged', () => {
  const d = flagged(
    { error_tickets: "no" },
    integrations({ kind: "terraform", path: "infra/sentry.tf" }),
    "error_tickets",
  );
  assert.match(d.found, /terraform infra\/sentry\.tf/);
});

test("error_tickets: doc-only integrations and other answers are clean", () => {
  assert.deepEqual(
    keys(
      facts({
        answers: { error_tickets: "no" },
        ...integrations({ kind: "docs", path: "docs/ops.md:3" }),
      }),
    ),
    [],
  );
  assert.deepEqual(
    keys(
      facts({
        answers: { error_tickets: "yes" },
        ...integrations({ kind: "workflow", path: ".github/workflows/ci.yml" }),
      }),
    ),
    [],
  );
  assert.deepEqual(keys(facts({ answers: { error_tickets: "no" } })), []);
});

const platforms = (...list) => ({
  momentum: {
    error_tracking: { apps: [], integrations: [] },
    code_health: { apps: [], platforms: list, analyzers: [] },
  },
});
const SONAR = {
  name: "SonarQube/SonarCloud",
  path: "sonar-project.properties",
  scope: ".",
};

test('code_health: "no" while a platform config or CI scan is in the repo is flagged', () => {
  const d = flagged({ code_health: "no" }, platforms(SONAR), "code_health");
  assert.equal(
    d.found,
    "momentum.code_health.platforms: SonarQube/SonarCloud (sonar-project.properties)",
  );
  assert.equal(
    d.note,
    "The answer says no code health platform checks pull requests, but the repo configures one.",
  );
});

test('code_health: "yes" or "partially" with no platform in the repo is an app-only setup, not a mismatch', () => {
  for (const answer of ["yes", "partially"]) {
    assert.deepEqual(
      keys(facts({ answers: { code_health: answer } })),
      [],
      answer,
    );
    assert.deepEqual(
      keys(facts({ answers: { code_health: answer }, ...platforms(SONAR) })),
      [],
      answer,
    );
  }
  assert.deepEqual(
    keys(facts({ answers: { code_health: "no" }, ...platforms() })),
    [],
  );
});

test("rules whose facts weren't gathered stay quiet", () => {
  const answers = {
    ai_review: "no",
    ai_review_model: "same-agent",
    error_tickets: "no",
    code_health: "no",
  };
  assert.deepEqual(
    keys(facts({ answers, code_review: null, momentum: null })),
    [],
  );
});

test("config_applied carries discrepancies, and is non-null when they are all it has", () => {
  const d = {
    key: "harnesses",
    answer: ["cursor"],
    source: "flag",
    found: "x",
    note: "y",
  };
  const base = {
    answers: {},
    answer_sources: { harnesses: "flag" },
    config: {
      path: ".ai-readiness.jsonc",
      found: false,
      paths: {},
      warnings: [],
    },
    verdicts: {},
  };
  assert.equal(appliedConfig(base), null);
  assert.deepEqual(
    appliedConfig({ ...base, answer_discrepancies: [d] }).answer_discrepancies,
    [d],
  );
});

test("the script-only narrative names the mismatched answers", () => {
  const base = {
    answers: { harnesses: null, monorepo: null },
    verdicts: {},
  };
  const narrative = (f) => buildDeterministicReport(f, {}).summary.narrative;
  assert.doesNotMatch(narrative(base), /match the scan/);
  const two = [{ key: "error_tickets" }, { key: "ai_review" }];
  assert.match(
    narrative({ ...base, answer_discrepancies: two }),
    /2 answers don't match the scan: error_tickets, ai_review\./,
  );
  assert.match(
    narrative({ ...base, answer_discrepancies: two.slice(0, 1) }),
    /1 answer doesn't match the scan: error_tickets\./,
  );
});

test('e2e: config error_tickets "no" with a ticket-opening alert is flagged, and Check errors-become-work still scores the answer', (t) => {
  const r = makeRepo({
    files: {
      "AGENTS.md": "# Agents\n\nRun `npm test` before committing.\n",
      "package.json":
        '{"name":"fixture","scripts":{"start":"node index.js","test":"node --test"},"dependencies":{"@sentry/node":"^8.0.0"}}\n',
      "index.js": "console.log('hi');\n",
      "infra/sentry.tf":
        'resource "sentry_issue_alert" "errors" {\n  actions = "jira"\n}\n',
      "docs/specs/01-spec-login/01-spec-login.md":
        "# Login\n\n- [ ] Users can sign in.\n",
      ".ai-readiness.jsonc":
        '{ "version": 1, "answers": { "error_tickets": "no", "planning_workflow": "no" } }\n',
    },
  });
  t.after(r.cleanup);
  const f = gatherInProcess(r.root);

  assert.equal(f.answer_sources.error_tickets, "config");
  assert.deepEqual(f.answer_discrepancies, [
    {
      key: "error_tickets",
      answer: "no",
      source: "config",
      found: "momentum.error_tracking.integrations: terraform infra/sentry.tf",
      note: "The answer says errors don't open tickets, but the repo has automation that opens them.",
    },
  ]);
  assert.deepEqual(
    f.config_applied.answer_discrepancies,
    f.answer_discrepancies,
  );
  assert.deepEqual(f.config_applied.answers_applied, {
    error_tickets: "no",
    planning_workflow: "no",
  });

  assert.match(
    f.verdicts["errors-become-work"].evidence,
    /answers\.error_tickets: "no" \(config\)/,
  );
  assert.deepEqual(
    [
      f.verdicts["planning-workflow"].status,
      f.verdicts["planning-workflow"].confidence,
    ],
    ["Fail", "final"],
  );
  assert.match(
    f.verdicts["planning-workflow"].evidence,
    /answers\.planning_workflow: "no" \(config\)/,
  );
  const { answer_discrepancies: _, ...rest } = f;
  assert.deepEqual(buildVerdicts(rest, f.answers), f.verdicts);
});

test('e2e: config code_health "no" with a sonar-project.properties is flagged, and the platform config still counts', (t) => {
  const r = makeRepo({
    files: {
      "package.json": '{"name":"fixture"}\n',
      "sonar-project.properties": "sonar.projectKey=x\n",
      ".ai-readiness.jsonc":
        '{ "version": 1, "answers": { "code_health": "no" } }\n',
    },
  });
  t.after(r.cleanup);
  const f = gatherInProcess(r.root);
  assert.deepEqual(f.answer_discrepancies, [
    {
      key: "code_health",
      answer: "no",
      source: "config",
      found:
        "momentum.code_health.platforms: SonarQube/SonarCloud (sonar-project.properties)",
      note: "The answer says no code health platform checks pull requests, but the repo configures one.",
    },
  ]);
  assert.equal(f.verdicts["code-health-watched"].status, "Pass");
  assert.match(
    f.verdicts["code-health-watched"].evidence,
    /^answers\.code_health: "no" \(config\); On PRs: complexity, duplication;/,
  );
});

test("the deterministic report records no repo path", () => {
  const facts = { repo_root: "/tmp/fixture-repo", verdicts: {}, answers: {} };
  const report = buildDeterministicReport(facts, {});
  assert.equal("repo_root" in report, false);
});
