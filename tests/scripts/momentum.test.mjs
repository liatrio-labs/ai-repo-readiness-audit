import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lib, makeRepo, gatherInProcess } from "./helpers.mjs";

const { commitAgents, appEntryPoint } = await lib("momentum");

function audit(t, opts) {
  const repo = makeRepo(opts);
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);
  return {
    root: repo.root,
    facts,
    m: facts.momentum,
    v: (n) => facts.verdicts[n],
  };
}
const st = (t, opts, n) => audit(t, opts).v(n).status;

const HUMAN = "Dev <dev@example.com>";
const CLAUDE_TRAILER = "Co-Authored-By: Claude Opus <noreply@anthropic.com>";
const gha = (on, steps) =>
  `name: ci\non: ${on}\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n${steps.map((s) => `      - ${s}`).join("\n")}\n`;
const PR = "[pull_request]";

test("agents-in-history: each agent marker is recognized from the author or a trailer", () => {
  const trailer = (who) => `feat: x\n\nCo-authored-by: ${who}`;
  const cases = [
    [HUMAN, trailer("Claude <noreply@anthropic.com>"), "claude"],
    [
      HUMAN,
      "feat: x\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)",
      "claude",
    ],
    [
      "claude[bot] <209825114+claude[bot]@users.noreply.github.com>",
      "fix",
      "claude",
    ],
    [
      "copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>",
      "fix",
      "copilot",
    ],
    [
      HUMAN,
      trailer("Copilot <175728472+Copilot@users.noreply.github.com>"),
      "copilot",
    ],
    [HUMAN, trailer("Cursor Agent <cursoragent@cursor.com>"), "cursor"],
    [
      "cursor[bot] <206951365+cursor[bot]@users.noreply.github.com>",
      "fix",
      "cursor",
    ],
    [
      "chatgpt-codex-connector[bot] <1+chatgpt-codex-connector[bot]@users.noreply.github.com>",
      "fix",
      "codex",
    ],
    [
      "devin-ai-integration[bot] <1+devin-ai-integration[bot]@users.noreply.github.com>",
      "fix",
      "devin",
    ],
    [
      "google-labs-jules[bot] <1+google-labs-jules[bot]@users.noreply.github.com>",
      "fix",
      "jules",
    ],
    [
      "amazon-q-developer[bot] <1+amazon-q-developer[bot]@users.noreply.github.com>",
      "fix",
      "amazon-q",
    ],
    ["Dev (aider) <dev@example.com>", "fix", "aider"],
    [HUMAN, trailer("aider (gpt-4o) <noreply@aider.chat>"), "aider"],
    [HUMAN, trailer("openhands <openhands@all-hands.dev>"), "openhands"],
  ];
  for (const [author, body, agent] of cases)
    assert.deepEqual(
      commitAgents(author, body),
      [agent],
      `${author} / ${body}`,
    );
  assert.deepEqual(
    commitAgents(HUMAN, "feat: x\n\nCo-authored-by: Pat <pat@example.com>"),
    [],
  );
});

test("agents-in-history: Pass with agent commits in the window; dependency bots are excluded", (t) => {
  const { m, v } = audit(t, {
    commits: [
      { message: "chore: init", author: HUMAN },
      { message: `feat: a\n\n${CLAUDE_TRAILER}`, author: HUMAN },
      {
        message: "chore(deps): bump x",
        author:
          "dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>",
      },
      {
        message: "chore(deps): bump y",
        author:
          "renovate[bot] <29139614+renovate[bot]@users.noreply.github.com>",
      },
      { message: "feat: b", author: "Cursor Agent <cursoragent@cursor.com>" },
      { message: "feat: c", author: HUMAN },
    ],
  });
  const c = m.agent_commits;
  assert.equal(c.commits_in_window, 4);
  assert.equal(c.bot_commits_excluded, 2);
  assert.equal(c.agent_commits_in_window, 2);
  assert.equal(c.agent_share_percent, 50);
  assert.deepEqual(c.by_agent, { claude: 1, cursor: 1 });
  assert.equal(v("agents-in-history").status, "Pass");
  assert.equal(v("agents-in-history").confidence, "final");
  assert.match(v("agents-in-history").evidence, /2\/4 commits \(50%\)/);
});

test("agents-in-history: the window runs back from the latest commit, not from today", (t) => {
  const quiet = audit(t, {
    commits: [
      {
        message: `feat: a\n\n${CLAUDE_TRAILER}`,
        author: HUMAN,
        date: "2020-01-01T00:00:00Z",
      },
      { message: "feat: b", author: HUMAN, date: "2020-02-01T00:00:00Z" },
    ],
  });
  assert.equal(quiet.m.agent_commits.window_start_iso, "2019-11-03T00:00:00Z");
  assert.equal(quiet.v("agents-in-history").status, "Pass");

  const older = audit(t, {
    commits: [
      {
        message: `feat: a\n\n${CLAUDE_TRAILER}`,
        author: HUMAN,
        date: "2019-01-01T00:00:00Z",
      },
      { message: "feat: b", author: HUMAN, date: "2020-02-01T00:00:00Z" },
    ],
  });
  assert.equal(older.m.agent_commits.agent_commits_in_window, 0);
  assert.ok(older.m.agent_commits.older_agent_commit);
  assert.equal(older.v("agents-in-history").status, "Partial");
  assert.match(older.v("agents-in-history").evidence, /predates the window/);
});

test("agents-in-history: each CI agent is detected, and CI agents alone give Partial", (t) => {
  const wf = (name, step) => [`.github/workflows/${name}.yml`, gha(PR, [step])];
  const { m, v } = audit(t, {
    files: Object.fromEntries([
      wf("claude", "uses: anthropics/claude-code-action@v1"),
      wf("claude-cli", 'run: claude -p "fix the tests"'),
      wf("cursor", "run: curl https://cursor.com/install -fsS | bash"),
      wf("cursor-cli", 'run: cursor-agent -p "review" --output-format text'),
      wf("codex", "uses: openai/codex-action@v1"),
      wf("codex-cli", 'run: codex exec "triage"'),
      wf("gemini", "uses: google-github-actions/run-gemini-cli@v0"),
      wf("aider", 'run: aider --message "fix lint" --yes'),
      wf("opencode", 'run: opencode run "fix"'),
      wf(
        "openhands",
        "uses: All-Hands-AI/OpenHands/.github/workflows/openhands-resolver.yml@main",
      ),
      wf("amazon-q", 'run: q chat --no-interactive "fix"'),
      wf("copilot-setup-steps", "uses: actions/checkout@v4"),
      wf("plain", "run: echo claude is not invoked here"),
    ]),
    commits: [{ message: "chore: init", author: HUMAN }],
  });
  const agents = new Set(m.ci_agents.map((a) => a.agent));
  for (const a of [
    "claude",
    "cursor",
    "codex",
    "gemini",
    "aider",
    "opencode",
    "openhands",
    "amazon-q",
    "copilot",
  ])
    assert.ok(agents.has(a), a);
  assert.ok(!m.ci_agents.some((a) => a.path.endsWith("plain.yml")));
  assert.equal(m.ci_agents.filter((a) => a.agent === "cursor").length, 2);
  assert.equal(v("agents-in-history").status, "Partial");
});

test("agents-in-history: Fail with no markers; dependency-bot-only history counts as empty", (t) => {
  assert.equal(
    st(
      t,
      { commits: [{ message: "feat: a", author: HUMAN }] },
      "agents-in-history",
    ),
    "Fail",
  );
  const bots = audit(t, {
    commits: [
      {
        message: `chore: bump\n\n${CLAUDE_TRAILER}`,
        author:
          "dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>",
      },
    ],
  });
  assert.equal(bots.m.agent_commits.commits_in_window, 0);
  assert.equal(bots.v("agents-in-history").status, "Fail");
});

test("agents-in-history: a shallow clone is flagged and its non-Pass verdict is a candidate", (t) => {
  const repo = makeRepo({
    commits: [
      { message: `feat: a\n\n${CLAUDE_TRAILER}`, author: HUMAN },
      { message: "feat: b", author: HUMAN },
    ],
  });
  t.after(repo.cleanup);
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-shallow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync(
    "git",
    ["clone", "-q", "--depth", "1", `file://${repo.root}`, join(dir, "clone")],
    { stdio: "pipe" },
  );
  const facts = gatherInProcess(join(dir, "clone"), []);
  assert.equal(facts.git_history.shallow, true);
  const v = facts.verdicts["agents-in-history"];
  assert.equal(v.status, "Fail");
  assert.equal(v.confidence, "candidate");
  assert.match(v.evidence, /^Shallow clone/);
});

const BRIEFING = { "AGENTS.md": "# Agents\n" };

test("self-checking-briefing: link checkers, doc runners, custom scripts and the audit that cover the briefing pass", (t) => {
  const ci = (step) => ({
    ...BRIEFING,
    ".github/workflows/docs.yml": gha(PR, [step]),
  });
  assert.equal(
    st(
      t,
      { files: ci("uses: lycheeverse/lychee-action@v2") },
      "self-checking-briefing",
    ),
    "Pass",
  );
  assert.equal(
    st(
      t,
      { files: ci("run: npx markdown-link-check AGENTS.md") },
      "self-checking-briefing",
    ),
    "Pass",
  );
  assert.equal(
    st(
      t,
      { files: ci("run: pytest --doctest-glob='*.md'") },
      "self-checking-briefing",
    ),
    "Pass",
  );
  assert.equal(
    st(
      t,
      {
        files: ci(
          "run: node ai-repo-readiness-audit/scripts/audit.mjs > facts.json",
        ),
      },
      "self-checking-briefing",
    ),
    "Pass",
  );
  const script = audit(t, {
    files: {
      ...ci("run: node scripts/check-briefing.mjs"),
      "scripts/check-briefing.mjs":
        "for (const cmd of commandsIn('AGENTS.md')) execSync(cmd);\n",
    },
  });
  assert.equal(script.v("self-checking-briefing").status, "Pass");
  assert.match(
    script.v("self-checking-briefing").evidence,
    /script scripts\/check-briefing\.mjs/,
  );
  const hook =
    "repos:\n  - repo: https://github.com/tcort/markdown-link-check\n    rev: v3.12.2\n    hooks:\n      - id: markdown-link-check\n";
  assert.equal(
    st(
      t,
      { files: { ...BRIEFING, ".pre-commit-config.yaml": hook } },
      "self-checking-briefing",
    ),
    "Pass",
  );
});

test("self-checking-briefing: Partial when the check skips the briefing, Fail with only markdownlint, N/A with no briefing", (t) => {
  const ci = (step) => ({
    ...BRIEFING,
    ".github/workflows/docs.yml": gha(PR, [step]),
  });
  assert.equal(
    st(
      t,
      { files: ci("run: lychee --no-progress docs/") },
      "self-checking-briefing",
    ),
    "Partial",
  );
  const args =
    "uses: lycheeverse/lychee-action@v2\n        with:\n          args: docs/";
  assert.equal(st(t, { files: ci(args) }, "self-checking-briefing"), "Partial");
  const hook =
    "repos:\n  - repo: https://github.com/lycheeverse/lychee\n    rev: v0.15.1\n    hooks:\n      - id: lychee\n        files: ^docs/\n";
  assert.equal(
    st(
      t,
      { files: { ...BRIEFING, ".pre-commit-config.yaml": hook } },
      "self-checking-briefing",
    ),
    "Partial",
  );
  assert.equal(
    st(
      t,
      { files: ci("run: npx markdownlint-cli2 '**/*.md'") },
      "self-checking-briefing",
    ),
    "Fail",
  );
  assert.equal(
    st(
      t,
      {
        files: {
          ...ci("run: bash scripts/setup.sh"),
          "scripts/setup.sh": "ln -sf AGENTS.md CLAUDE.md\n",
        },
      },
      "self-checking-briefing",
    ),
    "Fail",
  );
  const none = audit(t, {
    files: {
      ".github/workflows/docs.yml": gha(PR, [
        "uses: lycheeverse/lychee-action@v2",
      ]),
    },
  });
  assert.equal(none.v("self-checking-briefing").status, "N/A");
  assert.match(
    none.v("self-checking-briefing").evidence,
    /covered by "AGENTS\.md is the only instruction file"/,
  );
  const claudeOnly = {
    "CLAUDE.md": "# Claude\n",
    ".github/workflows/docs.yml": gha(PR, [
      "uses: lycheeverse/lychee-action@v2",
    ]),
  };
  assert.equal(st(t, { files: claudeOnly }, "self-checking-briefing"), "Pass");
});

test("loop-speed-tracked: caching plus timing or flaky handling passes; one of three is Partial; none Fails", (t) => {
  const ci = (...steps) => ({ ".github/workflows/ci.yml": gha(PR, steps) });
  assert.equal(
    st(
      t,
      { files: ci("uses: actions/cache@v4", "uses: dorny/test-reporter@v1") },
      "loop-speed-tracked",
    ),
    "Pass",
  );
  const setupCache =
    "uses: actions/setup-node@v4\n        with:\n          cache: npm";
  const pw = {
    ...ci(setupCache),
    "playwright.config.ts":
      "export default { retries: process.env.CI ? 2 : 0 };\n",
  };
  assert.equal(st(t, { files: pw }, "loop-speed-tracked"), "Pass");
  const cacheOnly = audit(t, { files: ci("uses: actions/cache@v4") });
  assert.equal(cacheOnly.v("loop-speed-tracked").status, "Partial");
  assert.match(cacheOnly.v("loop-speed-tracked").remediation, /timing/);
  const flakyOnly = audit(t, { files: ci("run: pytest --reruns 2") });
  assert.equal(flakyOnly.v("loop-speed-tracked").status, "Partial");
  assert.match(flakyOnly.v("loop-speed-tracked").remediation, /Cache/);
  assert.equal(
    st(
      t,
      { files: { "playwright.config.ts": "export default { retries: 0 };\n" } },
      "loop-speed-tracked",
    ),
    "Fail",
  );
});

const NODE_APP = { "package.json": '{"name":"app"}\n' };

test("code-health-watched: a platform config or two PR-run analyzer areas pass", (t) => {
  assert.equal(
    st(
      t,
      {
        files: {
          ...NODE_APP,
          "sonar-project.properties": "sonar.projectKey=x\n",
        },
      },
      "code-health-watched",
    ),
    "Pass",
  );
  const eslint = {
    ...NODE_APP,
    "eslint.config.js":
      "export default [{ rules: { complexity: ['error', 10] } }];\n",
    ".github/workflows/ci.yml": gha(PR, ["run: npx eslint ."]),
  };
  const { m, v } = audit(t, { files: eslint });
  assert.deepEqual(m.code_health.apps[0].areas_on_pr, ["complexity"]);
  assert.equal(v("code-health-watched").status, "Partial");
  eslint[".github/workflows/ci.yml"] = gha(PR, [
    "run: npx eslint .",
    "run: npx jscpd src",
  ]);
  assert.equal(st(t, { files: eslint }, "code-health-watched"), "Pass");
});

test("code-health-watched: analyzers off PRs are Partial, apps roll up, nothing is Fail, no code is N/A", (t) => {
  const push = "\n  push:\n    branches: [main]";
  const offPr = audit(t, {
    files: {
      ...NODE_APP,
      ".github/workflows/ci.yml": gha(push, ["run: npx knip"]),
    },
  });
  assert.deepEqual(offPr.m.code_health.apps[0].areas, [
    "unused_code",
    "unused_deps",
  ]);
  assert.deepEqual(offPr.m.code_health.apps[0].areas_on_pr, []);
  assert.equal(offPr.v("code-health-watched").status, "Partial");

  const mono = audit(t, {
    files: {
      "packages/web/package.json": '{"name":"web"}\n',
      "services/api/go.mod": "module api\n",
      ".github/workflows/ci.yml": gha(PR, ["run: npx knip"]),
    },
  });
  assert.deepEqual(
    mono.m.code_health.apps.map((a) => [a.dir, a.areas_on_pr.length]),
    [
      ["packages/web", 2],
      ["services/api", 0],
    ],
  );
  assert.equal(mono.v("code-health-watched").status, "Partial");
  assert.match(mono.v("code-health-watched").remediation, /golangci-lint/);

  const called = {
    ...NODE_APP,
    ".github/workflows/ci.yml":
      "on: [pull_request]\njobs:\n  lint:\n    uses: ./.github/workflows/lint.yml\n",
    ".github/workflows/lint.yml": gha("\n  workflow_call:", ["run: npx knip"]),
  };
  assert.equal(st(t, { files: called }, "code-health-watched"), "Pass");

  assert.equal(st(t, { files: NODE_APP }, "code-health-watched"), "Fail");
  assert.equal(
    st(t, { files: { "README.md": "# docs\n" } }, "code-health-watched"),
    "N/A",
  );
});

test("code-health-watched: answers.code_health scores a platform set up only in the host app", (t) => {
  const withAnswer = (answer) => ({
    files: {
      ...NODE_APP,
      ".ai-readiness.jsonc": JSON.stringify({
        version: 1,
        answers: { code_health: answer },
      }),
    },
  });
  for (const [answer, status] of [
    ["yes", "Pass"],
    ["partially", "Partial"],
    ["no", "Fail"],
  ]) {
    const { facts, v } = audit(t, withAnswer(answer));
    assert.deepEqual(
      [
        facts.momentum.code_health.platforms,
        facts.momentum.code_health.analyzers,
      ],
      [[], []],
    );
    assert.deepEqual(
      [v("code-health-watched").status, v("code-health-watched").confidence],
      [status, "final"],
      answer,
    );
    assert.equal(
      v("code-health-watched").evidence,
      `answers.code_health: "${answer}" (config); no code health platform config or analyzer in the repo.`,
    );
  }
  const eslint = {
    ...withAnswer("no").files,
    "eslint.config.js":
      "export default [{ rules: { complexity: ['error', 10] } }];\n",
    ".github/workflows/ci.yml": gha(PR, ["run: npx eslint ."]),
  };
  assert.equal(st(t, { files: eslint }, "code-health-watched"), "Partial");
});

const APP = (deps = {}) => ({
  "package.json": JSON.stringify({
    name: "app",
    scripts: { start: "node ." },
    dependencies: deps,
  }),
});
const ISSUE_ON_FAILURE = gha(PR, [
  "run: npm test",
  "if: failure()\n        run: gh issue create --title 'CI failed'",
]);

test("errors-become-work: app entry points by ecosystem; libraries have none", (t) => {
  const repo = makeRepo({
    files: {
      "go/cmd/api/main.go": "package main\n",
      "go/go.mod": "module x\n",
      "py/manage.py": "",
      "py/pyproject.toml": "",
      "rs/src/main.rs": "",
      "rs/Cargo.toml": "",
      "docker/Dockerfile": "FROM node\n",
      "docker/package.json": "{}",
      "lib/package.json": '{"name":"lib","main":"index.js"}',
    },
  });
  t.after(repo.cleanup);
  const cwd = process.cwd();
  process.chdir(repo.root);
  t.after(() => process.chdir(cwd));
  const files = execFileSync("git", ["ls-files"], { encoding: "utf8" })
    .trim()
    .split("\n");
  assert.equal(
    appEntryPoint({ dir: "go", ecosystems: ["go"] }, files),
    "go/cmd/api/main.go",
  );
  assert.equal(
    appEntryPoint({ dir: "py", ecosystems: ["python"] }, files),
    "py/manage.py",
  );
  assert.equal(
    appEntryPoint({ dir: "rs", ecosystems: ["rust"] }, files),
    "rs/src/main.rs",
  );
  assert.equal(
    appEntryPoint({ dir: "docker", ecosystems: ["node"] }, files),
    "docker/Dockerfile",
  );
  assert.equal(
    appEntryPoint({ dir: "lib", ecosystems: ["node"] }, files),
    null,
  );
});

test("errors-become-work: tracking plus ticket creation passes; tracking only is Partial; none Fails; libraries N/A", (t) => {
  const pass = audit(t, {
    files: {
      ...APP({ "@sentry/node": "^8" }),
      ".github/workflows/ci.yml": ISSUE_ON_FAILURE,
    },
  });
  assert.equal(pass.v("errors-become-work").status, "Pass");
  assert.equal(pass.v("errors-become-work").confidence, "candidate");
  assert.deepEqual(pass.m.error_tracking.integrations, [
    { kind: "workflow", path: ".github/workflows/ci.yml" },
  ]);

  const tf =
    'resource "sentry_issue_alert" "x" {\n  actions = [{ id = "sentry.integrations.jira.notify_action.JiraCreateTicketAction" }]\n}\n';
  assert.equal(
    st(
      t,
      { files: { ...APP({ "@sentry/node": "^8" }), "infra/alerts.tf": tf } },
      "errors-become-work",
    ),
    "Pass",
  );

  const partial = audit(t, { files: APP({ "@sentry/node": "^8" }) });
  assert.equal(partial.v("errors-become-work").status, "Partial");
  assert.match(partial.v("errors-become-work").remediation, /confirm/);
  assert.equal(st(t, { files: APP() }, "errors-become-work"), "Fail");
  assert.equal(
    st(
      t,
      { files: { "package.json": '{"name":"lib","main":"index.js"}' } },
      "errors-become-work",
    ),
    "N/A",
  );
});

test("errors-become-work: only some apps tracked rolls up to Partial", (t) => {
  const { m, v } = audit(t, {
    files: {
      "apps/web/package.json": JSON.stringify({
        scripts: { start: "next start" },
        dependencies: { "@sentry/nextjs": "^8" },
      }),
      "apps/api/package.json": JSON.stringify({ scripts: { start: "node ." } }),
      "packages/lib/package.json": JSON.stringify({ main: "index.js" }),
      ".github/workflows/ci.yml": ISSUE_ON_FAILURE,
    },
  });
  assert.equal(m.error_tracking.apps.filter((a) => a.entry_point).length, 2);
  assert.equal(v("errors-become-work").status, "Partial");
  assert.match(v("errors-become-work").remediation, /apps\/api/);
});

const AUDIT_JSON = "docs/ai-native-audit.json";
const cron = gha("\n  schedule:\n    - cron: '0 6 * * 1'", [
  "run: node ai-repo-readiness-audit/scripts/deterministic-report.mjs",
]);
const manual = gha("[workflow_dispatch]", [
  "run: node ai-repo-readiness-audit/scripts/deterministic-report.mjs",
]);
const twoVersions = [
  { message: "chore: audit 1", files: { [AUDIT_JSON]: '{"v":1}\n' } },
  { message: "chore: audit 2", files: { [AUDIT_JSON]: '{"v":2}\n' } },
];

test("readiness-re-run: a recurring run plus 2+ stored versions passes; a run or any stored result is Partial; neither Fails", (t) => {
  const pass = audit(t, {
    files: { ".github/workflows/readiness.yml": cron },
    commits: twoVersions,
  });
  assert.deepEqual(pass.m.readiness_runs.results, [
    { path: AUDIT_JSON, versions: 2 },
  ]);
  assert.equal(pass.v("readiness-re-run").status, "Pass");

  const caller = gha("\n  schedule:\n    - cron: '0 6 * * 1'", [
    "uses: ./.github/workflows/readiness.yml",
  ]);
  const reusable = gha("\n  workflow_call:", [
    "run: node ai-repo-readiness-audit/scripts/deterministic-report.mjs",
  ]);
  const viaCall = audit(t, {
    files: {
      ".github/workflows/weekly.yml": caller,
      ".github/workflows/readiness.yml": reusable,
    },
    commits: twoVersions,
  });
  assert.equal(viaCall.v("readiness-re-run").status, "Pass");

  const runOnly = audit(t, {
    files: { ".github/workflows/readiness.yml": cron },
  });
  assert.equal(runOnly.v("readiness-re-run").status, "Partial");
  assert.match(
    runOnly.v("readiness-re-run").remediation,
    /Commit the audit JSON/,
  );

  const storedOnly = audit(t, {
    files: { ".github/workflows/readiness.yml": manual },
    commits: twoVersions,
  });
  assert.equal(storedOnly.m.readiness_runs.runs[0].recurring, false);
  assert.equal(storedOnly.v("readiness-re-run").status, "Partial");

  assert.equal(
    st(t, { files: { [AUDIT_JSON]: "{}\n" } }, "readiness-re-run"),
    "Partial",
  );

  assert.equal(
    st(
      t,
      { files: { ".github/workflows/readiness.yml": manual } },
      "readiness-re-run",
    ),
    "Fail",
  );
});
