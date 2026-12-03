import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lib, makeRepo, gatherInProcess, REPO_ROOT } from "./helpers.mjs";

const {
  classifyTools,
  classifyTaskNames,
  splitLefthook,
  splitPreCommitConfig,
} = await lib("detectors/guardrails");
const { classifySecurity, allowedToFail } = await lib("detectors/security");
const md = await lib("detectors/markdown");
const { parseCodexMcpServers, credentialKeys, describeServer } =
  await lib("detectors/mcp");
const { countGlossaryTerms, globToRe } = await lib("detectors/agents-md");
const { compilePattern, parseCodeowners, ownerMatcher } =
  await lib("detectors/owners");
const { blankComments } = await lib("detectors/comments");

const flat = (r) => Object.values(r).flat();

test("classifySecurity ignores words that merely contain a tool name", () => {
  for (const text of [
    "amend the commit",
    "we recommend pinning",
    "git commit --amend",
  ]) {
    assert.deepEqual(flat(classifySecurity(text)), [], text);
  }
  for (const text of [
    "uses: mend-scan@v1",
    "url: https://saas.mend.io/agent",
    "mend dep --update",
    "whitesource",
  ]) {
    assert.ok(classifySecurity(text).sca.length > 0, text);
  }
});

test("classifyTools does not read blackduck or blacklist as the black formatter", () => {
  assert.deepEqual(flat(classifyTools("uses: blackduck-inc/action")), []);
  assert.deepEqual(flat(classifyTools("--blacklist foo")), []);
  assert.deepEqual(classifyTools("- uses: psf/black@stable").format, ["black"]);
  assert.deepEqual(
    classifySecurity("uses: blackduck-inc/black-duck-security-scan@v2").sca,
    ["blackduck"],
  );
});

test("classifiers keep multi-segment action patterns", () => {
  assert.deepEqual(
    classifySecurity("uses: github/codeql-action/init@v3").sast,
    ["codeql", "github/codeql-action"],
  );
  assert.deepEqual(classifySecurity("uses: snyk/actions/node@master").sca, [
    "snyk/actions/node",
  ]);
  assert.deepEqual(
    classifyTools("uses: golangci/golangci-lint-action@v6").lint,
    ["golangci-lint"],
  );
  assert.deepEqual(classifyTools("npx markdownlint-cli2 '**/*.md'").lint, [
    "markdownlint",
  ]);
});

test("ambiguous test-runner patterns need the real command", () => {
  assert.deepEqual(classifyTools("brew tap foo/bar").test, []);
  assert.deepEqual(classifyTools("npx tap test/*.js").test, ["npx tap"]);
  assert.deepEqual(
    classifyTools("name: Upload JUnit results\npath: junit.xml").test,
    [],
  );
  assert.deepEqual(classifyTools("files: tox.ini").test, []);
  assert.deepEqual(classifyTools("run: tox -e py312").test, ["tox"]);
  assert.deepEqual(classifyTools("the equinox release").test, []);
  assert.deepEqual(classifyTools("run: nox -s tests").test, ["nox"]);
  assert.deepEqual(classifyTools("cargo test --doc  # doctests").test, [
    "cargo test",
  ]);
  assert.deepEqual(classifyTools("run: pnpm test").test, ["pnpm test"]);
});

test("pmd and pyre match only as whole words", () => {
  assert.deepEqual(classifyTools('--arg npmDistTag "$TAG"').lint, []);
  assert.deepEqual(classifyTools("mvn pmd:check").lint, ["pmd"]);
  assert.deepEqual(classifyTools("pyre check").typecheck, ["pyre"]);
  assert.deepEqual(classifyTools("pyrefly check").typecheck, ["pyrefly"]);
  assert.deepEqual(classifyTools("pyrex build").typecheck, []);
});

test("a longer match in another category wins (ruff format is not ruff lint)", () => {
  assert.deepEqual(classifyTools("- id: ruff-format"), {
    lint: [],
    format: ["ruff-format"],
    typecheck: [],
    test: [],
  });
  assert.deepEqual(classifyTools("ruff format ."), {
    lint: [],
    format: ["ruff format"],
    typecheck: [],
    test: [],
  });
  const both = classifyTools("- id: ruff\n- id: ruff-format");
  assert.deepEqual([both.lint, both.format], [["ruff"], ["ruff-format"]]);
});

test("comment lines are skipped but expansion lines are kept", () => {
  assert.deepEqual(
    flat(classifyTools("# run eslint and pytest later\n  // prettier too")),
    [],
  );
  assert.deepEqual(flat(classifySecurity("  # gitleaks is TODO")), []);
  assert.deepEqual(
    classifyTools("run: npm run lint\n# expanded npm script lint: eslint .")
      .lint,
    ["eslint"],
  );
});

test(".githooks wired via core.hooksPath in package.json counts as pre-commit", (t) => {
  const repo = makeRepo({
    files: {
      "package.json": JSON.stringify({
        scripts: { prepare: "git config core.hooksPath .githooks" },
      }),
      ".githooks/pre-commit":
        "#!/bin/sh\n# lint staged markdown\nnpx markdownlint-cli2 '**/*.md'\n",
      ".githooks/pre-push": "#!/bin/sh\ngitleaks protect --staged\n",
    },
  });
  t.after(repo.cleanup);
  const facts = gatherInProcess(repo.root);
  const pc = facts.guardrails.pre_commit;
  assert.equal(pc.detected, true);
  const fw = pc.frameworks.find((f) => f.name === "git-hooks-dir");
  assert.equal(fw.config_path, ".githooks/");
  assert.deepEqual(fw.hook_files, [
    ".githooks/pre-commit",
    ".githooks/pre-push",
  ]);
  assert.deepEqual(fw.wired_by, [
    { kind: "package.json", path: "package.json" },
  ]);
  assert.deepEqual(pc.tools.lint, ["markdownlint"]);
  assert.deepEqual(facts.security_gates.secrets_scanning.sources, [
    { source: "pre_commit", path: ".githooks/", tools: ["gitleaks"] },
  ]);
});

test("hook dirs wired by Makefile or git config count; unwired dirs don't", (t) => {
  const make = makeRepo({
    files: {
      Makefile: "hooks:\n\tgit config core.hooksPath scripts/git-hooks\n",
      "scripts/git-hooks/pre-commit": "#!/bin/sh\nruff check .\n",
    },
  });
  t.after(make.cleanup);
  assert.deepEqual(
    gatherInProcess(make.root).guardrails.pre_commit.frameworks.map((f) => [
      f.name,
      f.config_path,
      f.wired_by[0].kind,
    ]),
    [["git-hooks-dir", "scripts/git-hooks/", "task-runner"]],
  );

  const cfg = makeRepo({
    files: { ".git-hooks/commit-msg": "#!/bin/sh\nexit 0\n" },
  });
  t.after(cfg.cleanup);
  execFileSync("git", ["config", "core.hooksPath", ".git-hooks"], {
    cwd: cfg.root,
  });
  assert.deepEqual(
    gatherInProcess(cfg.root).guardrails.pre_commit.frameworks[0].wired_by,
    [{ kind: "git-config", path: null }],
  );

  const unwired = makeRepo({
    files: { ".githooks/pre-commit": "#!/bin/sh\neslint .\n" },
  });
  t.after(unwired.cleanup);
  const pc = gatherInProcess(unwired.root).guardrails.pre_commit;
  assert.equal(pc.detected, false);
  assert.deepEqual(pc.unwired_hook_dirs, [
    { path: ".githooks/", hook_files: [".githooks/pre-commit"] },
  ]);
});

test("overcommit and .config/lefthook.yml are detected", (t) => {
  const repo = makeRepo({
    files: {
      ".overcommit.yml": "PreCommit:\n  RuboCop:\n    enabled: true\n",
      ".config/lefthook.yml":
        "pre-commit:\n  commands:\n    fmt:\n      run: gofmt -l .\n",
    },
  });
  t.after(repo.cleanup);
  const pc = gatherInProcess(repo.root).guardrails.pre_commit;
  assert.deepEqual(pc.frameworks.map((f) => [f.name, f.config_path]).sort(), [
    ["lefthook", ".config/lefthook.yml"],
    ["overcommit", ".overcommit.yml"],
  ]);
  assert.deepEqual(pc.tools.lint, ["rubocop"]);
  assert.deepEqual(pc.tools.format, ["gofmt"]);
});

test("this repo's .githooks/pre-commit is detected", () => {
  const pc = gatherInProcess(REPO_ROOT).guardrails.pre_commit;
  assert.equal(pc.detected, true);
  const fw = pc.frameworks.find((f) => f.name === "git-hooks-dir");
  assert.deepEqual(fw.hook_files, [".githooks/pre-commit"]);
  assert.ok(fw.tools.lint.includes("markdownlint"));
});

test("VS Code mcp.json `servers` are counted (JSONC tolerated)", (t) => {
  const repo = makeRepo({
    files: {
      ".vscode/mcp.json": `{
  // VS Code uses "servers", not "mcpServers"
  "inputs": [{ "id": "gh_token", "type": "promptString", "password": true }],
  "servers": {
    "github": { "type": "http", "url": "https://api.githubcopilot.com/mcp/", "headers": { "Authorization": "Bearer \${input:gh_token}" } },
    "fs": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "\${workspaceFolder}"] },
  },
}`,
    },
  });
  t.after(repo.cleanup);
  const mcp = gatherInProcess(repo.root).mcp;
  assert.deepEqual(
    mcp.settings_files.map((f) => [
      f.path,
      f.harness,
      f.parse_ok,
      f.mcp_server_count,
    ]),
    [[".vscode/mcp.json", "vscode", true, 2]],
  );
  const gh = mcp.global_servers.find((s) => s.name === "github");
  assert.deepEqual(
    [gh.transport, gh.header_keys, gh.var_refs, gh.literal_value_keys],
    ["http", ["Authorization"], ["input:gh_token"], []],
  );
});

test(".mcp.json is Claude Code; settings.json only enables/disables", (t) => {
  const repo = makeRepo({
    files: {
      ".mcp.json": JSON.stringify({
        mcpServers: {
          github: {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-github"],
            env: { GITHUB_TOKEN: "${GITHUB_TOKEN}", LOG_LEVEL: "debug" },
          },
          sentry: { type: "http", url: "https://mcp.sentry.dev/mcp" },
        },
      }),
      ".claude/settings.json": JSON.stringify({
        enabledMcpjsonServers: ["github"],
        disabledMcpjsonServers: ["sentry"],
        permissions: {
          allow: ["Bash(npm test)", "mcp__github__get_issue"],
          deny: ["mcp__github__delete_repo"],
        },
        mcpServers: { ignored: { command: "x" } },
      }),
      ".claude/settings.local.json": JSON.stringify({
        enableAllProjectMcpServers: true,
      }),
    },
  });
  t.after(repo.cleanup);
  const mcp = gatherInProcess(repo.root).mcp;
  assert.deepEqual(
    mcp.settings_files.map((f) => [f.path, f.harness, f.mcp_server_count]),
    [[".mcp.json", "claude-code", 2]],
  );
  assert.deepEqual(
    mcp.global_servers.map((s) => s.name),
    ["github", "sentry"],
  );
  const gh = mcp.global_servers[0];
  assert.deepEqual(
    [gh.env_keys, gh.var_refs, gh.literal_value_keys],
    [["GITHUB_TOKEN", "LOG_LEVEL"], ["GITHUB_TOKEN"], ["LOG_LEVEL"]],
  );
  assert.ok(
    !JSON.stringify(mcp).includes("debug"),
    "env values must never be recorded",
  );
  const [shared, local] = mcp.claude_settings;
  assert.deepEqual(shared.enabled_mcpjson_servers, ["github"]);
  assert.deepEqual(shared.disabled_mcpjson_servers, ["sentry"]);
  assert.deepEqual(shared.mcp_permission_rules, {
    allow: ["mcp__github__get_issue"],
    deny: ["mcp__github__delete_repo"],
    ask: [],
  });
  assert.deepEqual(shared.ignored_mcp_servers, ["ignored"]);
  assert.equal(local.enable_all_project_mcp_servers, true);
});

test(".claude/agents/*.md frontmatter yields per-agent MCP servers", (t) => {
  const repo = makeRepo({
    files: {
      ".claude/agents/pr-reviewer.md":
        "---\nname: pr-reviewer\ndescription: Reviews PRs\ntools: Read, Grep, mcp__github__get_pull_request, mcp__github__create_review\n---\nBody\n",
      ".claude/agents/browser.md":
        "---\nname: browser-tester\ntools:\n  - Read\n  - mcp__playwright\nmcpServers:\n  - playwright\n  - figma\n---\n",
      ".claude/agents/general.md":
        "---\nname: general\ndescription: no tools key\n---\n",
      ".claude/agents/README.md": "# Agents\n",
    },
  });
  t.after(repo.cleanup);
  const mcp = gatherInProcess(repo.root).mcp;
  const byName = Object.fromEntries(
    mcp.agent_configs.map((a) => [a.agent_name, a]),
  );
  assert.deepEqual(byName["pr-reviewer"].mcp_servers, [
    {
      name: "github",
      command: null,
      source: "tools",
      inline: false,
      tool_entries: [
        "mcp__github__get_pull_request",
        "mcp__github__create_review",
      ],
    },
  ]);
  assert.deepEqual(
    byName["browser-tester"].mcp_servers.map((s) => [s.name, s.source]),
    [
      ["playwright", "tools+mcpServers"],
      ["figma", "mcpServers"],
    ],
  );
  assert.equal(byName.general.tools_specified, false);
  assert.equal(byName.general.mcp_server_count, 0);
  assert.equal(byName.README.parse_ok, false);
  assert.equal(mcp.global_server_count, 0);
});

test("Codex config.toml [mcp_servers.*] tables are parsed", (t) => {
  const toml = `model = "o3"

[mcp_servers.github]
command = "npx"
args = [
  "-y", # comment
  "@modelcontextprotocol/server-github",
]
env = { GITHUB_TOKEN = "ghp_secret" }

[mcp_servers."linear"]
url = "https://mcp.linear.app/mcp"
bearer_token_env_var = "LINEAR_TOKEN"
env_http_headers = { "X-Org" = "LINEAR_ORG" }

[mcp_servers.github.env]
EXTRA = "\${HOME}/x"

[profiles.fast]
command = "not-a-server"
`;
  const parsed = parseCodexMcpServers(toml);
  assert.deepEqual(
    parsed.map((s) => s.name),
    ["github", "linear"],
  );
  assert.deepEqual(parsed[0].config.args, [
    "-y",
    "@modelcontextprotocol/server-github",
  ]);

  const repo = makeRepo({ files: { ".codex/config.toml": toml } });
  t.after(repo.cleanup);
  const mcp = gatherInProcess(repo.root).mcp;
  assert.deepEqual(
    mcp.settings_files.map((f) => [f.path, f.harness, f.mcp_server_count]),
    [[".codex/config.toml", "codex", 2]],
  );
  const [gh, linear] = mcp.global_servers;
  assert.deepEqual(
    [gh.command, gh.transport, gh.env_keys, gh.var_refs, gh.literal_value_keys],
    ["npx", "stdio", ["GITHUB_TOKEN", "EXTRA"], ["HOME"], ["GITHUB_TOKEN"]],
  );
  assert.deepEqual(
    [linear.transport, linear.header_keys, linear.var_refs],
    ["http", ["X-Org"], ["LINEAR_TOKEN", "LINEAR_ORG"]],
  );
  assert.ok(
    !JSON.stringify(mcp).includes("ghp_secret"),
    "env values must never be recorded",
  );
});

test("Codex MCP servers written as dotted keys parse like tables", (t) => {
  const toml = `model = "o3"
mcp_servers.github.command = "npx"
mcp_servers.github.args = ["-y", "@modelcontextprotocol/server-github"]
mcp_servers.github.env.GITHUB_TOKEN = "ghp_secret"
mcp_servers."linear".url = "https://mcp.linear.app/mcp"

[mcp_servers]
docs.command = "uvx"
docs.args = ["docs-mcp"]

[mcp_servers.search]
url = "https://search.example/mcp"
env.SEARCH_KEY = "\${SEARCH_KEY}"

[[profiles]]
mcp_servers.fake.command = "not-a-server"
`;
  const parsed = parseCodexMcpServers(toml);
  assert.deepEqual(
    parsed.map((s) => s.name),
    ["github", "linear", "docs", "search"],
  );
  assert.deepEqual(parsed[0].config, {
    env: { GITHUB_TOKEN: "ghp_secret" },
    http_headers: {},
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-github"],
  });
  assert.equal(parsed[1].config.url, "https://mcp.linear.app/mcp");
  assert.deepEqual(parsed[2].config.args, ["docs-mcp"]);
  assert.deepEqual(parsed[3].config.env, { SEARCH_KEY: "${SEARCH_KEY}" });

  const repo = makeRepo({ files: { ".codex/config.toml": toml } });
  t.after(repo.cleanup);
  const mcp = gatherInProcess(repo.root).mcp;
  assert.deepEqual(
    mcp.settings_files.map((f) => [f.path, f.mcp_server_count]),
    [[".codex/config.toml", 4]],
  );
  assert.ok(
    !JSON.stringify(mcp).includes("ghp_secret"),
    "env values must never be recorded",
  );
});

test("Gemini settings count only when they declare servers", (t) => {
  const withServers = makeRepo({
    files: {
      ".gemini/settings.json": JSON.stringify({
        mcpServers: { s: { httpUrl: "https://x/mcp" } },
      }),
    },
  });
  const without = makeRepo({
    files: { ".gemini/settings.json": JSON.stringify({ theme: "dark" }) },
  });
  t.after(withServers.cleanup);
  t.after(without.cleanup);
  assert.deepEqual(
    gatherInProcess(withServers.root).mcp.settings_files.map((f) => [
      f.harness,
      f.mcp_server_count,
    ]),
    [["gemini-cli", 1]],
  );
  assert.deepEqual(gatherInProcess(without.root).mcp.settings_files, []);
});

test("GitLab, Azure and Bitbucket remotes resolve in the audit", (t) => {
  const remotes = {
    "git@gitlab.com:acme/platform/api.git": {
      host: "gitlab.com",
      owner: "acme/platform",
      repo: "api",
    },
    "https://dev.azure.com/acme/Platform/_git/api": {
      host: "dev.azure.com",
      owner: "acme",
      project: "Platform",
      repo: "api",
    },
    "git@bitbucket.org:acme/api.git": {
      host: "bitbucket.org",
      owner: "acme",
      repo: "api",
    },
  };
  for (const [remote, want] of Object.entries(remotes)) {
    const repo = makeRepo({
      remote,
      files: {
        "AGENTS.md":
          "See https://gitlab.com/acme/platform/api/-/blob/main/docs/ARCH.md\n",
        "docs/ARCH.md": "# Arch\n",
      },
    });
    t.after(repo.cleanup);
    const facts = gatherInProcess(repo.root);
    assert.deepEqual(facts.repo_identity, want, remote);
    if (want.host === "gitlab.com")
      assert.deepEqual(facts.agents_md_references.same_repo_url_refs, [
        "docs/ARCH.md",
      ]);
  }
});

test("an Azure same-repo link in AGENTS.md is a same-repo reference in the audit, in either host form", (t) => {
  const cases = [
    [
      "https://dev.azure.com/acme/Platform/_git/api",
      "https://dev.azure.com/acme/Platform/_git/api?path=/docs/ARCH.md",
    ],
    [
      "https://dev.azure.com/acme/Platform/_git/api",
      "https://acme.visualstudio.com/DefaultCollection/Platform/_git/api?path=/docs/ARCH.md",
    ],
    [
      "https://acme.visualstudio.com/Platform/_git/api",
      "[arch](https://dev.azure.com/acme/Platform/_git/api?path=/docs/ARCH.md)",
    ],
  ];
  for (const [remote, link] of cases) {
    const repo = makeRepo({
      remote,
      files: { "AGENTS.md": `See ${link}\n`, "docs/ARCH.md": "# Arch\n" },
    });
    t.after(repo.cleanup);
    const facts = gatherInProcess(repo.root);
    assert.deepEqual(
      facts.agents_md_references.same_repo_url_refs,
      ["docs/ARCH.md"],
      `${remote} / ${link}`,
    );
  }
});

test("GitLab MR templates and Azure DevOps PR templates are detected", (t) => {
  const gitlab = makeRepo({
    files: {
      ".gitlab/merge_request_templates/Default.md": "## Why\n",
      ".gitlab/merge_request_templates/Bug.md": "## Bug\n",
    },
  });
  t.after(gitlab.cleanup);
  assert.deepEqual(gatherInProcess(gitlab.root).code_review.pr_template, {
    exists: true,
    path: ".gitlab/merge_request_templates",
    multiple_templates_dir: true,
    template_paths: [
      ".gitlab/merge_request_templates/Bug.md",
      ".gitlab/merge_request_templates/Default.md",
    ],
    intent_prompts: [
      {
        path: ".gitlab/merge_request_templates/Default.md",
        line: 1,
        text: "## Why",
      },
    ],
    change_prompts: [],
    sections: { summary: null, testing: null, risk: null },
  });

  const azure = makeRepo({
    files: {
      ".azuredevops/pull_request_template.md": "## Why\n",
      ".github/pull_request_template/feature.md": "## Feature\n",
    },
  });
  t.after(azure.cleanup);
  assert.deepEqual(gatherInProcess(azure.root).code_review.pr_template, {
    exists: true,
    path: ".azuredevops/pull_request_template.md",
    multiple_templates_dir: false,
    template_paths: [
      ".azuredevops/pull_request_template.md",
      ".github/pull_request_template/feature.md",
    ],
    intent_prompts: [
      {
        path: ".azuredevops/pull_request_template.md",
        line: 1,
        text: "## Why",
      },
    ],
    change_prompts: [],
    sections: { summary: null, testing: null, risk: null },
  });
});

test("OWNERS files and .bitbucket/CODEOWNERS are reported", (t) => {
  const repo = makeRepo({
    files: {
      OWNERS: "approvers:\n  - alice\n",
      "pkg/api/OWNERS": "approvers:\n  - bob\n",
      "pkg/web/OWNERS": "approvers:\n  - carol\n",
      ".bitbucket/CODEOWNERS": "* @acme/team\n",
    },
  });
  t.after(repo.cleanup);
  const signals = gatherInProcess(repo.root).security_gates
    .required_checks_signals;
  assert.deepEqual(signals.owners_files, {
    exists: true,
    path: "OWNERS",
    nested_count: 2,
  });
  assert.deepEqual(signals.codeowners, {
    exists: true,
    path: ".bitbucket/CODEOWNERS",
  });

  const none = makeRepo();
  t.after(none.cleanup);
  assert.deepEqual(
    gatherInProcess(none.root).security_gates.required_checks_signals
      .owners_files,
    { exists: false, path: null, nested_count: 0 },
  );
});

test("codeBlocks parses ``` and ~~~ fences with lengths and languages", () => {
  const text = [
    "# T",
    "```bash",
    "a",
    "b",
    "```",
    "~~~",
    "```",
    "~~~",
    "````md",
    "x",
  ].join("\n");
  assert.deepEqual(md.codeBlocks(text), [
    { start: 2, end: 5, lines: 2, lang: "bash" },
    { start: 6, end: 8, lines: 1, lang: null },
    { start: 9, end: 11, lines: 1, lang: "md" },
  ]);
});

test("an unclosed fence keeps its last body line for end - 1 readers", () => {
  const lines = ["# T", "```bash", "npm test"];
  const [b] = md.codeBlocks(lines);
  assert.deepEqual(lines.slice(b.start, b.end - 1), ["npm test"]);
  assert.deepEqual(md.outsideCodeBlocks(lines), ["# T", "", ""]);
});

test("outsideCodeBlocks blanks block lines and keeps numbering", () => {
  assert.deepEqual(md.outsideCodeBlocks("a\n```\nTODO\n```\nb"), [
    "a",
    "",
    "",
    "",
    "b",
  ]);
});

test("sectionUnder returns the body up to the next same-level heading", () => {
  const text =
    "# A\n## Glossary\n- **x**: y\n### Sub\nz\n## Next\nw\n```\n## Glossary\n```";
  const sec = md.sectionUnder(text, /^#+\s*glossary/i);
  assert.equal(sec.line, 2);
  assert.deepEqual(sec.body, ["- **x**: y", "### Sub", "z"]);
  assert.equal(md.sectionUnder("```\n# Glossary\n```", /glossary/i), null);
});

test("near finds lines where both patterns fall within n lines", () => {
  const text = "rm -rf x\n\n\nnever do it\nrm -rf y";
  assert.deepEqual(md.near(text, /rm -rf/, /never/, 1), [5]);
  assert.deepEqual(md.near(text, /rm -rf/, /never/, 3), [1, 5]);
});

test("findPlaceholders matches phrase markers in any case, TODO only uppercase", () => {
  const text = [
    "COMING SOON",
    "Coming Soon",
    "TO-DO: write",
    "a todo list",
    "things to do",
  ].join("\n");
  assert.deepEqual(
    md.findPlaceholders(text).map((h) => h.line),
    [1, 2, 3],
  );
});

test("findPlaceholders skips code blocks, inline code and lowercase todo", () => {
  const text =
    "TODO: write\n```\n// TODO example\n```\nkeep the `// TODO` comment\nthe todo list tool\nComing soon";
  assert.deepEqual(
    md.findPlaceholders(text).map((h) => h.line),
    [1, 7],
  );
});

test("short unlabeled and shell-session fences are command blocks, as in Check development-guide", () => {
  for (const lang of [
    null,
    "txt",
    "shell-session",
    "terminal",
    "fish",
    "Bash",
  ]) {
    assert.equal(md.isCommandBlock({ lines: 2, lang }), true, String(lang));
  }
  assert.equal(md.isCommandBlock({ lines: 2, lang: "js" }), false);
  assert.equal(md.isCommandBlock({ lines: 6, lang: null }), false);
  assert.equal(md.codeBlockSummary("```\nnpm test\n```\n").command_blocks, 1);
});

test("countGlossaryTerms counts the dominant term form", () => {
  assert.equal(
    countGlossaryTerms([
      "| Term | Meaning |",
      "| --- | --- |",
      "| a | b |",
      "| c | d |",
      "**Note:** x",
    ]),
    2,
  );
  assert.equal(
    countGlossaryTerms([
      "- **Owner** — a person",
      "- Pet: an animal",
      "- `Visit`",
      "",
      "prose",
    ]),
    3,
  );
  assert.equal(
    countGlossaryTerms([
      "Owner: a person",
      "**Pet**: an animal",
      "plain prose",
    ]),
    2,
  );
});

test("globToRe supports *, ** and ?", () => {
  assert.ok(globToRe("packages/*").test("packages/a"));
  assert.ok(!globToRe("packages/*").test("packages/a/b"));
  assert.ok(globToRe("sdk/**/src").test("sdk/a/b/src"));
  assert.ok(globToRe("./apps/app?/").test("apps/app1"));
});

test("task names fill categories no tool pattern matched", () => {
  assert.deepEqual(classifyTaskNames("yarn --cwd code lint:js:cmd").lint, [
    "yarn lint:js:cmd",
  ]);
  assert.deepEqual(classifyTaskNames("pnpm -r format:check").format, [
    "pnpm format:check",
  ]);
  assert.deepEqual(classifyTaskNames("yarn lint-staged").lint, []);
  const nx = classifyTaskNames(
    "env:\n  ALL_TASKS: compile,lint,fmt,test\nrun: yarn nx run-many -t $ALL_TASKS -c production",
  );
  assert.deepEqual(
    [nx.lint, nx.format, nx.test],
    [["nx lint"], ["nx fmt"], ["nx test"]],
  );
  assert.deepEqual(classifyTaskNames("turbo run typecheck build").typecheck, [
    "turbo typecheck",
  ]);
  assert.deepEqual(classifyTools("run: make lint").lint, ["make lint"]);
});

test("hook stage splitting", () => {
  const lh = splitLefthook(
    "pre-commit:\n  commands:\n    a:\n      run: eslint .\npre-push:\n  commands:\n    t:\n      run: vitest run\n",
  );
  assert.match(lh.commit, /eslint/);
  assert.doesNotMatch(lh.commit, /vitest/);
  assert.match(lh.push, /vitest/);
  const pc = splitPreCommitConfig(
    "repos:\n- repo: local\n  hooks:\n  - id: ruff\n    entry: ruff check\n  - id: tests\n    entry: pytest\n    stages: [pre-push]\n",
  );
  assert.match(pc.commit, /ruff/);
  assert.match(pc.push, /pytest/);
  const dflt = splitPreCommitConfig(
    "default_stages: [push]\nrepos:\n- repo: local\n  hooks:\n  - id: mypy\n    entry: mypy\n  - id: fmt\n    entry: black\n    stages: [pre-commit]\n",
  );
  assert.match(dflt.push, /mypy/);
  assert.match(dflt.commit, /black/);
});

test("allowedToFail reads step, job and command markers", () => {
  const lines = (s) => s.split("\n");
  const job = lines(
    "jobs:\n  sast:\n    continue-on-error: true\n    steps:\n      - uses: actions/checkout@v4\n      - run: semgrep ci\n",
  );
  assert.equal(allowedToFail(job, 5), true);
  const step = lines(
    "jobs:\n  sast:\n    steps:\n      - name: scan\n        uses: returntocorp/semgrep-action@v1\n        continue-on-error: true\n      - run: echo ok\n",
  );
  assert.equal(allowedToFail(step, 4), true);
  const sibling = lines(
    "jobs:\n  sast:\n    steps:\n      - run: flaky\n        continue-on-error: true\n      - run: semgrep ci\n",
  );
  assert.equal(allowedToFail(sibling, 5), false);
  assert.equal(allowedToFail(["      - run: bandit -r . || true"], 0), true);
  assert.equal(
    allowedToFail(["      - run: bandit -r . --exit-zero"], 0),
    true,
  );
  const gitlab = lines(
    "sast:\n  script:\n    - semgrep ci\n  allow_failure: true\n",
  );
  assert.equal(allowedToFail(gitlab, 2), true);
  const withSoft = lines(
    "    steps:\n      - uses: bridgecrewio/checkov-action@v12\n        with:\n          soft_fail: true\n",
  );
  assert.equal(allowedToFail(withSoft, 1), true);
});

test("credentialKeys keeps secrets, drops plain config", () => {
  const s = describeServer("x", {
    env: { API_TOKEN: "${TOKEN}", LOG_LEVEL: "debug" },
    headers: { Authorization: "Bearer ${PAT}", Accept: "json" },
  });
  assert.deepEqual(credentialKeys(s).sort(), [
    "API_TOKEN",
    "Authorization",
    "PAT",
    "TOKEN",
  ]);
});

const owned = (codeowners, path) =>
  ownerMatcher(parseCodeowners(codeowners))(path);

test("CODEOWNERS patterns follow GitHub's gitignore-style semantics", () => {
  assert.equal(owned("* @a\n", "deep/nested/file.go"), true);
  assert.equal(owned("*.js @a\n", "src/app/main.js"), true);
  assert.equal(owned("*.js @a\n", "src/app/main.ts"), false);
  assert.equal(owned("logs @a\n", "build/logs/out.txt"), true);
  assert.equal(owned("/docs/ @a\n", "docs/guide/intro.md"), true);
  assert.equal(owned("/docs/ @a\n", "src/docs/x.md"), false);
  assert.equal(owned("/apps/web @a\n", "apps/web/index.ts"), true);
  assert.equal(owned("/apps/web @a\n", "apps/web"), true);
  assert.equal(owned("docs/* @a\n", "docs/a.md"), true);
  assert.equal(owned("docs/* @a\n", "docs/sub/a.md"), false);
  assert.equal(owned("/* @a\n", "README.md"), true);
  assert.equal(owned("/* @a\n", "src/x.ts"), false);
  assert.equal(owned("**/logs @a\n", "a/b/logs/x"), true);
  assert.equal(owned("/sdk/**/*.tsp @a\n", "sdk/x/y/z.tsp"), true);
  assert.equal(owned("/sdk/**/*.tsp @a\n", "other/z.tsp"), false);
  assert.equal(owned("docs/** @a\n", "docs/a/b.md"), true);
  assert.equal(owned("/**/*Mgmt*/ @a\n", "sdk/FooMgmtBar/x.cs"), true);
  assert.equal(owned("/my\\ dir/ @a # team\n", "my dir/x"), true);
});

test("CODEOWNERS: last match wins and an owner-less rule un-owns", () => {
  const rules = "* @default\n/vendor/\n/vendor/keep/ @keepers\n";
  assert.equal(owned(rules, "src/a.ts"), true);
  assert.equal(owned(rules, "vendor/lib/a.js"), false);
  assert.equal(owned(rules, "vendor/keep/a.js"), true);
  assert.equal(owned("/src/ @a\n*\n", "src/x.ts"), false);
});

test("CODEOWNERS: GitLab sections are skipped and lend default owners", () => {
  const rules = parseCodeowners(
    "[Docs] @docs-team\n/docs/\n^[Optional][2]\n/tools/\n",
  );
  assert.equal(rules.length, 2);
  const match = ownerMatcher(rules);
  assert.equal(match("docs/a.md"), true);
  assert.equal(match("tools/x.sh"), false);
});

test("compilePattern indexes rules by their literal directory prefix", () => {
  assert.equal(compilePattern("/sdk/core/").prefix, "sdk/core");
  assert.equal(compilePattern("/sdk/core").prefix, "sdk");
  assert.equal(compilePattern("/sdk/*/x").prefix, "sdk");
  assert.equal(compilePattern("*.js").prefix, "");
});

test("blankComments blanks comments and keeps strings, regex literals and offsets", () => {
  const blankOf = (text, path) => {
    const out = blankComments(text, path);
    assert.equal(out.length, text.length);
    assert.deepEqual(out.split("\n").length, text.split("\n").length);
    return out;
  };
  const js =
    "const re = /[`\"']/g;\n// reads process.env.A\nconst b = process.env.B; /* process.env.C */\n";
  const outJs = blankOf(js, "src/a.js");
  assert.ok(!/process\.env\.[AC]/.test(outJs));
  assert.ok(outJs.includes("process.env.B"));
  assert.ok(outJs.includes("/[`\"']/g"));
  const div = 'const y = a / b; // c\nconst s = "http://x";\n';
  assert.equal(blankOf(div, "src/b.ts"), div.replace("// c", "    "));
  const py = 's = "#"  # process.env\nx = 1 // 2\n';
  assert.equal(
    blankOf(py, "app.py"),
    py.replace("# process.env", " ".repeat(13)),
  );
  const rs = "fn f<'a>(x: &'a str) {}\n// std::env::var(\"A\")\n";
  assert.ok(!blankOf(rs, "src/lib.rs").includes("env::var"));
});
