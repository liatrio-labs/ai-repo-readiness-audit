import { test } from "node:test";
import assert from "node:assert/strict";
import { lib, makeRepo, gatherInProcess } from "./helpers.mjs";

const {
  SECURITY_TOOL_PATTERNS,
  GH_NATIVE_EVENTS,
  classifySecurity,
  extractTriggers,
  parseDurationToMinutes,
  extractTimeouts,
  annotateSastSources,
  buildSecurityGates,
} = await lib("detectors/security");

const START = process.cwd();

test("classifySecurity finds one tool per category", () => {
  const cases = {
    sast: ["- run: semgrep ci", "semgrep"],
    sca: [
      "- uses: aquasecurity/trivy-action@0.20.0",
      "aquasecurity/trivy-action",
    ],
    secrets: ["- run: gitleaks detect --redact", "gitleaks"],
    dep_audit: ["- run: npm audit --audit-level=high", "npm audit"],
    dast: [
      "- uses: zaproxy/action-baseline@v0.14.0",
      "zaproxy/action-baseline",
    ],
  };
  for (const [cat, [text, tool]] of Object.entries(cases)) {
    const out = classifySecurity(text);
    assert.ok(out[cat].includes(tool), `${cat}: ${JSON.stringify(out)}`);
    for (const other of Object.keys(cases).filter((c) => c !== cat))
      assert.deepEqual(out[other], [], `${cat} → ${other}`);
  }
  assert.deepEqual(
    Object.keys(SECURITY_TOOL_PATTERNS).sort(),
    Object.keys(cases).sort(),
  );
});

test("classifySecurity ignores codeql-action/upload-sarif, which only uploads another tool's report", () => {
  assert.deepEqual(
    classifySecurity("- uses: github/codeql-action/upload-sarif@v3").sast,
    [],
  );
  assert.deepEqual(
    classifySecurity(
      "- uses: github/codeql-action/upload-sarif@v3\n- uses: github/codeql-action/analyze@v3",
    ).sast,
    ["codeql", "github/codeql-action"],
  );
});

test("classifySecurity tolerates no text", () => {
  for (const text of [null, undefined, ""]) {
    assert.deepEqual(
      classifySecurity(text),
      { sast: [], sca: [], secrets: [], dep_audit: [], dast: [] },
      String(text),
    );
  }
});

const gh = (content) => extractTriggers(content, "github-actions");

test("GitHub on: as a string, a flow list, a block list and a map", () => {
  assert.deepEqual(gh("on: push\njobs: {}\n"), {
    raw_events: ["push"],
    normalized_events: ["push"],
  });
  assert.deepEqual(gh("on: pull_request # PRs only\n").raw_events, [
    "pull_request",
  ]);
  assert.deepEqual(gh("on: [push, 'pull_request', \"workflow_dispatch\"]\n"), {
    raw_events: ["push", "pull_request", "workflow_dispatch"],
    normalized_events: ["push", "pull_request", "manual"],
  });
  assert.deepEqual(gh("on:\n  - push\n  - merge_group\n").normalized_events, [
    "push",
    "merge_group",
  ]);
  const map = gh(
    [
      "on:",
      "  push:",
      "    branches: [main]",
      "  pull_request:",
      "  schedule:",
      "    - cron: '0 0 * * *'",
      "  workflow_dispatch:",
      "jobs:",
      "  build:",
      "    runs-on: ubuntu-latest",
    ].join("\n"),
  );
  assert.deepEqual(map.raw_events, [
    "push",
    "pull_request",
    "schedule",
    "workflow_dispatch",
  ]);
  assert.deepEqual(map.normalized_events, [
    "push",
    "pull_request",
    "schedule",
    "manual",
  ]);
});

test("GitHub events outside GH_NATIVE_EVENTS are dropped, and native ones normalise or not", () => {
  assert.deepEqual(gh("on: [push, nonsense]\n").raw_events, ["push"]);
  assert.ok(GH_NATIVE_EVENTS.has("issues"));
  assert.deepEqual(
    gh("on: [release, workflow_call, issues, pull_request_target]\n"),
    {
      raw_events: ["release", "workflow_call", "issues", "pull_request_target"],
      normalized_events: ["tag", "external", "pull_request"],
    },
  );
});

test("GitLab rules and only map to lifecycle events; no rules means push", () => {
  const gl = (content) => extractTriggers(content, "gitlab-ci");
  assert.deepEqual(gl("build:\n  script: make\n"), {
    raw_events: ["push"],
    normalized_events: ["push"],
  });
  assert.deepEqual(
    gl(
      "job:\n  rules:\n    - if: $CI_PIPELINE_SOURCE == 'merge_request_event'\n",
    ),
    {
      raw_events: ["merge_request_event"],
      normalized_events: ["pull_request"],
    },
  );
  assert.deepEqual(
    gl('job:\n  rules:\n    - if: $CI_PIPELINE_SOURCE == "schedule"\n')
      .normalized_events,
    ["schedule"],
  );
  assert.deepEqual(
    gl("job:\n  rules:\n    - if: $CI_COMMIT_TAG\n").normalized_events,
    ["tag"],
  );
  assert.deepEqual(
    gl("job:\n  only:\n    - merge_requests\n").normalized_events,
    ["pull_request"],
  );
  assert.deepEqual(
    gl(
      "job:\n  rules:\n    - if: $CI_PIPELINE_SOURCE == 'push'\n    - if: $CI_PIPELINE_SOURCE == 'web'\n",
    ).normalized_events.sort(),
    ["manual", "push"],
  );
  assert.deepEqual(
    gl("job:\n  only:\n    - merge_requests\n    - schedules\n")
      .normalized_events,
    ["pull_request", "schedule"],
  );
});

test("other providers' trigger forms", () => {
  assert.deepEqual(
    extractTriggers(
      "trigger:\n  - main\npr:\n  - main\nschedules:\n- cron: '0 0 * * *'\n",
      "azure-pipelines",
    ).normalized_events,
    ["push", "pull_request", "schedule"],
  );
  assert.deepEqual(
    extractTriggers("workflows:\n  w:\n    jobs: [a]\n", "circleci")
      .normalized_events,
    ["push"],
  );
  assert.deepEqual(
    extractTriggers(
      "pipelines:\n  default:\n    - step: {}\n  pull-requests:\n    '**': []\n",
      "bitbucket-pipelines",
    ).normalized_events,
    ["pull_request", "push"],
  );
  assert.deepEqual(
    extractTriggers("pipeline { triggers { cron('H 4 * * *') } }", "jenkins")
      .normalized_events,
    ["schedule"],
  );
});

test("an unknown provider or no content gives no triggers", () => {
  const none = { raw_events: [], normalized_events: [] };
  assert.deepEqual(extractTriggers("on: push\n", "drone"), none);
  for (const p of [
    "github-actions",
    "gitlab-ci",
    "circleci",
    "azure-pipelines",
    "bitbucket-pipelines",
    "jenkins",
  ]) {
    assert.deepEqual(extractTriggers("", p), none, p);
  }
});

test("parseDurationToMinutes reads every unit, combined and quoted", () => {
  const table = [
    ["30", 30],
    ["0", 0],
    ["45m", 45],
    ["30 min", 30],
    ["30 minutes", 30],
    ["1 minute", 1],
    ["2h", 120],
    ["1 hour", 60],
    ["2 hours", 120],
    ["1.5h", 90],
    ["90s", 2],
    ["120 sec", 2],
    ["30 seconds", 1],
    ["1 second", 0],
    ["1d", 1440],
    ["1 day", 1440],
    ["2 days", 2880],
    ["1h30m", 90],
    ["1h 30m", 90],
    ["1 hour 30 minutes", 90],
    ["1d2h", 1560],
    ['"45m"', 45],
    ["'1 hour'", 60],
    ["  20m  ", 20],
    ['"30"', 30],
    ["'15'", 15],
  ];
  for (const [input, minutes] of table)
    assert.equal(parseDurationToMinutes(input), minutes, JSON.stringify(input));
});

test("parseDurationToMinutes returns null for garbage and non-strings", () => {
  for (const input of [
    "garbage",
    "",
    "m",
    "3w",
    30,
    null,
    undefined,
    {},
    ["30"],
  ]) {
    assert.equal(parseDurationToMinutes(input), null, JSON.stringify(input));
  }
});

test("GitHub timeout-minutes at job and step level", () => {
  const content =
    "jobs:\n  a:\n    timeout-minutes: 30\n    steps:\n      - run: make\n        timeout-minutes: 5\n";
  assert.deepEqual(extractTimeouts(content, "github-actions"), [
    { raw: "30", minutes: 30 },
    { raw: "5", minutes: 5 },
  ]);
});

test("GitLab timeout: durations, quoted or with a comment; script text doesn't count", () => {
  const content =
    'default:\n  timeout: 1h 30m\njob:\n  timeout: "10 minutes" # cap\n  script:\n    - echo timeout: 3m\n';
  assert.deepEqual(extractTimeouts(content, "gitlab-ci"), [
    { raw: "1h 30m", minutes: 90 },
    { raw: "10 minutes", minutes: 10 },
  ]);
  assert.deepEqual(
    extractTimeouts("job:\n  timeout: never\n", "gitlab-ci"),
    [],
  );
});

test("other providers' timeout forms", () => {
  assert.deepEqual(
    extractTimeouts(
      "jobs:\n- job: a\n  timeoutInMinutes: 60\n",
      "azure-pipelines",
    ),
    [{ raw: "60", minutes: 60 }],
  );
  assert.deepEqual(
    extractTimeouts(
      "      - run:\n          no_output_timeout: 20m\n",
      "circleci",
    ),
    [{ raw: "20m", minutes: 20 }],
  );
  assert.deepEqual(
    extractTimeouts("  - step:\n      max-time: 15\n", "bitbucket-pipelines"),
    [{ raw: "15", minutes: 15 }],
  );
  assert.deepEqual(
    extractTimeouts(
      "timeout(time: 2, unit: 'HOURS')\ntimeout(time: 90, unit: 'SECONDS')\ntimeout(time: 1, unit: 'DAYS')\ntimeout(time: 7, unit: 'MINUTES')",
      "jenkins",
    ),
    [
      { raw: "2 HOURS", minutes: 120 },
      { raw: "90 SECONDS", minutes: 2 },
      { raw: "1 DAYS", minutes: 1440 },
      { raw: "7 MINUTES", minutes: 7 },
    ],
  );
});

test("no content or an unknown provider gives no timeouts", () => {
  assert.deepEqual(extractTimeouts("", "github-actions"), []);
  assert.deepEqual(extractTimeouts(null, "gitlab-ci"), []);
  assert.deepEqual(extractTimeouts("timeout-minutes: 5\n", "drone"), []);
});

test("pre-commit SAST runs on PRs only when PR-triggered CI runs pre-commit", (t) => {
  const repo = makeRepo({
    files: {
      ".github/workflows/lint.yml":
        "on: pull_request\njobs:\n  l:\n    steps:\n      - uses: pre-commit/action@v3.0.1\n",
      ".github/workflows/nightly.yml":
        "on: schedule\njobs:\n  l:\n    steps:\n      - run: pre-commit run --all-files\n",
    },
  });
  t.after(repo.cleanup);
  process.chdir(repo.root);
  t.after(() => process.chdir(START));
  const src = [
    {
      source: "pre_commit",
      path: ".pre-commit-config.yaml",
      tools: ["bandit"],
    },
  ];
  const pr = {
    path: ".github/workflows/lint.yml",
    provider: "github-actions",
    normalized_events: ["pull_request"],
  };
  const nightly = {
    path: ".github/workflows/nightly.yml",
    provider: "github-actions",
    normalized_events: ["schedule"],
  };
  assert.deepEqual(annotateSastSources(src, [pr, nightly])[0], {
    ...src[0],
    runs_on_pr: true,
    non_blocking: false,
    non_blocking_lines: [],
  });
  assert.equal(annotateSastSources(src, [nightly])[0].runs_on_pr, false);
  assert.equal(
    annotateSastSources(
      [{ source: "ci", path: "missing.yml", tools: ["semgrep"] }],
      [],
    )[0].runs_on_pr,
    false,
  );
});

test("buildSecurityGates combines CI and pre-commit sources, triggers, timeouts and required-check signals", (t) => {
  const repo = makeRepo({
    files: {
      ".github/workflows/ci.yml": [
        "on: [push, pull_request]",
        "jobs:",
        "  scan:",
        "    timeout-minutes: 20",
        "    steps:",
        "      - run: semgrep ci",
        "      - run: npm audit",
        "",
      ].join("\n"),
      ".gitlab-ci.yml":
        "secrets:\n  timeout: 1h\n  script:\n    - trufflehog git file://.\n",
      ".pre-commit-config.yaml":
        "repos:\n  - repo: https://github.com/gitleaks/gitleaks\n    hooks:\n      - id: gitleaks\n",
      ".github/CODEOWNERS": "* @acme/team\n",
      "docs/CODEOWNERS": "* @acme/docs\n",
      ".github/settings.yml": "repository: {}\n",
      ".github/dependabot.yml": "version: 2\n",
      "renovate.json": "{}\n",
    },
  });
  t.after(repo.cleanup);
  process.chdir(repo.root);
  t.after(() => process.chdir(START));
  const ci = {
    workflows: [
      { provider: "github-actions", path: ".github/workflows/ci.yml" },
    ],
    other_provider_files: [{ provider: "gitlab-ci", path: ".gitlab-ci.yml" }],
  };
  const preCommit = {
    frameworks: [
      { name: "pre-commit", config_path: ".pre-commit-config.yaml" },
    ],
  };
  const g = buildSecurityGates(preCommit, ci);

  assert.deepEqual(g.ci_lifecycle.providers, ["github-actions", "gitlab-ci"]);
  assert.deepEqual(g.ci_lifecycle.union_events.sort(), [
    "pull_request",
    "push",
  ]);
  assert.deepEqual(
    [
      g.ci_lifecycle.has_push,
      g.ci_lifecycle.has_pull_request,
      g.ci_lifecycle.has_schedule,
    ],
    [true, true, false],
  );

  assert.deepEqual(g.sast.tools, ["semgrep"]);
  assert.deepEqual(
    g.sast.sources.map((s) => [s.path, s.runs_on_pr, s.non_blocking]),
    [[".github/workflows/ci.yml", true, false]],
  );
  assert.deepEqual(g.dependency_audit.sources, [
    { source: "ci", path: ".github/workflows/ci.yml", tools: ["npm audit"] },
  ]);
  assert.deepEqual(g.secrets_scanning.tools.sort(), ["gitleaks", "trufflehog"]);
  assert.deepEqual(
    g.secrets_scanning.sources.map((s) => s.source),
    ["ci", "pre_commit"],
  );
  assert.deepEqual([g.sca.detected, g.sca.sources], [false, []]);

  assert.deepEqual(g.required_checks_signals.codeowners, {
    exists: true,
    path: ".github/CODEOWNERS",
  });
  assert.deepEqual(g.required_checks_signals.github_settings_yml, {
    exists: true,
    path: ".github/settings.yml",
    branch: g.required_checks_signals.github_settings_yml.branch,
    branch_entry: false,
    required_checks: null,
  });
  assert.deepEqual(g.required_checks_signals.dependabot_config, {
    exists: true,
    path: ".github/dependabot.yml",
  });
  assert.deepEqual(g.required_checks_signals.renovate_config, {
    exists: true,
    path: "renovate.json",
  });
  assert.deepEqual(g.required_checks_signals.owners_files, {
    exists: false,
    path: null,
    nested_count: 0,
  });

  assert.deepEqual(
    g.workflow_timeouts.map((w) => [w.path, w.values]),
    [
      [".github/workflows/ci.yml", [20]],
      [".gitlab-ci.yml", [60]],
    ],
  );
});

test("buildSecurityGates finds CODEOWNERS in each host location", (t) => {
  for (const path of [
    "CODEOWNERS",
    ".github/CODEOWNERS",
    "docs/CODEOWNERS",
    ".gitlab/CODEOWNERS",
    ".bitbucket/CODEOWNERS",
  ]) {
    const repo = makeRepo({ files: { [path]: "* @acme/team\n" } });
    t.after(repo.cleanup);
    const signals = gatherInProcess(repo.root).security_gates
      .required_checks_signals;
    assert.deepEqual(signals.codeowners, { exists: true, path }, path);
  }
  const none = makeRepo({ files: { "README.md": "# r\n" } });
  t.after(none.cleanup);
  const g = gatherInProcess(none.root).security_gates;
  assert.deepEqual(g.required_checks_signals.codeowners, {
    exists: false,
    path: null,
  });
  assert.deepEqual(
    [
      g.ci_lifecycle.providers,
      g.ci_lifecycle.union_events,
      g.workflow_timeouts,
    ],
    [[], [], []],
  );
});

test("buildSecurityGates reads husky hooks, skipping _-prefixed helpers", (t) => {
  const repo = makeRepo({
    files: {
      "package.json": JSON.stringify({
        name: "x",
        devDependencies: { husky: "^9" },
      }),
      ".husky/pre-commit": "npx secretlint '**/*'\n",
      ".husky/_/husky.sh": "gitleaks protect\n",
      ".husky/_helpers.sh": "trufflehog git file://.\n",
    },
  });
  t.after(repo.cleanup);
  const g = gatherInProcess(repo.root).security_gates;
  assert.deepEqual(g.secrets_scanning.tools, ["secretlint"]);
});
