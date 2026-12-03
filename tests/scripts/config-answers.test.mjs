import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, lib, makeRepo } from "./helpers.mjs";
import { briefing } from "./facts.mjs";

const { buildVerdicts } = await lib("verdicts");

const NONE = {
  ai_review: null,
  ai_review_model: null,
  planning_workflow: null,
  error_tickets: null,
  code_health: null,
};

function baseFacts({ sources = {}, ...patch } = {}) {
  return {
    answer_sources: sources,
    agents_md: { exists: true, actual_name: "AGENTS.md" },
    briefing: briefing(),
    code_review: {
      ai_review_inferred: {
        configured: false,
        model_separation: null,
        model_evidence: null,
        needs_user_confirmation: true,
      },
      review_dimensions: { dimensions: [], hits: {}, sources_scanned: [] },
    },
    specs: {
      detected: true,
      root: "docs/specs",
      subdir_count: 2,
      tool: "liatrio",
      planning_mentions: [],
      planning_files_read: 2,
    },
    momentum: {
      error_tracking: {
        apps: [
          {
            dir: ".",
            entry_point: "package.json start",
            trackers: [{ name: "Sentry", path: "package.json" }],
          },
        ],
        integrations: [],
      },
    },
    ...patch,
  };
}

function run(answers, patch = {}) {
  const sources = Object.fromEntries(
    Object.entries(answers).map(([k, v]) => [k, v == null ? null : "config"]),
  );
  return buildVerdicts(baseFacts({ sources, ...patch }), {
    harnesses: null,
    monorepo: null,
    ...NONE,
    ...answers,
  });
}

function expect(v, check, status, confidence = "final") {
  assert.ok(v[check], `check ${check} has a verdict`);
  assert.equal(v[check].status, status, `check ${check} status`);
  assert.equal(v[check].confidence, confidence, `check ${check} confidence`);
}

test("null answers leave the AI review checks unscored, and planning, multi-dimension review and errors-become-work as before", () => {
  const v = run({});
  for (const n of ["ai-code-review", "independent-ai-review"])
    assert.equal(v[n], undefined, `check ${n}`);
  expect(v, "errors-become-work", "Partial", "candidate");
  expect(v, "multi-dimension-review", "N/A", "candidate");
  expect(v, "planning-workflow", "N/A");
  assert.match(
    v["planning-workflow"].evidence,
    /^Not answered: ask whether the team writes specs/,
  );
  assert.equal(v["planning-workflow"].remediation, null);
});

test("ai_review decides Check ai-code-review and cites the answer", () => {
  for (const [answer, status] of [
    ["yes", "Pass"],
    ["partially", "Partial"],
    ["no", "Fail"],
  ]) {
    const v = run({ ai_review: answer });
    expect(v, "ai-code-review", status);
    assert.match(
      v["ai-code-review"].evidence,
      new RegExp(`answers\\.ai_review: "${answer}" \\(config\\)`),
    );
    assert.equal(v["ai-code-review"].remediation === null, status === "Pass");
    assert.ok(v["ai-code-review"].inputs.includes("answers.ai_review"));
  }
  const configured = {
    configured: true,
    model_separation: "different",
    model_evidence: "coderabbit (.coderabbit.yaml)",
    needs_user_confirmation: false,
  };
  const v = run(
    { ai_review: "no" },
    {
      code_review: {
        ...baseFacts().code_review,
        ai_review_inferred: configured,
      },
    },
  );
  expect(v, "ai-code-review", "Fail");
  assert.match(v["ai-code-review"].evidence, /coderabbit/);
});

test("ai_review_model decides Check independent-ai-review; N/A when Check ai-code-review Fails", () => {
  expect(run({ ai_review: "no" }), "independent-ai-review", "N/A");
  expect(
    run({ ai_review: "no", ai_review_model: "same-agent" }),
    "independent-ai-review",
    "N/A",
  );
  assert.equal(
    run({ ai_review: "yes" })["independent-ai-review"],
    undefined,
    "no verdict without the follow-up",
  );
  assert.equal(
    run({ ai_review_model: "different-model" })["independent-ai-review"],
    undefined,
    "no verdict without ai_review",
  );
  for (const [model, status] of [
    ["different-model", "Pass"],
    ["fresh-context", "Pass"],
    ["same-agent", "Fail"],
  ]) {
    for (const review of ["yes", "partially"]) {
      const v = run({ ai_review: review, ai_review_model: model });
      expect(v, "independent-ai-review", status);
      assert.match(
        v["independent-ai-review"].evidence,
        new RegExp(`answers\\.ai_review_model: "${model}" \\(config\\)`),
      );
    }
  }
});

test("ai_review_model unsure falls back to the review configs", () => {
  const withSep = (sep) => ({
    code_review: {
      ...baseFacts().code_review,
      ai_review_inferred: {
        configured: true,
        model_separation: sep,
        model_evidence: "x (.github/workflows/review.yml)",
        needs_user_confirmation: sep === "unknown",
      },
    },
  });
  const unsure = { ai_review: "yes", ai_review_model: "unsure" };
  expect(run(unsure, withSep("different")), "independent-ai-review", "Pass");
  expect(run(unsure, withSep("same")), "independent-ai-review", "Fail");
  expect(
    run(unsure, withSep("unknown")),
    "independent-ai-review",
    "Partial",
    "candidate",
  );
  expect(run(unsure), "independent-ai-review", "Partial", "candidate");
});

test("Check multi-dimension-review scores from the docs when Check ai-code-review passes on the answer alone", () => {
  const dims = {
    dimensions: ["security", "testing"],
    hits: {
      security: { path: "AGENTS.md", line: 3 },
      testing: { path: "AGENTS.md", line: 4 },
    },
    sources_scanned: ["AGENTS.md"],
  };
  const patch = {
    code_review: { ...baseFacts().code_review, review_dimensions: dims },
  };
  expect(run({}, patch), "multi-dimension-review", "N/A", "candidate");
  expect(
    run({ ai_review: "yes" }, patch),
    "multi-dimension-review",
    "Pass",
    "candidate",
  );
  expect(
    run({ ai_review: "no" }, patch),
    "multi-dimension-review",
    "N/A",
    "candidate",
  );
});

test("planning_workflow makes Check planning-workflow final, and spec files never count", () => {
  const undetected = {
    specs: { ...baseFacts().specs, detected: false, root: null },
  };
  expect(
    run({ planning_workflow: "yes" }, undetected),
    "planning-workflow",
    "Pass",
  );
  const no = run({ planning_workflow: "no" });
  expect(no, "planning-workflow", "Fail");
  assert.equal(
    no["planning-workflow"].evidence,
    'answers.planning_workflow: "no" (config): no specs are written before work.',
  );
  assert.match(
    no["planning-workflow"].remediation,
    /^Write a spec that clearly documents what you want built/,
  );
  for (const [answer, name] of [
    ["jira", "Jira"],
    ["linear", "Linear"],
    ["Notion specs page", "Notion specs page"],
  ]) {
    const v = run({ planning_workflow: answer });
    expect(v, "planning-workflow", "Pass");
    assert.equal(
      v["planning-workflow"].evidence,
      `Specs live in ${name} (answers.planning_workflow: "${answer}" (config)).`,
    );
  }
});

test("specs in GitHub or GitLab issues make Check planning-workflow a candidate the model checks there", () => {
  for (const [answer, name, cli] of [
    ["github-issues", "GitHub issues", "gh"],
    ["GitHub issues", "GitHub issues", "gh"],
    ["gitlab-issues", "GitLab issues", "glab"],
  ]) {
    const v = run({ planning_workflow: answer });
    expect(v, "planning-workflow", "Pass", "candidate");
    assert.match(
      v["planning-workflow"].evidence,
      new RegExp(
        `^Specs live in ${name} \\(answers\\.planning_workflow: "${answer}" \\(config\\)\\): look there read-only \\(\`${cli} issue list\`\\)`,
      ),
    );
    assert.match(v["planning-workflow"].evidence, /none is a Partial\.$/);
    assert.match(
      v["planning-workflow"].remediation,
      /^Write a spec that clearly documents what you want built/,
    );
  }
});

test("Check issue-acceptance-criteria is N/A when specs live outside the repo host", () => {
  const facts = {
    handoff: { issue_templates: { templates: [], with_criteria: 0 } },
  };
  expect(run({}, facts), "issue-acceptance-criteria", "Fail");
  expect(
    run({ planning_workflow: "github-issues" }, facts),
    "issue-acceptance-criteria",
    "Fail",
  );
  expect(
    run({ planning_workflow: "no" }, facts),
    "issue-acceptance-criteria",
    "Fail",
  );
  const jira = run({ planning_workflow: "jira" }, facts);
  expect(jira, "issue-acceptance-criteria", "N/A");
  assert.equal(
    jira["issue-acceptance-criteria"].evidence,
    'Specs live in Jira (answers.planning_workflow: "jira" (config)), not in this host\'s issues.',
  );
  assert.ok(
    jira["issue-acceptance-criteria"].inputs.includes(
      "answers.planning_workflow",
    ),
  );
});

test("error_tickets makes Check errors-become-work final and decides tracked apps", () => {
  for (const [answer, status] of [
    ["yes", "Pass"],
    ["some", "Partial"],
    ["no", "Partial"],
  ]) {
    const v = run({ error_tickets: answer });
    expect(v, "errors-become-work", status);
    assert.match(
      v["errors-become-work"].evidence,
      new RegExp(`^answers\\.error_tickets: "${answer}" \\(config\\)`),
    );
  }
  const two = {
    momentum: {
      error_tracking: {
        apps: [
          {
            dir: "api",
            entry_point: "api/package.json start",
            trackers: [{ name: "Sentry", path: "api/package.json" }],
          },
          { dir: "web", entry_point: "web/package.json start", trackers: [] },
        ],
        integrations: [],
      },
    },
  };
  expect(run({ error_tickets: "yes" }, two), "errors-become-work", "Partial");
});

test("error_tickets: a Terraform or workflow integration wins; a doc-only one defers to the answer", () => {
  const withInteg = (kind) => ({
    momentum: {
      error_tracking: {
        ...baseFacts().momentum.error_tracking,
        integrations: [{ kind, path: "x" }],
      },
    },
  });
  expect(
    run({ error_tickets: "no" }, withInteg("terraform")),
    "errors-become-work",
    "Pass",
  );
  expect(
    run({ error_tickets: "no" }, withInteg("docs")),
    "errors-become-work",
    "Partial",
  );
  expect(
    run({ error_tickets: "yes" }, withInteg("docs")),
    "errors-become-work",
    "Pass",
  );
  expect(run({}, withInteg("docs")), "errors-become-work", "Pass", "candidate");
  const lib = {
    momentum: {
      error_tracking: {
        apps: [{ dir: ".", entry_point: null, trackers: [] }],
        integrations: [],
      },
    },
  };
  expect(run({ error_tickets: "yes" }, lib), "errors-become-work", "N/A");
});

const health = ({
  apps = [{ dir: ".", ecosystems: ["node"], areas: [], areas_on_pr: [] }],
  platforms = [],
  analyzers = [],
} = {}) => ({
  momentum: {
    ...baseFacts().momentum,
    code_health: { apps, platforms, analyzers },
  },
});
const ESLINT = {
  name: "eslint complexity",
  areas: ["complexity"],
  ecosystem: "node",
  source: "ci",
  path: ".github/workflows/ci.yml",
  scope: ".",
  on_pr: true,
};

test("code_health decides Check code-health-watched when the scan finds no platform or analyzer", () => {
  expect(run({}, health()), "code-health-watched", "Fail");
  assert.doesNotMatch(
    run({}, health())["code-health-watched"].evidence,
    /answers\.code_health/,
  );
  for (const [answer, status] of [
    ["yes", "Pass"],
    ["partially", "Partial"],
    ["no", "Fail"],
  ]) {
    const all = run({ code_health: answer }, health());
    expect(all, "code-health-watched", status);
    const v = all["code-health-watched"];
    assert.equal(
      v.evidence,
      `answers.code_health: "${answer}" (config); no code health platform config or analyzer in the repo.`,
    );
    assert.ok(v.inputs.includes("answers.code_health"));
  }
  assert.match(
    run({ code_health: "partially" }, health())["code-health-watched"]
      .remediation,
    /^Have the code health platform analyze every pull request in every app/,
  );
  assert.match(
    run({ code_health: "no" }, health())["code-health-watched"].remediation,
    /^Add a code health platform/,
  );
});

test("code_health only adds coverage: what the scan finds still counts, whatever the answer", () => {
  const partial = health({
    apps: [
      {
        dir: ".",
        ecosystems: ["node"],
        areas: ["complexity"],
        areas_on_pr: ["complexity"],
      },
    ],
    analyzers: [ESLINT],
  });
  for (const [answer, status] of [
    [null, "Partial"],
    ["yes", "Pass"],
    ["partially", "Partial"],
    ["no", "Partial"],
  ]) {
    const v = run({ code_health: answer }, partial);
    expect(v, "code-health-watched", status);
    assert.match(
      v["code-health-watched"].evidence,
      /On PRs: complexity; anywhere: complexity; found eslint complexity\.$/,
    );
  }
  const pass = health({
    apps: [
      {
        dir: ".",
        ecosystems: ["node"],
        areas: ["complexity", "duplication"],
        areas_on_pr: ["complexity", "duplication"],
      },
    ],
  });
  for (const answer of ["partially", "no"])
    expect(run({ code_health: answer }, pass), "code-health-watched", "Pass");
  const two = health({
    apps: [
      {
        dir: "web",
        ecosystems: ["node"],
        areas: ["complexity", "duplication"],
        areas_on_pr: ["complexity", "duplication"],
      },
      { dir: "api", ecosystems: ["go"], areas: [], areas_on_pr: [] },
    ],
    analyzers: [ESLINT],
  });
  expect(run({}, two), "code-health-watched", "Partial");
  expect(run({ code_health: "yes" }, two), "code-health-watched", "Pass");
  expect(
    run({ code_health: "partially" }, two),
    "code-health-watched",
    "Partial",
  );
  expect(
    run({ code_health: "yes" }, health({ apps: [] })),
    "code-health-watched",
    "N/A",
  );
});

test("evidence names whether the answer came from a flag or the config", () => {
  const answers = {
    harnesses: null,
    monorepo: null,
    ...NONE,
    ai_review: "yes",
    planning_workflow: "yes",
    error_tickets: "yes",
  };
  const flag = buildVerdicts(
    baseFacts({
      sources: {
        ai_review: "flag",
        planning_workflow: "flag",
        error_tickets: "flag",
      },
    }),
    answers,
  );
  assert.match(
    flag["ai-code-review"].evidence,
    /answers\.ai_review: "yes" \(flag\)/,
  );
  assert.match(
    flag["planning-workflow"].evidence,
    /answers\.planning_workflow: "yes" \(flag\)/,
  );
  assert.match(
    flag["errors-become-work"].evidence,
    /answers\.error_tickets: "yes" \(flag\)/,
  );
  const config = run({ ai_review: "yes" });
  assert.match(config["ai-code-review"].evidence, /\(config\)/);
  const bare = buildVerdicts(
    { ...baseFacts(), answer_sources: undefined },
    answers,
  );
  assert.match(bare["ai-code-review"].evidence, /answers\.ai_review: "yes";/);
});

const REPORT = join(
  REPO_ROOT,
  "ai-repo-readiness-audit/scripts/deterministic-report.mjs",
);
const ANSWER_CHECKS = [
  "planning-workflow",
  "ai-code-review",
  "independent-ai-review",
  "errors-become-work",
];

function appRepo(t, config) {
  const files = {
    "AGENTS.md": "# Agents\n",
    "package.json": JSON.stringify({
      name: "app",
      scripts: { start: "node index.js" },
      dependencies: { "@sentry/node": "^8.0.0" },
    }),
    "index.js": "console.log('hi');\n",
  };
  if (config) files[".ai-readiness.jsonc"] = config;
  const repo = makeRepo({ files, symlinks: { "CLAUDE.md": "AGENTS.md" } });
  t.after(repo.cleanup);
  return repo.root;
}

function report(cwd) {
  execFileSync(process.execPath, [REPORT], { cwd, encoding: "utf8" });
  return JSON.parse(
    readFileSync(join(cwd, "docs/ai-native-audit.deterministic.json"), "utf8"),
  );
}

const notEvaluated = (r, n) => r.not_evaluated.find((s) => s.id === n);
const scored = (r, n) => r.checks.find((c) => c.id === n);

test("deterministic report: config answers score the checks instead of leaving them unevaluated", (t) => {
  const bare = report(appRepo(t));
  for (const n of ["ai-code-review", "independent-ai-review"]) {
    assert.equal(
      notEvaluated(bare, n)?.reason,
      "judgment",
      `check ${n} unanswered`,
    );
    assert.match(
      notEvaluated(bare, n).note,
      /answers\.\w+.*\.ai-readiness\.jsonc/,
    );
  }
  for (const n of ["errors-become-work"]) {
    assert.equal(
      notEvaluated(bare, n)?.reason,
      "candidate",
      `check ${n} unanswered`,
    );
    assert.match(
      notEvaluated(bare, n).note,
      /set answers\.\w+ in \.ai-readiness\.jsonc/,
    );
  }

  const config = `{
    // hand-written
    "version": 1,
    "answers": {
      "ai_review": "yes", "ai_review_model": "fresh-context",
      "planning_workflow": "yes",
      "error_tickets": "yes",
    },
  }`;
  const r = report(appRepo(t, config));
  const expected = {
    "planning-workflow": "Pass",
    "ai-code-review": "Pass",
    "independent-ai-review": "Pass",
    "errors-become-work": "Pass",
  };
  for (const n of ANSWER_CHECKS) {
    assert.equal(notEvaluated(r, n), undefined, `check ${n} evaluated`);
    assert.equal(scored(r, n)?.status, expected[n], `check ${n}`);
  }
  assert.match(
    scored(r, "ai-code-review").evidence,
    /answers\.ai_review: "yes" \(config\)/,
  );
  assert.match(
    scored(r, "errors-become-work").evidence,
    /answers\.error_tickets: "yes" \(config\)/,
  );

  const no = report(
    appRepo(
      t,
      `{ "answers": { "planning_workflow": "no", "ai_review": "no" } }`,
    ),
  );
  for (const [n, status] of [
    ["planning-workflow", "Fail"],
    ["ai-code-review", "Fail"],
    ["independent-ai-review", "N/A"],
  ]) {
    assert.equal(
      scored(no, n)?.status,
      status,
      `check ${n} with planning_workflow/ai_review "no"`,
    );
  }
});

test("unanswered, Check planning-workflow offers a doc line that may say where specs live", () => {
  const hints = {
    specs: {
      ...baseFacts().specs,
      planning_mentions: [
        {
          file: "CONTRIBUTING.md",
          line: 4,
          match: "Jira",
          text: "Every change starts as a Jira ticket.",
        },
      ],
    },
  };
  const v = run({}, hints);
  expect(v, "planning-workflow", "N/A");
  assert.equal(
    v["planning-workflow"].evidence,
    'Not answered: ask whether the team writes specs that document what to build, and where they live. CONTRIBUTING.md:4 "Every change starts as a Jira ticket." may say where.',
  );
  const yes = run({ planning_workflow: "yes" }, hints);
  expect(yes, "planning-workflow", "Pass");
  assert.match(
    yes["planning-workflow"].evidence,
    /^answers\.planning_workflow: "yes" \(config\)/,
  );
});
