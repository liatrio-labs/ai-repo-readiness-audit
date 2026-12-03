import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { REPO_ROOT, makeRepo, gatherInProcess } from "./helpers.mjs";

const UTILS = join(
  REPO_ROOT,
  "ai-repo-readiness-audit/scripts/lib/detectors/utils.mjs",
);

function expandIn(cwd, text) {
  const code = `import(${JSON.stringify(UTILS)}).then((m) => process.stdout.write(m.expandTaskRefs(${JSON.stringify(text)})))`;
  return execFileSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd,
    encoding: "utf8",
  });
}

const eco = (facts, name) =>
  facts.inventory.ecosystems.detected.find((e) => e.name === name);
const runner = (facts, file, kind) =>
  facts.inventory.task_runners.find(
    (r) => r.file === file && r.runner === kind,
  );
const project = (facts, dir) =>
  facts.inventory.projects.list.find((p) => p.dir === dir);

test("python: poetry, poe, tox, Makefile, test_*.py", (t) => {
  const repo = makeRepo({
    files: {
      "pyproject.toml": [
        "[tool.poetry]",
        'name = "svc"',
        "",
        "[tool.poetry.scripts]",
        'svc = "svc.cli:main"',
        "",
        "[tool.poe.tasks]",
        'fmt = "ruff format ."',
        'check = { cmd = "mypy src", help = "type check" }',
        "",
        "[tool.poe.tasks.serve]",
        'shell = "uvicorn svc.app:app"',
        "",
        "[tool.ruff]",
        "line-length = 100",
        "",
      ].join("\n"),
      "poetry.lock": "",
      "tox.ini":
        "[tox]\nenvlist = py311\n\n[testenv]\ncommands =\n    pytest -q\n\n[testenv:lint]\ncommands = ruff check .\n",
      Makefile:
        ".PHONY: lint test\n\nlint: ## Run linters\n\truff check .\n\ntest: lint\n\t@pytest\n",
      ".pre-commit-config.yaml":
        "repos:\n  - repo: local\n    hooks:\n      - id: lint\n        entry: make lint\n        language: system\n",
      "svc/__init__.py": "",
      "svc/app.py": "app = None\n",
      "tests/test_api.py":
        "def test_user_can_login():\n    pass\n\nclass TestX:\n    def test_rejects_expired_token(self):\n        pass\n",
    },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);
  const inv = facts.inventory;

  assert.equal(inv.ecosystems.primary_language, "Python");
  const py = eco(facts, "python");
  assert.deepEqual(py.manifests, ["pyproject.toml"]);
  assert.deepEqual(py.lockfiles, ["poetry.lock"]);
  assert.equal(py.typecheck, "optional");
  assert.ok(py.dep_audit_tools.includes("pip-audit"));

  assert.equal(runner(facts, "Makefile", "make").targets.lint, "ruff check .");
  assert.deepEqual(runner(facts, "Makefile", "make").deps, { test: ["lint"] });
  const poe = runner(facts, "pyproject.toml", "poe").targets;
  assert.equal(poe.fmt, "ruff format .");
  assert.equal(poe.check, "mypy src");
  assert.equal(poe.serve, "uvicorn svc.app:app");
  assert.equal(
    runner(facts, "pyproject.toml", "pyproject-scripts").targets.svc,
    "svc.cli:main",
  );
  assert.deepEqual(runner(facts, "tox.ini", "tox").targets, {
    testenv: "pytest -q",
    lint: "ruff check .",
  });

  assert.ok(
    inv.linter_configs.some(
      (l) => l.tool === "ruff" && l.paths[0] === "pyproject.toml [tool.ruff]",
    ),
  );

  const files = facts.guardrails.tests.files;
  assert.deepEqual(files.by_ecosystem, { python: 1 });
  assert.deepEqual(
    files.names.map((n) => n.name),
    ["test_user_can_login", "test_rejects_expired_token"],
  );
  assert.equal(files.avg_name_words, 3);
  assert.deepEqual(facts.guardrails.tests.test_directories, ["tests"]);

  assert.ok(facts.guardrails.pre_commit.tools.lint.includes("ruff check"));
  assert.match(expandIn(repo.root, "make lint"), /ruff check \./);
  assert.match(expandIn(repo.root, "make test"), /pytest[\s\S]*ruff check/);
  assert.match(expandIn(repo.root, "poe check"), /mypy src/);
  assert.match(expandIn(repo.root, "tox -e lint"), /ruff check/);
});

test("go: Makefile test target and colocated _test.go", (t) => {
  const repo = makeRepo({
    files: {
      "go.mod": "module example.com/svc\n\ngo 1.22\n",
      "go.sum": "",
      "main.go": "package main\n",
      "pkg/parse/parse.go": "package parse\n",
      "pkg/parse/parse_test.go":
        "package parse\n\nfunc TestParsesEmptyInput(t *testing.T) {}\n\nfunc TestRejectsBadHeader(t *testing.T) {}\n",
      Makefile: "test:\n\tgo test ./...\n",
    },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);

  assert.equal(facts.inventory.ecosystems.primary_language, "Go");
  const go = eco(facts, "go");
  assert.equal(go.typecheck, "compiler");
  assert.deepEqual(go.lockfiles, ["go.sum"]);
  assert.ok(go.dep_audit_tools.includes("govulncheck"));
  assert.equal(runner(facts, "Makefile", "make").targets.test, "go test ./...");

  const files = facts.guardrails.tests.files;
  assert.deepEqual(files.by_ecosystem, { go: 1 });
  assert.deepEqual(files.sample_paths, ["pkg/parse/parse_test.go"]);
  assert.deepEqual(
    files.names.map((n) => n.name),
    ["TestParsesEmptyInput", "TestRejectsBadHeader"],
  );
  assert.equal(files.avg_name_words, 3);
  assert.deepEqual(facts.guardrails.tests.test_directories, []);

  assert.equal(facts.inventory.projects.suggested_monorepo, false);
});

test("java-gradle: settings.gradle include and src/test/java", (t) => {
  const repo = makeRepo({
    files: {
      "settings.gradle":
        "rootProject.name = 'shop'\ninclude 'app', ':lib:core'\n",
      "build.gradle": "",
      "app/build.gradle": "",
      "lib/core/build.gradle": "",
      "app/src/main/java/com/ex/App.java": "class App {}\n",
      "app/src/test/java/com/ex/AppTest.java":
        'class AppTest {\n  @Test\n  void returnsGreetingForKnownUser() {}\n\n  @Test @DisplayName("x") public void handlesNull() {}\n}\n',
      "config/checkstyle/checkstyle.xml": "<module/>\n",
    },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);
  const projects = facts.inventory.projects;

  const jvm = eco(facts, "jvm");
  assert.equal(jvm.typecheck, "compiler");
  assert.deepEqual(jvm.manifests, [
    "build.gradle",
    "app/build.gradle",
    "lib/core/build.gradle",
  ]);

  const gradle = projects.workspaces.find((w) => w.tool === "gradle");
  assert.deepEqual(gradle.members, ["app", "lib/core"]);
  assert.equal(gradle.kind, "build");
  assert.deepEqual(
    projects.list.map((p) => p.dir),
    [".", "app", "lib/core"],
  );
  assert.equal(projects.suggested_monorepo, false);
  assert.match(projects.suggested_monorepo_reason, /gradle multi-module build/);

  const files = facts.guardrails.tests.files;
  assert.deepEqual(files.by_ecosystem, { jvm: 1 });
  assert.deepEqual(
    files.names.map((n) => n.name),
    ["returnsGreetingForKnownUser", "handlesNull"],
  );
  assert.ok(
    facts.inventory.linter_configs.some((l) => l.tool === "checkstyle"),
  );
});

test("rust: cargo workspace, tests/*.rs, .cargo aliases", (t) => {
  const repo = makeRepo({
    files: {
      "Cargo.toml": '[workspace]\nmembers = [\n  "crates/*",\n]\n',
      "Cargo.lock": "",
      "crates/core/Cargo.toml": '[package]\nname = "core"\n',
      "crates/core/src/lib.rs": "pub fn f() {}\n",
      "crates/core/tests/parse.rs":
        "#[test]\nfn parses_nested_tables() {}\n\n#[tokio::test]\nasync fn streams_large_input() {}\n",
      "crates/cli/Cargo.toml": '[package]\nname = "cli"\n',
      "crates/cli/src/main.rs": "fn main() {}\n",
      ".cargo/config.toml":
        '[alias]\nxtask = "run --package xtask --"\nlint = ["clippy", "--", "-D", "warnings"]\n',
      "rustfmt.toml": 'edition = "2021"\n',
    },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);
  const projects = facts.inventory.projects;

  assert.equal(facts.inventory.ecosystems.primary_language, "Rust");
  assert.equal(eco(facts, "rust").typecheck, "compiler");
  const ws = projects.workspaces.find((w) => w.tool === "cargo-workspace");
  assert.deepEqual(ws.members, ["crates/*"]);
  assert.equal(ws.matched_projects, 2);
  assert.equal(projects.suggested_monorepo, true);
  assert.ok(project(facts, "crates/core").workspace_member);

  const aliases = runner(facts, ".cargo/config.toml", "cargo").targets;
  assert.equal(aliases.lint, "cargo clippy -- -D warnings");
  assert.equal(aliases.xtask, "cargo run --package xtask --");
  assert.match(
    expandIn(repo.root, "cargo lint"),
    /cargo clippy -- -D warnings/,
  );

  const files = facts.guardrails.tests.files;
  assert.deepEqual(files.by_ecosystem, { rust: 1 });
  assert.deepEqual(
    files.names.map((n) => n.name),
    ["parses_nested_tables", "streams_large_input"],
  );
  assert.ok(facts.inventory.linter_configs.some((l) => l.tool === "rustfmt"));
});

test("pnpm workspace monorepo with per-package AGENTS.md", (t) => {
  const repo = makeRepo({
    files: {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        scripts: { lint: "eslint ." },
      }),
      "pnpm-lock.yaml": "",
      "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n",
      "eslint.config.js": "export default [];\n",
      "packages/a/package.json": JSON.stringify({
        name: "a",
        scripts: { test: "vitest run" },
      }),
      "packages/a/AGENTS.md": "# a\n",
      "packages/a/examples/demo/package.json": JSON.stringify({ name: "demo" }),
      "packages/b/package.json": JSON.stringify({ name: "b" }),
      "packages/b/src/view.test.ts":
        "it('renders the empty state', () => {});\ntest(\"handles errors\", () => {});\n",
      ".cursor/rules/style.mdc": "x\n",
      ".github/copilot-instructions.md": "x\n",
    },
    symlinks: { "packages/a/CLAUDE.md": "AGENTS.md" },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);
  const projects = facts.inventory.projects;

  assert.deepEqual(
    projects.list.map((p) => p.dir),
    [".", "packages/a", "packages/b"],
  );
  assert.equal(projects.folded_markers, 1);
  assert.equal(projects.suggested_monorepo, true);
  assert.match(projects.suggested_monorepo_reason, /pnpm-workspace\.yaml/);
  assert.deepEqual(projects.workspaces[0].members, ["packages/*"]);

  const a = project(facts, "packages/a");
  assert.equal(a.workspace_member, true);
  assert.deepEqual(a.agents_md, {
    exists: true,
    actual_name: "AGENTS.md",
    canonical_casing: true,
  });
  assert.equal(a.claude_md.is_symlink, true);
  assert.equal(a.claude_md.points_to_agents_md, true);
  assert.equal(project(facts, "packages/b").agents_md.exists, false);
  assert.equal(projects.with_agents_md, 1);
  assert.equal(projects.with_claude_symlink, 1);

  assert.equal(
    runner(facts, "packages/a/package.json", "npm").targets.test,
    "vitest run",
  );
  assert.deepEqual(eco(facts, "node").lockfiles, ["pnpm-lock.yaml"]);
  assert.ok(facts.inventory.linter_configs.some((l) => l.tool === "eslint"));
  assert.deepEqual(facts.inventory.harness_files.suggested_harnesses.sort(), [
    "claude-code",
    "copilot",
    "cursor",
  ]);

  const files = facts.guardrails.tests.files;
  assert.deepEqual(files.by_ecosystem, { node: 1 });
  assert.deepEqual(
    files.names.map((n) => n.name),
    ["renders the empty state", "handles errors"],
  );
});

test("task runners: justfile, Taskfile, mise.toml", (t) => {
  const repo = makeRepo({
    files: {
      justfile: [
        'set shell := ["bash", "-c"]',
        'version := "1"',
        "alias t := test",
        "",
        "# run everything",
        "ci: lint test",
        "",
        "lint:",
        "    golangci-lint run",
        "",
        'test filter="":',
        "    @go test ./... -run {{filter}}",
        "",
      ].join("\n"),
      "Taskfile.yml": [
        "version: '3'",
        "",
        "tasks:",
        "  fmt: gofmt -w .",
        "  build:",
        "    deps: [fmt]",
        "    cmds:",
        "      - go build ./...",
        "  release:",
        "    cmds:",
        "      - task: build",
        "      - goreleaser release",
        "",
      ].join("\n"),
      "mise.toml": [
        "[tools]",
        'go = "1.22"',
        "",
        "[tasks]",
        'vet = "go vet ./..."',
        'check = { run = "staticcheck ./...", depends = ["vet"] }',
        "",
        '[tasks."test:unit"]',
        'run = ["go test ./...", "echo done"]',
        "",
      ].join("\n"),
      "go.mod": "module x\n",
    },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);

  const just = runner(facts, "justfile", "just");
  assert.deepEqual(Object.keys(just.targets).sort(), [
    "ci",
    "lint",
    "t",
    "test",
  ]);
  assert.equal(just.targets.lint, "golangci-lint run");
  assert.equal(just.targets.test, "go test ./... -run {{filter}}");
  assert.deepEqual(just.deps, { t: ["test"], ci: ["lint", "test"] });

  const task = runner(facts, "Taskfile.yml", "task");
  assert.equal(task.targets.fmt, "gofmt -w .");
  assert.match(task.targets.build, /go build \.\/\.\.\./);
  assert.deepEqual(task.deps, { build: ["fmt"], release: ["build"] });

  const mise = runner(facts, "mise.toml", "mise");
  assert.deepEqual(mise.targets, {
    vet: "go vet ./...",
    check: "staticcheck ./...",
    "test:unit": "go test ./...\necho done",
  });
  assert.deepEqual(mise.deps, { check: ["vet"] });

  const ci = expandIn(repo.root, "just ci");
  assert.match(ci, /golangci-lint run/);
  assert.match(ci, /go test \.\/\.\.\./);
  assert.match(expandIn(repo.root, "task release"), /gofmt -w \./);
  assert.match(expandIn(repo.root, "mise run check"), /go vet/);
  assert.equal(
    expandIn(repo.root, "make sure tests pass"),
    "make sure tests pass",
  );

  for (const ref of ["just ci", "task release", "mise run test:unit"]) {
    const appended = expandIn(repo.root, ref).split("\n").slice(1);
    assert.ok(appended.length > 1, ref);
    for (const line of appended)
      assert.match(line, /^# (expanded |lint-staged: )/, `${ref}: ${line}`);
  }
});

test("inventory is emitted on every audit", (t) => {
  const repo = makeRepo({ files: { "go.mod": "module x\n" } });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);
  assert.equal(facts.inventory.ecosystems.detected[0].name, "go");
});

test("package-manager built-ins are not read as package.json scripts", (t) => {
  const names = [
    "ci",
    "install",
    "i",
    "add",
    "audit",
    "test",
    "lint",
    "build",
    "x",
    "start",
    "deploy",
  ];
  const scripts = Object.fromEntries(names.map((n) => [n, `script-${n}`]));
  const repo = makeRepo({
    files: { "package.json": JSON.stringify({ name: "x", scripts }) },
  });
  t.after(repo.cleanup);
  const runs = (cmd) =>
    [...expandIn(repo.root, cmd).matchAll(/# expanded npm script (\S+):/g)].map(
      (m) => m[1],
    );
  const cases = {
    "npm ci": [],
    "npm install": [],
    "npm i": [],
    "npm audit": [],
    "npm x": [],
    "npm test": ["test"],
    "npm t": ["test"],
    "npm start": ["start"],
    "npm run lint": ["lint"],
    "npm run ci": ["ci"],
    "npm run-script lint": ["lint"],
    "npm cit": ["test"],
    "npm install-ci-test": ["test"],
    "npm it": ["test"],
    "npm install-test": ["test"],
    "yarn lint": ["lint"],
    "yarn add x": [],
    "yarn install": [],
    "yarn ci": ["ci"],
    "pnpm build": ["build"],
    "pnpm install": [],
    "pnpm i": [],
    "pnpm audit": [],
    "pnpm run install": ["install"],
    "pnpm deploy": [],
    "bun run x": ["x"],
    "bun x": [],
    "bun test": [],
    "bun lint": ["lint"],
  };
  for (const [cmd, want] of Object.entries(cases))
    assert.deepEqual(runs(cmd), want, cmd);
});

test("CI that only runs npm ci gets no lint or test credit from a script named ci", (t) => {
  const repo = makeRepo({
    files: {
      "package.json": JSON.stringify({
        name: "x",
        scripts: {
          ci: "npm run lint && npm test",
          lint: "eslint .",
          test: "jest",
        },
      }),
      ".github/workflows/ci.yml":
        "name: ci\non: [pull_request]\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm ci\n",
      "index.js": "module.exports = 1;\n",
    },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root, [
    "--harnesses",
    "claude-code",
    "--monorepo",
    "no",
  ]);
  const ci = facts.guardrails.ci_workflows;
  assert.equal(ci.detected, true);
  assert.deepEqual(ci.tools.lint, []);
  assert.deepEqual(ci.tools.test, []);
  assert.equal(facts.verdicts["readable-test-cases"].status, "Fail");
});

function monorepoHint(t, files) {
  const repo = makeRepo({ files });
  t.after(repo.cleanup);
  return gatherInProcess(repo.root).inventory.projects;
}

test("the monorepo hint ignores example, sample and demo dirs", (t) => {
  const hint = (files) => monorepoHint(t, files);
  const examples = { "build.zig": "", "src/main.zig": "" };
  for (const n of ["a", "b", "c", "d"]) examples[`example/${n}/build.zig`] = "";
  examples["docs/samples/x/build.zig"] = "";
  const ghostty = hint(examples);
  assert.equal(ghostty.suggested_monorepo, false);
  assert.equal(
    ghostty.suggested_monorepo_reason,
    "no project roots below the repo root (5 under example/, docs/samples/ not counted)",
  );

  const one = hint({ ...examples, "tools/gen/build.zig": "" });
  assert.equal(
    one.suggested_monorepo_reason,
    "one project root outside the repo root (5 under example/, docs/samples/ not counted)",
  );
  assert.equal(
    hint({ "build.zig": "", "tools/gen/build.zig": "" })
      .suggested_monorepo_reason,
    "one project root outside the repo root",
  );
});

test("the monorepo hint treats a single root .sln as one product", (t) => {
  const hint = (files) => monorepoHint(t, files);

  const sln = hint({
    "App.sln":
      'Project("{X}") = "Api", "Api\\Api.csproj", "{1}"\nProject("{X}") = "Runtime", "Runtime\\Runtime.csproj", "{2}"\n',
    "Api/Api.csproj": "<Project/>\n",
    "Runtime/Runtime.csproj": "<Project/>\n",
    "Client/Client.csproj": "<Project/>\n",
    "app-ui/package.json": JSON.stringify({ name: "ui" }),
  });
  assert.equal(sln.suggested_monorepo, false);
  assert.match(
    sln.suggested_monorepo_reason,
    /App\.sln is the repo's only solution/,
  );
});

test("the monorepo hint stays true for per-service solutions and declared workspaces", (t) => {
  const hint = (files) => monorepoHint(t, files);

  const sdk = hint({
    "sdk/storage/Storage.sln": 'Project("{X}") = "S", "src\\S.csproj", "{1}"\n',
    "sdk/storage/src/S.csproj": "<Project/>\n",
    "sdk/storage/samples/Demo/Demo.csproj": "<Project/>\n",
    "sdk/keyvault/KeyVault.sln":
      'Project("{X}") = "K", "src\\K.csproj", "{1}"\n',
    "sdk/keyvault/src/K.csproj": "<Project/>\n",
    "sdk/core/src/C.csproj": "<Project/>\n",
    "sdk/identity/src/I.csproj": "<Project/>\n",
  });
  assert.equal(sdk.suggested_monorepo, true, sdk.suggested_monorepo_reason);

  const ws = hint({
    "package.json": JSON.stringify({
      name: "root",
      private: true,
      workspaces: ["code/*", "examples/*"],
    }),
    "code/core/package.json": JSON.stringify({ name: "core" }),
    "code/cli/package.json": JSON.stringify({ name: "cli" }),
    "examples/react/package.json": JSON.stringify({ name: "ex" }),
  });
  assert.equal(ws.suggested_monorepo, true);
});

test("commands that switch directory resolve against that directory's task runner", (t) => {
  const repo = makeRepo({
    files: {
      "package.json": JSON.stringify({
        name: "root",
        workspaces: ["web", "api"],
        scripts: { lint: "cd web && yarn lint", test: "echo root-test" },
      }),
      "web/package.json": JSON.stringify({
        name: "web",
        scripts: { lint: "eslint ." },
      }),
      "api/package.json": JSON.stringify({
        name: "api",
        scripts: { test: "vitest" },
      }),
      "backend/Makefile": "test:\n\tgo test ./...\n",
      "backend/main.go": "package main\n",
    },
  });
  t.after(repo.cleanup);
  assert.match(
    expandIn(repo.root, "npm run lint"),
    /# expanded npm script lint in web: eslint \./,
  );
  assert.match(
    expandIn(repo.root, "npm --prefix api test"),
    /# expanded npm script test in api: vitest/,
  );
  assert.doesNotMatch(
    expandIn(repo.root, "npm --prefix api test"),
    /root-test/,
  );
  assert.match(
    expandIn(repo.root, "make -C backend test"),
    /# expanded make target test in backend: go test \.\/\.\.\./,
  );
  assert.equal(
    expandIn(repo.root, "cd ../elsewhere && yarn lint"),
    "cd ../elsewhere && yarn lint",
  );
  assert.match(
    expandIn(repo.root, 'cd "$GITHUB_WORKSPACE" && npm test'),
    /# expanded npm script test: echo root-test/,
  );
  assert.match(
    expandIn(repo.root, "cd $CI_PROJECT_DIR && npm run lint"),
    /# expanded npm script lint: cd web && yarn lint/,
  );
  assert.match(
    expandIn(repo.root, "cd /tmp && npm test"),
    /# expanded npm script test: echo root-test/,
  );
});

test("nx and turbo targets expand to each workspace package's script", (t) => {
  const repo = makeRepo({
    files: {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
      }),
      "packages/a/package.json": JSON.stringify({
        name: "a",
        scripts: { lint: "eslint src", test: "jest" },
      }),
      "packages/b/package.json": JSON.stringify({
        name: "b",
        scripts: { lint: "biome check ." },
      }),
      "packages/c/package.json": JSON.stringify({ name: "c" }),
      "packages/c/project.json": JSON.stringify({
        name: "c",
        targets: {
          lint: { executor: "@nx/eslint:lint" },
          e2e: { options: { command: "playwright test" } },
        },
      }),
    },
  });
  t.after(repo.cleanup);
  const many = expandIn(repo.root, "npx nx run-many -t lint");
  assert.match(many, /npm script lint in packages\/a: eslint src/);
  assert.match(many, /npm script lint in packages\/b: biome check \./);
  assert.match(many, /nx target lint in packages\/c: @nx\/eslint:lint/);
  assert.match(
    expandIn(repo.root, "turbo run test"),
    /npm script test in packages\/a: jest/,
  );
  assert.match(
    expandIn(repo.root, "nx run c:e2e"),
    /nx target e2e in packages\/c: playwright test/,
  );
  assert.equal(expandIn(repo.root, "turbo prune web"), "turbo prune web");
});

test("turbo tasks are found around flags, before or after run", (t) => {
  const repo = makeRepo({
    files: {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
      }),
      "packages/web/package.json": JSON.stringify({
        name: "web",
        scripts: { test: "vitest run", lint: "eslint ." },
      }),
    },
  });
  t.after(repo.cleanup);
  for (const cmd of [
    "turbo run --filter=web test",
    "turbo --filter=web run test",
    "turbo test --filter=web",
    "turbo run -F web test",
    "turbo run test --concurrency 2 -- --watch",
  ]) {
    assert.match(
      expandIn(repo.root, cmd),
      /npm script test in packages\/web: vitest run/,
      cmd,
    );
    assert.doesNotMatch(
      expandIn(repo.root, cmd),
      /script (web|2|--watch) /,
      cmd,
    );
  }
  assert.equal(
    expandIn(repo.root, "turbo --filter=web prune web"),
    "turbo --filter=web prune web",
  );
});

test("nx and turbo fan out to JS packages, not other ecosystems' roots", (t) => {
  const files = {
    "package.json": JSON.stringify({ name: "root", private: true }),
  };
  for (let i = 1; i <= 25; i++)
    files[`g${String(i).padStart(2, "0")}/go.mod`] =
      `module example.com/g${i}\n\ngo 1.22\n`;
  files["web/app/package.json"] = JSON.stringify({
    name: "app",
    scripts: { lint: "eslint src" },
  });
  files["web/ui/package.json"] = JSON.stringify({
    name: "ui",
    scripts: { lint: "biome check ." },
  });
  const repo = makeRepo({ files });
  t.after(repo.cleanup);
  const out = expandIn(repo.root, "turbo run lint");
  assert.match(out, /npm script lint in web\/app: eslint src/);
  assert.match(out, /npm script lint in web\/ui: biome check \./);
});

test("stripXmlComments drops every comment, nested-looking and unclosed ones included", async () => {
  const { stripXmlComments } = await import(
    join(
      REPO_ROOT,
      "ai-repo-readiness-audit/scripts/lib/detectors/inventory.mjs",
    )
  );
  assert.equal(stripXmlComments("a<!-- x -->b<!--y-->c"), "abc");
  assert.equal(stripXmlComments("a<!-- <!-- x --> b -->c"), "a b -->c");
  assert.equal(stripXmlComments("<!<!--- x --->-- y --> z"), " z");
  assert.equal(
    stripXmlComments("<!<!-- x -->-- <IsTestProject>true</IsTestProject>"),
    "",
  );
  assert.equal(
    stripXmlComments("a<!-- <IsTestProject>true</IsTestProject>"),
    "a",
  );
  assert.equal(stripXmlComments("no comments"), "no comments");
  for (const s of ["<!<!-- -->-- x", "<<!-- -->!--", "<!-<!-- -->- -->"])
    assert.ok(!stripXmlComments(s).includes("<!--"), s);
});

test("workspace detectors: lerna, rush, go.work, uv, and maven modules", (t) => {
  const repo = makeRepo({
    files: {
      "lerna.json": JSON.stringify({ packages: ["pkgs/*"] }),
      "rush.json": JSON.stringify({
        projects: [
          { projectFolder: "apps/web" },
          { projectFolder: "apps/api" },
        ],
      }),
      "go.work": "go 1.22\n\nuse (\n  ./svc\n  ./lib\n)\n\nuse ./tools\n",
      "svc/go.mod": "module example.com/svc\n",
      "lib/go.mod": "module example.com/lib\n",
      "tools/go.mod": "module example.com/tools\n",
      "pyproject.toml": [
        "[tool.uv.workspace]",
        'members = ["packages/*"]',
        "",
      ].join("\n"),
      "packages/core/pyproject.toml": '[project]\nname = "core"\n',
      "pom.xml":
        "<project><modules><module>api</module><module>worker/</module></modules></project>\n",
      "api/pom.xml": "<project/>\n",
      "worker/pom.xml": "<project/>\n",
    },
  });
  t.after(repo.cleanup);
  const { workspaces } = gatherInProcess(repo.root).inventory.projects;
  const byTool = Object.fromEntries(workspaces.map((w) => [w.tool, w]));
  assert.deepEqual(byTool.lerna.members, ["pkgs/*"]);
  assert.deepEqual(byTool.rush.members, ["apps/web", "apps/api"]);
  assert.deepEqual(byTool["go-work"].members.sort(), ["lib", "svc", "tools"]);
  assert.deepEqual(byTool["uv-workspace"].members, ["packages/*"]);
  assert.deepEqual(byTool.maven.members, ["api", "worker"]);
});

test("test-file ecosystems: cpp, bats, and terraform tftest", (t) => {
  const repo = makeRepo({
    files: {
      "CMakeLists.txt": "project(x)\n",
      "tests/math_unittest.cpp": "TEST(Math, Adds) {}\n",
      "scripts/smoke.bats": '@test "boots" { true; }\n',
      "infra/network.tftest.hcl": 'run "ok" {}\n',
    },
  });
  t.after(repo.cleanup);
  const files = gatherInProcess(repo.root).guardrails.tests.files;
  assert.equal(files.by_ecosystem.cpp, 1);
  assert.equal(files.by_ecosystem.shell, 1);
  assert.equal(files.by_ecosystem.terraform, 1);
});

test("testFileEcosystem ignores Object.prototype extension names", async () => {
  const { testFileEcosystem } = await import(
    join(
      REPO_ROOT,
      "ai-repo-readiness-audit/scripts/lib/detectors/inventory.mjs",
    )
  );
  assert.equal(testFileEcosystem("notes.hasOwnProperty"), null);
  assert.equal(testFileEcosystem("notes.toString"), null);
  assert.equal(testFileEcosystem("notes.constructor"), null);
});

test("task parsers: hatch envs, object scripts, and Taskfile deps blocks", (t) => {
  const repo = makeRepo({
    files: {
      "pyproject.toml": [
        "[tool.hatch.envs.default.scripts]",
        'cov = "pytest --cov"',
        "",
        "[tool.hatch.envs.lint.scripts]",
        'style = "ruff check ."',
        "",
      ].join("\n"),
      "package.json": JSON.stringify({
        name: "x",
        scripts: {
          plain: "echo hi",
          fancy: { command: "eslint .", dependencies: ["plain"] },
          listed: ["echo a", "echo b"],
        },
      }),
      "Taskfile.yml": [
        "version: '3'",
        "",
        "tasks:",
        "  prep:",
        "    cmds:",
        "      - echo prep",
        "  build:",
        "    deps:",
        "      - prep",
        "    cmds:",
        "      - go build ./...",
        "",
      ].join("\n"),
      "go.mod": "module x\n",
    },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);
  const hatch = runner(facts, "pyproject.toml", "hatch").targets;
  assert.equal(hatch.cov, "pytest --cov");
  assert.equal(hatch["lint:style"], "ruff check .");
  const npm = runner(facts, "package.json", "npm");
  assert.equal(npm.targets.fancy, "eslint .");
  assert.equal(npm.targets.listed, "echo a\necho b");
  assert.deepEqual(npm.deps, { fancy: ["plain"] });
  assert.deepEqual(runner(facts, "Taskfile.yml", "task").deps, {
    build: ["prep"],
  });
});
