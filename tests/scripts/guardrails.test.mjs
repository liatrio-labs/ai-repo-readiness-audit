import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { lib, makeRepo, gatherInProcess } from "./helpers.mjs";

const g = await lib("detectors/guardrails");

const START = process.cwd();
function inDir(t, files) {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-guardrails-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  process.chdir(dir);
  t.after(() => {
    process.chdir(START);
    rmSync(dir, { recursive: true, force: true });
  });
}
function guardrails(t, files, args = []) {
  const repo = makeRepo({ files });
  t.after(repo.cleanup);
  return gatherInProcess(repo.root, args).guardrails;
}

test("each TOOL_PATTERNS category has a positive and a negative case", () => {
  const cases = {
    lint: ["npx eslint src", "echo blink and lintel"],
    format: ["npx prettier --check .", "cat prettier.config.js"],
    typecheck: ["npx tsc --noEmit", "echo tscript"],
    test: ["pytest -q", "cat pytest.ini"],
  };
  for (const [cat, [yes, no]] of Object.entries(cases)) {
    assert.ok(g.classifyTools(yes)[cat].length > 0, `${cat}: ${yes}`);
    assert.deepEqual(g.classifyTools(no)[cat], [], `${cat}: ${no}`);
  }
  assert.deepEqual(Object.keys(g.TOOL_PATTERNS), Object.keys(cases));
});

test("compilePatterns matches whole words, spans spaces and tabs, and skips file names", () => {
  const { tools } = g.compilePatterns({
    tools: ["black", "go test", "golangci-lint"],
  });
  const hit = (name, text) =>
    new RegExp(tools.find((e) => e.name === name).re.source, "i").test(text);
  assert.equal(hit("black", "black ."), true);
  assert.equal(hit("black", "blackduck scan"), false);
  assert.equal(hit("black", "use pyblack ."), false);
  assert.equal(hit("black", "cat black.toml"), false);
  assert.equal(hit("go test", "go\ttest ./..."), true);
  assert.equal(
    hit("golangci-lint", "uses: golangci/golangci-lint-action@v6"),
    true,
  );
});

test("stripCommentLines drops # and // lines but keeps expansion lines", () => {
  const text =
    "# eslint is off\n// prettier too\nrun: pytest\n# expanded npm script lint: eslint .\n# lint-staged: prettier";
  assert.equal(
    g.stripCommentLines(text),
    "run: pytest\n# expanded npm script lint: eslint .\n# lint-staged: prettier",
  );
});

test("matchPatterns drops a hit that a longer hit from another category covers", () => {
  const compiled = g.compilePatterns(g.TOOL_PATTERNS);
  const out = g.matchPatterns("ruff format . && ruff check .", compiled);
  assert.deepEqual(out.format, ["ruff format"]);
  assert.deepEqual(out.lint, ["ruff check", "ruff"]);
  assert.deepEqual(g.matchPatterns("ruff format .", compiled).lint, []);
  assert.deepEqual(g.matchPatterns("", compiled), {
    lint: [],
    format: [],
    typecheck: [],
    test: [],
  });
});

test("classifyCompile names compiled ecosystems and drops empty ones", () => {
  assert.deepEqual(g.classifyCompile("go vet ./... && cargo check"), {
    go: ["go vet"],
    rust: ["cargo check"],
  });
  assert.deepEqual(g.classifyCompile("npm test"), {});
});

test("mergeTools unions categories without duplicates and skips missing results", () => {
  const merged = g.mergeTools({ lint: ["eslint"], test: ["jest"] }, null, {
    lint: ["eslint", "ruff"],
    format: ["black"],
  });
  assert.deepEqual(merged, {
    lint: ["eslint", "ruff"],
    format: ["black"],
    typecheck: [],
    test: ["jest"],
  });
});

test("hooksPathValues reads every core.hooksPath value, normalised", () => {
  const text =
    'git config core.hooksPath ./.githooks/\n"prepare": "git config core.hooksPath \'scripts/git-hooks\'"\ngit config core.hooksPath=tools/hooks';
  assert.deepEqual(g.hooksPathValues(text), [
    ".githooks",
    "scripts/git-hooks",
    "tools/hooks",
  ]);
  assert.deepEqual(g.hooksPathValues(null), []);
});

test("splitHookFiles puts pre-push files on the push side; readHookFiles joins them", (t) => {
  inDir(t, {
    ".husky/pre-commit": "npx lint-staged\n",
    ".husky/pre-push": "npm test\n",
  });
  const split = g.splitHookFiles([".husky/pre-commit", ".husky/pre-push"]);
  assert.match(split.commit, /lint-staged/);
  assert.doesNotMatch(split.commit, /npm test/);
  assert.match(split.push, /npm test/);
  assert.equal(
    g.readHookFiles([".husky/pre-commit", ".husky/missing"]),
    "npx lint-staged\n\n",
  );
});

test("gitHookDirs adds config hook paths (a file stands for its dir) or replaces the built-ins", (t) => {
  inDir(t, { "ops/hooks/pre-commit": "#!/bin/sh\n" });
  const builtIn = g.gitHookDirs(undefined);
  assert.deepEqual(
    builtIn.map((d) => d.dir),
    g.GIT_HOOK_DIRS,
  );
  assert.ok(builtIn.every((d) => d.source === "built-in"));
  const extended = g.gitHookDirs({ paths: ["ops/hooks/pre-commit"] });
  assert.deepEqual(extended.at(-1), { dir: "ops/hooks", source: "config" });
  assert.equal(extended.length, g.GIT_HOOK_DIRS.length + 1);
  assert.deepEqual(g.gitHookDirs({ paths: ["ops/hooks"], replace: true }), [
    { dir: "ops/hooks", source: "config" },
  ]);
});

test("each pre-commit framework is detected with its tools", (t) => {
  const cases = [
    [
      {
        ".pre-commit-config.yaml":
          "repos:\n  - repo: local\n    hooks:\n      - id: ruff\n        entry: ruff check\n",
      },
      "pre-commit",
      ".pre-commit-config.yaml",
      "lint",
    ],
    [
      {
        "lefthook.yml":
          "pre-commit:\n  commands:\n    fmt:\n      run: npx prettier --check .\n",
      },
      "lefthook",
      "lefthook.yml",
      "format",
    ],
    [
      { ".husky/pre-commit": "npx tsc --noEmit\n" },
      "husky",
      ".husky/",
      "typecheck",
    ],
    [
      {
        "captainhook.json": JSON.stringify({
          "pre-commit": { actions: [{ action: "vendor/bin/phpunit" }] },
        }),
      },
      "captainhook",
      "captainhook.json",
      "test",
    ],
    [
      {
        ".overcommit.yml": "PreCommit:\n  RuboCop:\n    command: ['rubocop']\n",
      },
      "overcommit",
      ".overcommit.yml",
      "lint",
    ],
  ];
  for (const [files, name, path, cat] of cases) {
    const pc = guardrails(t, files).pre_commit;
    const fw = pc.frameworks.find((f) => f.name === name);
    assert.ok(fw, name);
    assert.equal(fw.config_path, path);
    assert.ok(fw.tools[cat].length > 0, `${name} ${cat}`);
    assert.equal(pc.detected, true);
  }
});

test("package.json hook blocks are frameworks of their own, read with the scripts", (t) => {
  const pc = guardrails(t, {
    "package.json": JSON.stringify({
      name: "x",
      scripts: { lint: "eslint .", test: "jest" },
      "simple-git-hooks": { "pre-commit": "npm run lint" },
      "lint-staged": { "*.js": "prettier --write" },
      husky: { hooks: { "pre-push": "npm test" } },
      "pre-commit": ["lint"],
    }),
  }).pre_commit;
  assert.deepEqual(
    pc.frameworks.map((f) => [f.name, f.config_path]),
    [
      ["simple-git-hooks", "package.json"],
      ["lint-staged", "package.json"],
      ["husky (package.json)", "package.json"],
      ["pre-commit (npm)", "package.json"],
    ],
  );
  assert.ok(pc.tools.format.includes("prettier"));
  assert.ok(pc.tools.lint.includes("eslint"));
});

test("a hook that runs lint-staged reads the lint-staged config file (expandHookText)", (t) => {
  const pc = guardrails(t, {
    ".husky/pre-commit": "npx lint-staged\n",
    ".lintstagedrc.json": JSON.stringify({
      "*.ts": ["eslint --fix", "prettier --write"],
    }),
  }).pre_commit;
  assert.deepEqual(
    [pc.tools.lint, pc.tools.format],
    [["eslint"], ["prettier"]],
  );
  const without = guardrails(t, {
    ".husky/pre-commit": "npx lint-staged\n",
  }).pre_commit;
  assert.deepEqual([without.tools.lint, without.tools.format], [[], []]);
});

test("a malformed package.json adds no framework", (t) => {
  assert.equal(
    guardrails(t, { "package.json": "{ not json" }).pre_commit.detected,
    false,
  );
});

const CANONICAL = [
  [".gitlab-ci.yml", "gitlab-ci"],
  [".circleci/config.yml", "circleci"],
  [".circleci/config.yaml", "circleci"],
  ["azure-pipelines.yml", "azure-pipelines"],
  ["azure-pipelines.yaml", "azure-pipelines"],
  ["Jenkinsfile", "jenkins"],
  ["bitbucket-pipelines.yml", "bitbucket-pipelines"],
  [".drone.yml", "drone"],
  [".woodpecker.yml", "woodpecker"],
  [".woodpecker.yaml", "woodpecker"],
];

test("each canonical CI path is found with its provider", (t) => {
  assert.deepEqual(g.CANONICAL_CI_PATHS, CANONICAL);
  for (const [path, provider] of CANONICAL) {
    const ci = guardrails(t, {
      [path]: "steps:\n  - run: npm test\n",
    }).ci_workflows;
    const hit = ci.other_provider_files.find((w) => w.path === path);
    assert.ok(hit, path);
    assert.deepEqual(
      [hit.provider, hit.discovery],
      [provider, "canonical"],
      path,
    );
  }
  const gh = guardrails(t, {
    ".github/workflows/ci.yml":
      "on: push\njobs:\n  t:\n    runs-on: x\n    steps:\n      - run: npm test\n",
    ".github/workflows/README.md": "x",
  }).ci_workflows;
  assert.deepEqual(
    gh.workflows.map((w) => [w.path, w.provider, w.discovery]),
    [[".github/workflows/ci.yml", "github-actions", "canonical"]],
  );
  assert.equal(gh.github_actions_workflow_count, 1);
  assert.deepEqual(gh.tools.test, ["npm test"]);
});

test("non-canonical CI: filename patterns and content-sniffed YAML in hint dirs", (t) => {
  const ci = guardrails(t, {
    "Jenkinsfile.release":
      "pipeline { stages { stage('t') { steps { sh 'make test' } } } }\n",
    "azure-pipelines-ci.yml": "trigger: [main]\nsteps:\n  - script: npm test\n",
    "eng/pipelines/build.yml":
      "trigger: none\nstages:\n  - stage: build\n    jobs:\n      - job: b\n        steps:\n          - script: dotnet test\n",
    "ci/tekton.yaml": "apiVersion: tekton.dev/v1\nkind: Pipeline\n",
    "ci/values.yaml": "replicas: 2\nimage: app\n",
    "pipelines/gha.yml": "on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n",
  }).ci_workflows;
  const found = Object.fromEntries(
    ci.other_provider_files.map((w) => [w.path, [w.provider, w.discovery]]),
  );
  assert.deepEqual(found["Jenkinsfile.release"], [
    "jenkins",
    "filename-pattern",
  ]);
  assert.deepEqual(found["azure-pipelines-ci.yml"], [
    "azure-pipelines",
    "filename-pattern",
  ]);
  assert.deepEqual(found["eng/pipelines/build.yml"], [
    "azure-pipelines",
    "content-sniff",
  ]);
  assert.deepEqual(found["ci/tekton.yaml"], ["tekton", "content-sniff"]);
  assert.deepEqual(found["pipelines/gha.yml"], [
    "github-actions",
    "content-sniff",
  ]);
  assert.equal(found["ci/values.yaml"], undefined);
  assert.deepEqual(ci.discovery_counts, {
    canonical: 0,
    filename_pattern: 2,
    content_sniff: 3,
    config: 0,
  });
});

test("YAML outside the CI hint dirs is not sniffed", (t) => {
  const ci = guardrails(t, {
    "deploy/build.yml": "trigger: [main]\nsteps:\n  - script: npm test\n",
  }).ci_workflows;
  assert.equal(ci.detected, false);
});

test("sniffCiYaml recognises each provider's markers and nothing else", () => {
  assert.equal(g.sniffCiYaml("apiVersion: tekton.dev/v1beta1\n"), "tekton");
  assert.equal(
    g.sniffCiYaml("apiVersion: argoproj.io/v1alpha1\n"),
    "argo-workflows",
  );
  assert.equal(
    g.sniffCiYaml("on:\n  push:\njobs:\n  a:\n    runs-on: ubuntu-latest\n"),
    "github-actions",
  );
  assert.equal(
    g.sniffCiYaml("pool:\n  vmImage: ubuntu-latest\n"),
    "azure-pipelines",
  );
  assert.equal(
    g.sniffCiYaml("extends:\n  template: x.yml\n"),
    "azure-pipelines",
  );
  assert.equal(g.sniffCiYaml("trigger: none\n"), null);
  assert.equal(g.sniffCiYaml("on: push\ntrigger: x\nsteps: []\n"), null);
  assert.equal(g.sniffCiYaml("name: app\nversion: 1\n"), null);
  assert.equal(g.sniffCiYaml(""), null);
});

test("configuredCiProvider: GitHub path, then file name, then content", () => {
  assert.equal(
    g.configuredCiProvider(".github/workflows/x.yml"),
    "github-actions",
  );
  assert.equal(g.configuredCiProvider("ci/.gitlab-ci.yml"), "gitlab-ci");
  assert.equal(g.configuredCiProvider("ops/Jenkinsfile.nightly"), "jenkins");
  assert.equal(
    g.configuredCiProvider("ops/build.yml", "pool:\n  vmImage: x\n"),
    "azure-pipelines",
  );
  assert.equal(
    g.configuredCiProvider(
      "ops/jobs.yml",
      "stages: [test]\ntest:\n  stage: test\n  script:\n    - make test\n",
    ),
    "gitlab-ci",
  );
  assert.equal(
    g.configuredCiProvider("ops/build.groovy", "pipeline {\n}\n"),
    "jenkins",
  );
  assert.equal(g.configuredCiProvider("ops/notes.yml", "a: 1\n"), "unknown");
});

test("a template another CI file includes stays off the pipeline list", (t) => {
  const ci = guardrails(t, {
    "azure-pipelines.yml":
      "trigger: [main]\nextends:\n  template: eng/pipelines/templates/build.yml\n",
    "eng/pipelines/templates/build.yml":
      "trigger: none\nstages:\n  - stage: b\n    jobs:\n      - job: b\n        steps:\n          - script: npx eslint .\n",
  }).ci_workflows;
  assert.deepEqual(
    ci.other_provider_files.map((w) => w.path),
    ["azure-pipelines.yml"],
  );
  assert.deepEqual(ci.tools.lint, ["eslint"]);
});

test("Claude hooks in settings.local.json count, and malformed settings parse as nothing", (t) => {
  const ah = guardrails(t, {
    ".claude/settings.json": "{ not json",
    ".claude/settings.local.json": JSON.stringify({
      hooks: {
        PostToolUse: [
          { matcher: "*", hooks: [{ command: "npx prettier -w ." }] },
        ],
        Notification: [{ hooks: [{ command: "say hi" }] }],
      },
    }),
  }).agent_hooks;
  assert.deepEqual(ah.files, [
    {
      path: ".claude/settings.json",
      exists: true,
      parse_ok: false,
      has_hooks: false,
      hook_events: [],
      hook_count: 0,
    },
    {
      path: ".claude/settings.local.json",
      exists: true,
      parse_ok: true,
      has_hooks: true,
      hook_events: ["PostToolUse", "Notification"],
      hook_count: 2,
    },
  ]);
  assert.deepEqual(
    ah.hooks.map((h) => [h.path, h.event, h.kind]),
    [
      [".claude/settings.local.json", "PostToolUse", "edit"],
      [".claude/settings.local.json", "Notification", "other"],
    ],
  );
  assert.equal(ah.detected, true);
});

test("Gemini and aider hooks are classified", (t) => {
  const ah = guardrails(t, {
    ".gemini/settings.json": JSON.stringify({
      hooks: {
        AfterTool: [
          { matcher: "write_file", hooks: [{ command: "ruff format" }] },
        ],
        BeforeTool: [
          {
            matcher: "run_shell_command",
            hooks: [{ command: "grep -q 'git commit' && npm run lint" }],
          },
        ],
        AfterAgent: [{ hooks: [{ command: "npm test" }] }],
      },
    }),
    ".aider.conf.yml":
      "lint-cmd: ruff check\ntest-cmd: pytest\nauto-test: true\n",
  }).agent_hooks;
  assert.deepEqual(ah.by_harness.gemini.kinds, [
    "edit",
    "pre_commit",
    "end_of_turn",
  ]);
  assert.deepEqual(
    ah.hooks.filter((h) => h.harness === "aider").map((h) => h.event),
    ["lint-cmd", "test-cmd"],
  );
  assert.deepEqual([ah.files, ah.detected], [[], false]);
  const off = guardrails(t, {
    ".aider.conf.yml":
      "lint-cmd: ruff check\nauto-lint: false\ntest-cmd: pytest\n",
  }).agent_hooks;
  assert.deepEqual(off.hooks, []);
});

test("detectTests finds top-level test dirs and e2e/smoke dirs one level in", (t) => {
  const tests = guardrails(t, {
    "tests/unit/a.test.js": "",
    "tests/e2e/flow.spec.js": "",
    "tests/smoke/ping.sh": "",
    "Spec/x.rb": "",
    "cypress/e2e/a.cy.js": "",
    ".tests/x": "",
    "node_modules/test/x": "",
    "src/sum.test.ts": "",
  }).tests;
  assert.deepEqual(tests.test_directories.sort(), ["Spec", "tests"]);
  assert.deepEqual(tests.e2e_directories.sort(), ["cypress", "tests/e2e"]);
  assert.deepEqual(tests.smoke_directories, ["tests/smoke"]);
  assert.ok(tests.files.sample_paths.includes("src/sum.test.ts"));
});

test("buildGuardrails composes the detectors and a coverage matrix", (t) => {
  const gr = guardrails(t, {
    ".pre-commit-config.yaml":
      "repos:\n  - repo: local\n    hooks:\n      - id: fmt\n        entry: black .\n",
    ".github/workflows/ci.yml":
      "on: push\njobs:\n  t:\n    runs-on: x\n    steps:\n      - run: pytest\n      - run: black --check .\n",
  });
  assert.deepEqual(
    Object.keys(gr).filter((k) => k !== "lint_suppressions"),
    ["pre_commit", "ci_workflows", "agent_hooks", "tests", "coverage"],
  );
  assert.deepEqual(gr.coverage, {
    lint: { pre_commit: false, ci: false },
    format: { pre_commit: true, ci: true },
    typecheck: { pre_commit: false, ci: false },
    test: { pre_commit: false, ci: true },
  });
  assert.ok("smoke_signals" in gr.tests);
});

test("DOC_RUN_PATTERNS: a smoke command in backticks, or a way to start the app", () => {
  const { smoke, run } = g.DOC_RUN_PATTERNS;
  assert.equal(smoke.test("Run `make smoke` before merging."), true);
  assert.equal(smoke.test("We should add smoke tests someday."), false);
  for (const cmd of [
    "npm run dev",
    "pnpm start",
    "cargo run",
    "docker compose up",
    "make serve",
    "./gradlew bootRun",
    "uvicorn app:app",
  ]) {
    assert.equal(run.test(cmd), true, cmd);
  }
  for (const cmd of ["npm run build", "cargo build", "make test"])
    assert.equal(run.test(cmd), false, cmd);
});

test("agent settings, hooks, sandbox and MCP config count only when committed", (t) => {
  const server = { mcpServers: { github: { command: "gh-mcp" } } };
  const files = {
    ".claude/settings.local.json": JSON.stringify({
      hooks: {
        PostToolUse: [
          { matcher: "Edit", hooks: [{ command: "npx prettier -w ." }] },
        ],
      },
      sandbox: { enabled: true },
      permissions: { deny: ["mcp__github"] },
    }),
    ".cursor/hooks.json": JSON.stringify({
      hooks: { afterFileEdit: [{ command: "npx eslint --fix" }] },
    }),
    ".gemini/settings.json": JSON.stringify({
      ...server,
      tools: { sandbox: "docker" },
      hooks: {
        AfterTool: [
          { matcher: "write_file", hooks: [{ command: "npx prettier -w ." }] },
        ],
      },
    }),
    ".devin/hooks.json": JSON.stringify({
      hooks: { post_write_code: [{ command: "npx prettier -w ." }] },
    }),
    ".aider.conf.yml": "lint-cmd: npx eslint\n",
    ".codex/config.toml":
      'sandbox_mode = "read-only"\n\n[mcp_servers.github]\ncommand = "gh-mcp"\n',
    ".mcp.json": JSON.stringify(server),
    ".cursor/mcp.json": JSON.stringify(server),
    ".vscode/mcp.json": JSON.stringify({
      servers: { github: { command: "gh-mcp" } },
    }),
    ".claude/agents/db.md":
      "---\nname: db\nmcpServers:\n  postgres:\n    command: pg-mcp\n---\nQueries the db.\n",
    ".gemini/agents/ops/db.md":
      "---\nname: db\ntools: [mcp__postgres__query]\n---\n",
  };
  const { root, cleanup } = makeRepo({ files: { "AGENTS.md": "# Agents\n" } });
  t.after(cleanup);
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  const seen = (out) => ({
    hooks: [
      ...new Set(out.guardrails.agent_hooks.hooks.map((h) => h.path)),
    ].sort(),
    claude_settings: out.mcp.claude_settings.map((c) => c.path),
    mcp: out.mcp.settings_files.map((f) => f.path).sort(),
    agents: [
      out.mcp.agent_configs_dir_exists,
      out.mcp.agent_configs.map((a) => a.path),
    ],
    sandbox: [
      out["safe-passage"].sandbox.claude.map((c) => c.path),
      out["safe-passage"].sandbox.codex?.path ?? null,
      out["safe-passage"].sandbox.gemini?.path ?? null,
    ],
  });
  assert.deepEqual(seen(gatherInProcess(root)), {
    hooks: [],
    claude_settings: [],
    mcp: [],
    agents: [false, []],
    sandbox: [[], null, null],
  });
  for (const args of [
    ["add", "-f", "--", ...Object.keys(files)],
    ["commit", "-q", "--no-verify", "-m", "chore: share agent settings"],
  ])
    execFileSync("git", args, { cwd: root });
  assert.deepEqual(seen(gatherInProcess(root)), {
    hooks: [
      ".aider.conf.yml",
      ".claude/settings.local.json",
      ".cursor/hooks.json",
      ".devin/hooks.json",
      ".gemini/settings.json",
    ],
    claude_settings: [".claude/settings.local.json"],
    mcp: [
      ".codex/config.toml",
      ".cursor/mcp.json",
      ".gemini/settings.json",
      ".mcp.json",
      ".vscode/mcp.json",
    ],
    agents: [true, [".claude/agents/db.md", ".gemini/agents/ops/db.md"]],
    sandbox: [
      [".claude/settings.local.json"],
      ".codex/config.toml",
      ".gemini/settings.json",
    ],
  });
});
